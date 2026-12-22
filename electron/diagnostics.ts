/**
 * 轻量实时运行监测与诊断日志引擎（~/.antigravity-pet/logs/app.log）
 *
 * 设计原则：
 * 1. 零隐私泄露：绝不记录对话内容、邮箱、提示词或本机真实用户名路径（自动脱敏 homedir 为 ~）
 * 2. 零主线程阻塞：异步批量追加写盘，单文件上限 2 MB 自动轮转（最多保留 .1 备份），退出前同步冲刷
 * 3. 全链路可观测：覆盖主进程 Event Loop 卡顿监测、慢 IPC / IPC 报错、窗口焦态与无响应、系统休眠唤醒、渲染进程异常上报
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiagnosticLevel, DiagnosticsSummary } from "../src/shared/protocol";

/** 单个日志文件最大体积（2 MB，超过自动轮转为 app.log.1） */
const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** Event Loop 卡顿监测采样周期（ms） */
const LAG_SAMPLE_INTERVAL_MS = 2_000;

/** 超过该抖动阈值即记录主进程卡顿告警（ms） */
const LAG_WARN_THRESHOLD_MS = 250;

/** 内存中保留的最近日志条数（供设置页快速查看） */
const MAX_RECENT_RING = 60;

/**
 * 脱敏字符串中的本机用户主目录绝对路径，避免日志暴露系统用户名。
 * @param text 原始日志文本
 * @param homeDir 用户主目录路径
 * @returns 脱敏后的文本
 */
export function sanitizeDiagnosticText(text: string, homeDir: string = os.homedir()): string {
  if (!text) return "";
  let out = text.replace(/\r?\n/g, " \\n ");
  if (homeDir && homeDir.length > 1) {
    out = out.split(homeDir).join("~");
  }
  return out.length > 1200 ? `${out.slice(0, 1200)}…` : out;
}

/**
 * 格式化本地紧凑时间戳（YYYY-MM-DD HH:mm:ss.SSS）。
 * @param ms 毫秒时间戳
 * @returns 格式化时间字符串
 */
function formatLogTime(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const sss = String(d.getMilliseconds()).padStart(3, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}.${sss}`;
}

export interface DiagnosticsLoggerOptions {
  logFilePath: string;
  maxBytes?: number;
  homeDir?: string;
}

/** 轻量环形落盘诊断日志与主进程卡顿监控器 */
export class DiagnosticsLogger {
  private readonly logFilePath: string;
  private readonly maxBytes: number;
  private readonly homeDir: string;
  private readonly startedAt = Date.now();

  private pendingLines: string[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;

  private lagTimer: NodeJS.Timeout | null = null;
  private lastLagTickAt = 0;

  private stallCount = 0;
  private maxLagMs = 0;
  private errorCount = 0;
  private warnCount = 0;
  private lastError = "";
  private recentLines: string[] = [];

  /**
   * 构造诊断日志管理器。
   * @param opts 日志文件路径与轮转上限配置
   */
  constructor(opts: DiagnosticsLoggerOptions) {
    this.logFilePath = opts.logFilePath;
    this.maxBytes = opts.maxBytes ?? MAX_LOG_BYTES;
    this.homeDir = opts.homeDir ?? os.homedir();
  }

  /**
   * 获取当前日志文件路径。
   * @returns 日志文件绝对路径
   */
  getLogFilePath(): string {
    return this.logFilePath;
  }

  /**
   * 记录一条结构化诊断日志并异步批量落盘。
   * @param level 日志级别（INFO / WARN / ERROR）
   * @param scope 模块域（如 main / ipc / window / renderer / power / health）
   * @param message 日志消息
   * @param detail 可选附加明细
   * @returns 无返回值
   */
  log(level: DiagnosticLevel, scope: string, message: string, detail?: string): void {
    const ts = formatLogTime(Date.now());
    const cleanScope = (scope || "app").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 24) || "app";
    const cleanMsg = sanitizeDiagnosticText(message, this.homeDir);
    const cleanDetail = detail ? ` | ${sanitizeDiagnosticText(detail, this.homeDir)}` : "";
    const line = `[${ts}] [${level}] [${cleanScope}] ${cleanMsg}${cleanDetail}`;

    if (level === "ERROR") {
      this.errorCount += 1;
      this.lastError = `[${cleanScope}] ${cleanMsg}`.slice(0, 180);
    } else if (level === "WARN") {
      this.warnCount += 1;
    }

    this.recentLines.push(line);
    if (this.recentLines.length > MAX_RECENT_RING) {
      this.recentLines.shift();
    }

    this.pendingLines.push(line);
    if (this.pendingLines.length >= 20) {
      void this.flushAsync();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flushAsync();
      }, 400);
    }
  }

  /** 记录普通信息日志 */
  info(scope: string, message: string, detail?: string): void {
    this.log("INFO", scope, message, detail);
  }

  /** 记录告警日志 */
  warn(scope: string, message: string, detail?: string): void {
    this.log("WARN", scope, message, detail);
  }

  /** 记录异常错误日志 */
  error(scope: string, message: string, detail?: string): void {
    this.log("ERROR", scope, message, detail);
  }

  /**
   * 启动主进程 Event Loop 卡顿监测（每 2 秒采样，抖动超过 250ms 记录告警）。
   * @returns 无返回值
   */
  startEventLoopMonitor(): void {
    if (this.lagTimer) return;
    this.lastLagTickAt = Date.now();
    this.lagTimer = setInterval(() => {
      const now = Date.now();
      const drift = now - this.lastLagTickAt - LAG_SAMPLE_INTERVAL_MS;
      this.lastLagTickAt = now;
      // 超过 15 秒的大跳跃通常是系统合盖休眠唤醒，不计入主线程卡死
      if (drift >= 15_000) {
        this.info("event-loop", `检测到时钟跳跃 ${drift}ms（可能为系统睡眠唤醒）`);
        return;
      }
      if (drift > this.maxLagMs) {
        this.maxLagMs = Math.round(drift);
      }
      if (drift >= LAG_WARN_THRESHOLD_MS) {
        this.stallCount += 1;
        this.warn("event-loop", `主进程事件循环卡顿 ${Math.round(drift)}ms`);
      }
    }, LAG_SAMPLE_INTERVAL_MS);
  }

  /**
   * 停止主进程 Event Loop 监测。
   * @returns 无返回值
   */
  stopEventLoopMonitor(): void {
    if (this.lagTimer) {
      clearInterval(this.lagTimer);
      this.lagTimer = null;
    }
  }

  /**
   * 异步将待落盘缓冲写入磁盘，并在超出体积上限时自动轮转。
   * @returns Promise<void>
   */
  async flushAsync(): Promise<void> {
    if (this.flushing || this.pendingLines.length === 0) return;
    this.flushing = true;
    const batch = `${this.pendingLines.splice(0).join("\n")}\n`;
    try {
      await fs.promises.mkdir(path.dirname(this.logFilePath), { recursive: true });
      await this.rotateIfNeededAsync();
      await fs.promises.appendFile(this.logFilePath, batch, "utf8");
    } catch {
      // 日志写入失败不应影响应用主业务
    } finally {
      this.flushing = false;
      if (this.pendingLines.length > 0) {
        void this.flushAsync();
      }
    }
  }

  /**
   * 退出前或严重异常时同步冲刷缓冲，确保最后现场不丢失。
   * @returns 无返回值
   */
  flushSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingLines.length === 0) return;
    const batch = `${this.pendingLines.splice(0).join("\n")}\n`;
    try {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
      this.rotateIfNeededSync();
      fs.appendFileSync(this.logFilePath, batch, "utf8");
    } catch {
      // 忽略异常
    }
  }

  /**
   * 清空诊断日志文件并重置内存错误/卡顿计数。
   * @returns 清空后的健康摘要
   */
  clear(): DiagnosticsSummary {
    this.pendingLines = [];
    this.recentLines = [];
    this.stallCount = 0;
    this.maxLagMs = 0;
    this.errorCount = 0;
    this.warnCount = 0;
    this.lastError = "";
    try {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
      fs.writeFileSync(this.logFilePath, "", "utf8");
      const backup = `${this.logFilePath}.1`;
      if (fs.existsSync(backup)) {
        fs.unlinkSync(backup);
      }
    } catch {
      // 忽略清理异常
    }
    this.info("diag", "用户已清空诊断日志");
    this.flushSync();
    return this.getSummary();
  }

  /**
   * 获取当前运行健康与日志摘要（供「应用设置 → 运行监测与诊断日志」展示）。
   * @returns DiagnosticsSummary
   */
  getSummary(): DiagnosticsSummary {
    let logSizeBytes = 0;
    try {
      if (fs.existsSync(this.logFilePath)) {
        logSizeBytes = fs.statSync(this.logFilePath).size;
      }
    } catch {
      logSizeBytes = 0;
    }
    const mem = process.memoryUsage();
    return {
      logFilePath: this.logFilePath,
      logDisplayPath: sanitizeDiagnosticText(this.logFilePath, this.homeDir),
      logSizeBytes,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      stallCount: this.stallCount,
      maxLagMs: this.maxLagMs,
      warnCount: this.warnCount,
      errorCount: this.errorCount,
      lastError: this.lastError || undefined,
      recentLines: this.recentLines.slice(-15),
    };
  }

  /** 异步检查并轮转超限日志文件 */
  private async rotateIfNeededAsync(): Promise<void> {
    try {
      const st = await fs.promises.stat(this.logFilePath);
      if (st.size >= this.maxBytes) {
        const backup = `${this.logFilePath}.1`;
        await fs.promises.rm(backup, { force: true });
        await fs.promises.rename(this.logFilePath, backup);
      }
    } catch {
      // 文件尚未创建时忽略
    }
  }

  /** 同步检查并轮转超限日志文件 */
  private rotateIfNeededSync(): void {
    try {
      if (fs.existsSync(this.logFilePath)) {
        const st = fs.statSync(this.logFilePath);
        if (st.size >= this.maxBytes) {
          const backup = `${this.logFilePath}.1`;
          if (fs.existsSync(backup)) fs.unlinkSync(backup);
          fs.renameSync(this.logFilePath, backup);
        }
      }
    } catch {
      // 忽略异常
    }
  }
}
