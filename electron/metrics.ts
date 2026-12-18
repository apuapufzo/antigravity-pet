/**
 * Antigravity 真实指标与配额采集器
 *
 * 数据来源（全部来自官方文档接口，绝不伪造）：
 * 1. 配额：~/.gemini/bin/agy usage --json（支持 JSON 与制表符文本双解析）
 * 2. 会话/今日用量与速率：官方 transcript.jsonl 中的 PLANNER_RESPONSE 记录
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  MetricsSnapshot,
  QuotaWindowItem,
  SessionTokenSummary,
} from "../src/shared/protocol";
import { APP_DATA_DIR } from "./config";

/** 本地每日用量累计文件 */
const DAILY_USAGE_PATH = path.join(APP_DATA_DIR, "daily-usage.json");
const PRICING_CATALOG_PATH = path.join(os.homedir(), ".gemini", "antigravity-ide", "pricing_catalog.json");

/** 模型上下文窗口上限缓存（来自本地 pricing_catalog.json 的 limit.context） */
let cachedContextLimits: Map<string, number> | null = null;

/**
 * Antigravity 宿主实际生效的上下文窗口上限（官方 antigravity.google 规范与桌面端 UI 一致：512K = 512,000 tokens）。
 * 注：Google AI Studio / pricing_catalog.json 中标注的 1,048,576 为底层 API 理论窗口，
 * 而 Antigravity 客户端会对 Gemini 4 系列会话生效 512K 上下文上限并据此触发自动压缩与占比展示。
 */
const ANTIGRAVITY_HOST_CONTEXT_LIMITS: Record<string, number> = {
  "gemini-4-neon": 512_000,
  "gemini-4-carbon": 512_000,
  "gemini-4-hydrogen": 512_000,
  "gemini-pro-orchestrator": 512_000,
  "gemini-pro-orchestrator-neon": 512_000,
};

/**
 * 加载本地 pricing_catalog.json 中的模型上下文窗口上限表（仅首次加载一次）。
 * @returns 模型 ID 到上下文上限 Token 数的映射
 */
function loadModelContextLimits(): Map<string, number> {
  if (cachedContextLimits) return cachedContextLimits;
  const map = new Map<string, number>();
  try {
    if (fs.existsSync(PRICING_CATALOG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(PRICING_CATALOG_PATH, "utf8")) as Record<
        string,
        { models?: Record<string, { limit?: { context?: number } }> }
      >;
      for (const provider of Object.values(raw)) {
        if (!provider || typeof provider !== "object" || !provider.models) continue;
        for (const [modelId, spec] of Object.entries(provider.models)) {
          const ctx = spec?.limit?.context;
          if (typeof ctx === "number" && ctx > 0) {
            const key = modelId.toLowerCase();
            if (!map.has(key)) {
              map.set(key, ctx);
            }
          }
        }
      }
    }
  } catch {
    // 忽略目录文件异常
  }
  cachedContextLimits = map;
  return map;
}

/**
 * 查询指定模型对应的真实上下文窗口上限 Token 数（去掉思考强度/tiered 后缀后精确匹配目录）。
 * @param model 模型名称（如 gemini-4-neon-high）
 * @returns 上下文窗口上限 Token 数；目录中无记录时返回 null
 */
export function resolveModelContextLimit(model: string | null | undefined): number | null {
  if (!model) return null;
  const raw = model.trim().toLowerCase();

  // 去除末尾思考强度与 tiered 后缀（如 -high / -xhigh / -medium / -low / -tiered）
  const stripped = raw
    .replace(/-(xhigh|high|medium|low|max|none)$/i, "")
    .replace(/-tiered$/i, "");

  // 1. 优先命中 Antigravity 宿主实际生效的上下文窗口上限（与宿主 UI 显示的 512K 对齐）
  if (raw in ANTIGRAVITY_HOST_CONTEXT_LIMITS) {
    return ANTIGRAVITY_HOST_CONTEXT_LIMITS[raw];
  }
  if (stripped in ANTIGRAVITY_HOST_CONTEXT_LIMITS) {
    return ANTIGRAVITY_HOST_CONTEXT_LIMITS[stripped];
  }

  // 2. 其余模型回退至本地 pricing_catalog.json 的 limit.context
  const limits = loadModelContextLimits();
  if (limits.size === 0) return null;
  if (limits.has(raw)) return limits.get(raw)!;
  if (limits.has(stripped)) return limits.get(stripped)!;

  for (const [k, v] of limits.entries()) {
    if (stripped === k || k.endsWith(`/${stripped}`)) {
      return v;
    }
  }
  return null;
}

/**
 * 计算当前会话的上下文窗口占用汇总。
 * @param usedTokens 最新一轮上下文占用 Token（input + cacheRead）
 * @param model 模型名称
 * @returns 上下文已用、上限与百分比
 */
export function computeContextMetrics(
  usedTokens: number | null,
  model: string | null | undefined,
): {
  contextUsedTokens: number | null;
  contextLimitTokens: number | null;
  contextUsagePercent: number | null;
} {
  const limit = resolveModelContextLimit(model);
  if (usedTokens == null || usedTokens <= 0) {
    return { contextUsedTokens: null, contextLimitTokens: limit, contextUsagePercent: null };
  }
  const pct =
    limit && limit > 0
      ? Math.min(100, Math.round((usedTokens / limit) * 1000) / 10)
      : null;
  return {
    contextUsedTokens: usedTokens,
    contextLimitTokens: limit,
    contextUsagePercent: pct,
  };
}

/** 单条 PLANNER_RESPONSE 结构 */
interface PlannerResponseRecord {
  step_index?: number;
  type?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  created_at?: string;
}

/** transcript 解析结果 */
export interface TranscriptParseResult {
  summary: SessionTokenSummary;
  lastStepIndex: number | null;
  lastInputTokens: number;
  lastCacheReadTokens: number;
  lastOutputTokens: number;
  lastCreatedAtMs: number | null;
}

/**
 * 解析本机 agy CLI 可执行文件路径。
 * @returns agy 绝对路径，不存在则返回 null
 */
export function resolveAgyCliPath(): string | null {
  const candidates = [
    path.join(os.homedir(), ".gemini", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** agy usage 解析明细（含配额条目与已解锁模型名列表） */
export interface AgyUsageParseResult {
  items: QuotaWindowItem[];
  unlockedModels: string[];
}

/**
 * 解析制表符文本格式的 agy usage 输出。
 * @param text 文本输出
 * @returns 配额窗口条目数组
 */
function parseAgyUsageText(text: string): QuotaWindowItem[] {
  const items: QuotaWindowItem[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cols = line.split("\t").map((s) => s.trim());
    if (cols.length < 3) continue;
    const pctMatch = cols[2].match(/(\d+(?:\.\d+)?)\s*%/);
    if (!pctMatch) continue;
    items.push({
      group: cols[0],
      label: cols[1],
      remainingPercent: Math.max(0, Math.min(100, Math.round(Number(pctMatch[1])))),
      resetAt: cols[3] || undefined,
    });
  }
  return items;
}

/**
 * 解析 agy usage 命令输出（同时兼容 command.data.groups 结构、数组 JSON 与制表符文本输出），
 * 并提取官方返回的已解锁模型列表用于订阅状态识别。
 * @param stdout 命令标准输出字符串
 * @returns 配额窗口条目与已解锁模型列表
 */
export function parseAgyUsageDetails(stdout: string): AgyUsageParseResult {
  const trimmed = stdout.trim();
  if (!trimmed) return { items: [], unlockedModels: [] };

  // 1. 优先尝试 JSON 解析
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const items: QuotaWindowItem[] = [];
      const unlockedSet = new Set<string>();

      // 1a. 优先解析 Antigravity CLI 2.x 官方格式：command.data.groups[].buckets[]
      const cmdGroups = parsed?.command?.data?.groups;
      if (Array.isArray(cmdGroups)) {
        for (const g of cmdGroups) {
          if (!g || typeof g !== "object") continue;
          const groupName = String(g.name ?? "Models").trim();
          const desc = typeof g.description === "string" ? g.description : "";
          const mDesc = desc.match(/models?\s+within\s+this\s+group\s*:\s*(.+)$/i);
          if (mDesc && mDesc[1]) {
            for (const part of mDesc[1].split(",")) {
              const clean = part.trim();
              if (clean) unlockedSet.add(clean);
            }
          }
          if (Array.isArray(g.buckets)) {
            for (const b of g.buckets) {
              if (!b || typeof b !== "object") continue;
              const rawFrac = b.remaining_fraction ?? b.remainingPercent ?? b.remaining_percent;
              const num = typeof rawFrac === "number" ? rawFrac : parseFloat(String(rawFrac ?? ""));
              if (!Number.isFinite(num)) continue;
              const pct = num >= 0 && num <= 1 ? Math.round(num * 100) : Math.round(num);
              items.push({
                group: groupName,
                label: String(b.name ?? b.window ?? "Limit"),
                remainingPercent: Math.max(0, Math.min(100, pct)),
                resetAt: typeof b.reset_time === "string" && b.reset_time ? b.reset_time : undefined,
              });
            }
          }
        }
        if (items.length > 0) {
          return { items, unlockedModels: Array.from(unlockedSet) };
        }
      }

      // 1b. 兼容通用数组 / windows / quotas / usage 格式
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.windows)
          ? parsed.windows
          : Array.isArray(parsed.quotas)
            ? parsed.quotas
            : Array.isArray(parsed.usage)
              ? parsed.usage
              : [];

      for (const row of arr) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        const group = String(r.group ?? r.modelGroup ?? r.category ?? r.name ?? "Models");
        const label = String(r.label ?? r.window ?? r.limitType ?? r.period ?? "Limit");
        const rawPct = r.remainingPercent ?? r.remaining_percent ?? r.remaining ?? r.percent;
        const pct = typeof rawPct === "number" ? rawPct : parseFloat(String(rawPct ?? ""));
        if (!Number.isFinite(pct)) continue;
        // 兼容 0~1 小数与 0~100 百分比
        const normalizedPct = pct > 0 && pct <= 1 ? Math.round(pct * 100) : Math.round(pct);
        items.push({
          group,
          label,
          remainingPercent: Math.max(0, Math.min(100, normalizedPct)),
          resetAt: typeof (r.resetAt ?? r.reset_at ?? r.resetsAt) === "string"
            ? String(r.resetAt ?? r.reset_at ?? r.resetsAt)
            : undefined,
        });
      }
      if (items.length > 0) return { items, unlockedModels: Array.from(unlockedSet) };

      // 1c. 若 JSON 外层携带制表符 response 字段，回退解析 response
      if (typeof parsed.response === "string" && parsed.response.trim()) {
        return {
          items: parseAgyUsageText(parsed.response),
          unlockedModels: Array.from(unlockedSet),
        };
      }
    } catch {
      // 回退到制表符文本解析
    }
  }

  return { items: parseAgyUsageText(trimmed), unlockedModels: [] };
}

/**
 * 解析 agy usage 命令输出（同时兼容 JSON 输出与标准制表符文本输出）。
 * @param stdout 命令标准输出字符串
 * @returns 配额窗口条目数组
 */
export function parseAgyUsageOutput(stdout: string): QuotaWindowItem[] {
  return parseAgyUsageDetails(stdout).items;
}

/** 单个 transcript.jsonl 的增量字节偏移解析状态 */
interface IncrementalTranscriptState {
  mtimeMs: number;
  size: number;
  byteOffset: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  turns: number;
  lastModel?: string;
  lastStepIndex: number | null;
  lastInputTokens: number;
  lastCacheReadTokens: number;
  lastOutputTokens: number;
  lastCreatedAtMs: number | null;
  lastResult: TranscriptParseResult;
}

const MAX_INCREMENTAL_TRANSCRIPTS = 32;
const transcriptParseCache = new Map<string, IncrementalTranscriptState>();

/**
 * 将一段 transcript.jsonl 文本中的 PLANNER_RESPONSE 行累加到状态对象。
 * 在 JSON.parse 前通过关键字预过滤跳过占体积 90% 以上的工具输出行。
 * @param text 待解析文本片段
 * @param target 累加目标状态
 * @returns 无返回值
 */
function accumulateTranscriptLines(
  text: string,
  target: Omit<IncrementalTranscriptState, "mtimeMs" | "size" | "byteOffset" | "lastResult">,
): void {
  if (!text) return;
  let start = 0;
  const len = text.length;
  while (start < len) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = len;
    const rawLine = end > start && text.charCodeAt(end - 1) === 13
      ? text.slice(start, end - 1)
      : text.slice(start, end);
    start = end + 1;

    if (!rawLine || !rawLine.includes("PLANNER_RESPONSE")) continue;
    let rec: PlannerResponseRecord;
    try {
      rec = JSON.parse(rawLine) as PlannerResponseRecord;
    } catch {
      continue;
    }
    if (rec.type !== "PLANNER_RESPONSE") continue;
    const inp = typeof rec.input_tokens === "number" ? rec.input_tokens : 0;
    const cache = typeof rec.cache_read_tokens === "number" ? rec.cache_read_tokens : 0;
    const out = typeof rec.output_tokens === "number" ? rec.output_tokens : 0;
    target.inputTokens += inp;
    target.cacheReadTokens += cache;
    target.outputTokens += out;
    target.turns += 1;
    if (rec.model) target.lastModel = rec.model;
    if (typeof rec.step_index === "number") target.lastStepIndex = rec.step_index;
    target.lastInputTokens = inp;
    target.lastCacheReadTokens = cache;
    target.lastOutputTokens = out;
    if (rec.created_at) {
      const parsedTs = Date.parse(rec.created_at);
      if (Number.isFinite(parsedTs)) {
        target.lastCreatedAtMs = parsedTs;
      }
    }
  }
}

/**
 * 从累加状态构造标准 TranscriptParseResult 返回对象。
 * @param st 累加统计状态
 * @returns TranscriptParseResult
 */
function buildTranscriptResult(
  st: Omit<IncrementalTranscriptState, "mtimeMs" | "size" | "byteOffset" | "lastResult">,
): TranscriptParseResult {
  const totalInput = st.inputTokens + st.cacheReadTokens;
  const cacheHitRate = totalInput > 0 ? Math.round((st.cacheReadTokens / totalInput) * 1000) / 10 : 0;
  return {
    summary: {
      inputTokens: st.inputTokens,
      cacheReadTokens: st.cacheReadTokens,
      outputTokens: st.outputTokens,
      cacheHitRate,
      turns: st.turns,
      model: st.lastModel,
    },
    lastStepIndex: st.lastStepIndex,
    lastInputTokens: st.lastInputTokens,
    lastCacheReadTokens: st.lastCacheReadTokens,
    lastOutputTokens: st.lastOutputTokens,
    lastCreatedAtMs: st.lastCreatedAtMs,
  };
}

/**
 * 增量解析单个 transcript.jsonl（按字节偏移仅读取新增尾部，并跳过非 PLANNER_RESPONSE 大行），
 * 彻底消除长会话（2MB~10MB）高频 Hook 触发时的主进程阻塞。
 * @param transcriptPath transcript.jsonl 文件路径
 * @returns 解析结果；文件不存在时返回 null
 */
export function parseTranscriptMetrics(transcriptPath: string): TranscriptParseResult | null {
  if (!transcriptPath) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(transcriptPath);
    if (!st.isFile()) return null;
  } catch {
    transcriptParseCache.delete(transcriptPath);
    return null;
  }

  const cached = transcriptParseCache.get(transcriptPath);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    return {
      ...cached.lastResult,
      summary: { ...cached.lastResult.summary },
    };
  }

  // 文件被截断、重写或尚未缓存时从字节 0 重建状态
  const reset =
    !cached ||
    st.size < cached.byteOffset ||
    (st.size === cached.size && st.mtimeMs !== cached.mtimeMs);

  const state: IncrementalTranscriptState = reset
    ? {
        mtimeMs: st.mtimeMs,
        size: 0,
        byteOffset: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        turns: 0,
        lastModel: undefined,
        lastStepIndex: null,
        lastInputTokens: 0,
        lastCacheReadTokens: 0,
        lastOutputTokens: 0,
        lastCreatedAtMs: null,
        lastResult: buildTranscriptResult({
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          turns: 0,
          lastModel: undefined,
          lastStepIndex: null,
          lastInputTokens: 0,
          lastCacheReadTokens: 0,
          lastOutputTokens: 0,
          lastCreatedAtMs: null,
        }),
      }
    : cached;

  const deltaBytes = st.size - state.byteOffset;
  let trailingText = "";

  if (deltaBytes > 0) {
    const buf = Buffer.allocUnsafe(deltaBytes);
    const fd = fs.openSync(transcriptPath, "r");
    let bytesRead = 0;
    try {
      while (bytesRead < deltaBytes) {
        const n = fs.readSync(fd, buf, bytesRead, deltaBytes - bytesRead, state.byteOffset + bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
    } finally {
      fs.closeSync(fd);
    }

    const slice = bytesRead === deltaBytes ? buf : buf.subarray(0, bytesRead);
    // 仅将最后一个换行符（0x0a）之前已落盘完整行提交进持久偏移，防止半行写盘或 UTF-8 截断
    const lastNewlineIdx = slice.lastIndexOf(0x0a);
    if (lastNewlineIdx !== -1) {
      const completeText = slice.subarray(0, lastNewlineIdx + 1).toString("utf8");
      accumulateTranscriptLines(completeText, state);
      state.byteOffset += lastNewlineIdx + 1;
      if (lastNewlineIdx + 1 < slice.length) {
        trailingText = slice.subarray(lastNewlineIdx + 1).toString("utf8");
      }
    } else if (slice.length > 0) {
      trailingText = slice.toString("utf8");
    }
  }

  let finalResult: TranscriptParseResult;
  if (trailingText) {
    // 尾行不含换行符（如测试文件或正在写入）：在临时副本上解析，不污染持久化 byteOffset
    const scratch = {
      inputTokens: state.inputTokens,
      cacheReadTokens: state.cacheReadTokens,
      outputTokens: state.outputTokens,
      turns: state.turns,
      lastModel: state.lastModel,
      lastStepIndex: state.lastStepIndex,
      lastInputTokens: state.lastInputTokens,
      lastCacheReadTokens: state.lastCacheReadTokens,
      lastOutputTokens: state.lastOutputTokens,
      lastCreatedAtMs: state.lastCreatedAtMs,
    };
    accumulateTranscriptLines(trailingText, scratch);
    finalResult = buildTranscriptResult(scratch);
  } else {
    finalResult = buildTranscriptResult(state);
  }

  state.mtimeMs = st.mtimeMs;
  state.size = st.size;
  state.lastResult = finalResult;

  // 维护 LRU 上限，防止长期运行后内存缓存在极端多会话下无限增长
  transcriptParseCache.delete(transcriptPath);
  transcriptParseCache.set(transcriptPath, state);
  if (transcriptParseCache.size > MAX_INCREMENTAL_TRANSCRIPTS) {
    const oldestKey = transcriptParseCache.keys().next().value;
    if (oldestKey) transcriptParseCache.delete(oldestKey);
  }

  return {
    ...finalResult,
    summary: { ...finalResult.summary },
  };
}

/**
 * 获取本地日期字符串（YYYY-MM-DD）。
 * @returns 当日日期键
 */
function todayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 指标采集管理服务（负责配额轮询与今日/会话用量聚合） */
export class MetricsManager {
  private quotaItems: QuotaWindowItem[] = [];
  private quotaUnlockedModels: string[] = [];
  private quotaUpdatedAt: number | null = null;
  private quotaLoading = false;
  private quotaError: string | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private onUpdate: (snapshot: MetricsSnapshot) => void;

  /** 按 conversationId 记录已计入当日统计的快照，避免重复累加 */
  private seenSessionTotals = new Map<string, { input: number; cache: number; output: number; turns: number }>();
  private today = {
    date: todayDateKey(),
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    turns: 0,
  };
  private currentSession: MetricsSnapshot["currentSession"] = {
    conversationId: null,
    model: null,
    tokens: null,
    contextUsedTokens: null,
    contextLimitTokens: null,
    contextUsagePercent: null,
    firstResponseMs: null,
    lastTurnDurationMs: null,
    lastTokensPerSec: null,
  };

  /**
   * 构造指标采集管理器。
   * @param onUpdate 指标变化时的回调
   */
  constructor(onUpdate: (snapshot: MetricsSnapshot) => void) {
    this.onUpdate = onUpdate;
    this.loadDailyUsage();
  }

  /**
   * 启动配额定时轮询并立即刷新一次。
   * @param intervalMinutes 轮询间隔（分钟）
   * @returns 无返回值
   */
  startQuotaPolling(intervalMinutes: number): void {
    this.stopQuotaPolling();
    const ms = Math.max(1, intervalMinutes) * 60 * 1000;
    void this.refreshQuota();
    this.pollTimer = setInterval(() => {
      void this.refreshQuota();
    }, ms);
  }

  /**
   * 停止配额轮询定时器。
   * @returns 无返回值
   */
  stopQuotaPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * 调用官方 agy usage 命令立即刷新配额。
   * @returns 最新指标快照
   */
  async refreshQuota(): Promise<MetricsSnapshot> {
    const agyPath = resolveAgyCliPath();
    if (!agyPath) {
      this.quotaError = "未找到 ~/.gemini/bin/agy，无法拉取官方配额";
      this.quotaLoading = false;
      this.emit();
      return this.getSnapshot();
    }
    if (this.quotaLoading) {
      return this.getSnapshot();
    }
    this.quotaLoading = true;
    this.quotaError = null;
    this.emit();

    await new Promise<void>((resolve) => {
      execFile(agyPath, ["usage", "--json"], { timeout: 25000 }, (err, stdout, stderr) => {
        if (err) {
          // 若 --json 不被旧版支持，尝试无参数文本模式
          execFile(agyPath, ["usage"], { timeout: 25000 }, (err2, stdout2, stderr2) => {
            this.quotaLoading = false;
            if (err2) {
              this.quotaError = (stderr2 || err2.message || "查询配额失败").trim();
            } else {
              const parsed = parseAgyUsageDetails(stdout2);
              this.quotaItems = parsed.items;
              if (parsed.unlockedModels.length > 0) {
                this.quotaUnlockedModels = parsed.unlockedModels;
              }
              this.quotaUpdatedAt = Date.now();
              this.quotaError = parsed.items.length === 0 ? "未解析到配额条目" : null;
            }
            resolve();
          });
          return;
        }
        this.quotaLoading = false;
        const parsed = parseAgyUsageDetails(stdout);
        if (parsed.items.length > 0) {
          this.quotaItems = parsed.items;
          this.quotaUnlockedModels = parsed.unlockedModels;
          this.quotaUpdatedAt = Date.now();
          this.quotaError = null;
          resolve();
        } else {
          // JSON 输出字段格式变化时回退纯文本格式解析
          execFile(agyPath, ["usage"], { timeout: 25000 }, (err2, stdout2) => {
            if (!err2) {
              const fallbackParsed = parseAgyUsageDetails(stdout2);
              this.quotaItems = fallbackParsed.items;
              if (fallbackParsed.unlockedModels.length > 0) {
                this.quotaUnlockedModels = fallbackParsed.unlockedModels;
              }
              this.quotaUpdatedAt = Date.now();
              this.quotaError = fallbackParsed.items.length === 0 ? (stderr || "未解析到配额条目") : null;
            } else {
              this.quotaError = (stderr || err2.message || "查询配额失败").trim();
            }
            resolve();
          });
        }
      });
    });

    this.emit();
    return this.getSnapshot();
  }

  /**
   * 在 SessionStart / PreInvocation 时即刻同步当前活跃会话的模型名与已有 transcript 统计，
   * 避免思考阶段指标浮卡出现“未捕获模型”或空用量。
   * @param params 活跃会话元信息
   * @returns 无返回值
   */
  syncActiveSessionMeta(params: {
    conversationId: string;
    modelName?: string;
    transcriptPath?: string;
  }): void {
    const parsed = params.transcriptPath ? parseTranscriptMetrics(params.transcriptPath) : null;
    const resolvedModel =
      (params.modelName && params.modelName !== "auto" ? params.modelName : undefined) ||
      parsed?.summary.model ||
      this.currentSession.model;
    const isSameConv = this.currentSession.conversationId === params.conversationId;
    const usedCtx = parsed
      ? parsed.lastInputTokens + parsed.lastCacheReadTokens + parsed.lastOutputTokens
      : isSameConv
        ? this.currentSession.contextUsedTokens
        : null;
    const ctxMetrics = computeContextMetrics(usedCtx, resolvedModel);

    this.currentSession = {
      conversationId: params.conversationId,
      model: resolvedModel ?? null,
      tokens: parsed?.summary ?? (isSameConv ? this.currentSession.tokens : null),
      ...ctxMetrics,
      firstResponseMs: isSameConv ? this.currentSession.firstResponseMs : null,
      lastTurnDurationMs: isSameConv ? this.currentSession.lastTurnDurationMs : null,
      lastTokensPerSec: isSameConv ? this.currentSession.lastTokensPerSec : null,
    };
    this.emit();
  }

  /**
   * 同步某个会话的最新 transcript 用量、响应耗时与均速，并增量累计到今日统计。
   * @param params 会话统计更新参数
   * @returns 解析得到的会话 Token 汇总与最新速率
   */
  recordSessionTranscript(params: {
    conversationId: string;
    transcriptPath?: string;
    modelName?: string;
    firstResponseMs?: number;
    turnDurationMs?: number;
  }): {
    tokens: SessionTokenSummary | null;
    tokensPerSec?: number;
    lastCall?: {
      stepIndex: number | null;
      model: string;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      timestamp: number;
    };
  } {
    this.rolloverTodayIfNeeded();
    const parsed = params.transcriptPath ? parseTranscriptMetrics(params.transcriptPath) : null;
    let tokensPerSec: number | undefined;

    if (parsed) {
      const prev = this.seenSessionTotals.get(params.conversationId) ?? {
        input: 0,
        cache: 0,
        output: 0,
        turns: 0,
      };
      const deltaInput = Math.max(0, parsed.summary.inputTokens - prev.input);
      const deltaCache = Math.max(0, parsed.summary.cacheReadTokens - prev.cache);
      const deltaOutput = Math.max(0, parsed.summary.outputTokens - prev.output);
      const deltaTurns = Math.max(0, parsed.summary.turns - prev.turns);

      if (deltaInput > 0 || deltaCache > 0 || deltaOutput > 0 || deltaTurns > 0) {
        this.today.inputTokens += deltaInput;
        this.today.cacheReadTokens += deltaCache;
        this.today.outputTokens += deltaOutput;
        this.today.turns += deltaTurns;
        this.seenSessionTotals.set(params.conversationId, {
          input: parsed.summary.inputTokens,
          cache: parsed.summary.cacheReadTokens,
          output: parsed.summary.outputTokens,
          turns: parsed.summary.turns,
        });
        this.saveDailyUsage();
      }

      if (params.turnDurationMs && params.turnDurationMs > 200 && parsed.lastOutputTokens > 0) {
        tokensPerSec = Math.round((parsed.lastOutputTokens / (params.turnDurationMs / 1000)) * 10) / 10;
      }
    }

    const resolvedModel = parsed?.summary.model || params.modelName || this.currentSession.model;
    const usedCtx = parsed
      ? parsed.lastInputTokens + parsed.lastCacheReadTokens + parsed.lastOutputTokens
      : this.currentSession.contextUsedTokens;
    const ctxMetrics = computeContextMetrics(usedCtx, resolvedModel);

    this.currentSession = {
      conversationId: params.conversationId,
      model: resolvedModel,
      tokens: parsed?.summary ?? this.currentSession.tokens,
      ...ctxMetrics,
      firstResponseMs: params.firstResponseMs ?? this.currentSession.firstResponseMs,
      lastTurnDurationMs: params.turnDurationMs ?? this.currentSession.lastTurnDurationMs,
      lastTokensPerSec: tokensPerSec ?? this.currentSession.lastTokensPerSec,
    };

    this.emit();
    return {
      tokens: parsed?.summary ?? null,
      tokensPerSec,
      lastCall: parsed
        ? {
            stepIndex: parsed.lastStepIndex,
            model: parsed.summary.model || params.modelName || "未知模型",
            inputTokens: parsed.lastInputTokens,
            cacheReadTokens: parsed.lastCacheReadTokens,
            outputTokens: parsed.lastOutputTokens,
            timestamp: parsed.lastCreatedAtMs ?? Date.now(),
          }
        : undefined,
    };
  }

  /**
   * 判断当前是否处于低配额状态（任一 5 小时窗口剩余 <= 阈值）。
   * @param thresholdPercent 低配额告警百分比阈值
   * @returns 是否低于阈值
   */
  isLowQuota(thresholdPercent: number): boolean {
    if (this.quotaItems.length === 0) return false;
    return this.quotaItems.some(
      (item) =>
        item.label.toLowerCase().includes("five hour") &&
        item.remainingPercent <= thresholdPercent,
    );
  }

  /**
   * 返回当前完整的指标与配额快照。
   * @returns MetricsSnapshot
   */
  getSnapshot(): MetricsSnapshot {
    this.rolloverTodayIfNeeded();
    return {
      quota: {
        items: [...this.quotaItems],
        unlockedModels: [...this.quotaUnlockedModels],
        updatedAt: this.quotaUpdatedAt,
        loading: this.quotaLoading,
        error: this.quotaError,
      },
      today: { ...this.today },
      currentSession: {
        ...this.currentSession,
        tokens: this.currentSession.tokens ? { ...this.currentSession.tokens } : null,
      },
    };
  }

  /**
   * 跨天自动重置今日统计。
   * @returns 无返回值
   */
  private rolloverTodayIfNeeded(): void {
    const key = todayDateKey();
    if (this.today.date !== key) {
      this.today = {
        date: key,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        turns: 0,
      };
      this.saveDailyUsage();
    }
  }

  /**
   * 从磁盘恢复当日累计用量。
   * @returns 无返回值
   */
  private loadDailyUsage(): void {
    try {
      if (!fs.existsSync(DAILY_USAGE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(DAILY_USAGE_PATH, "utf8"));
      if (raw && raw.date === todayDateKey()) {
        this.today = {
          date: raw.date,
          inputTokens: Number(raw.inputTokens) || 0,
          cacheReadTokens: Number(raw.cacheReadTokens) || 0,
          outputTokens: Number(raw.outputTokens) || 0,
          turns: Number(raw.turns) || 0,
        };
      }
    } catch {
      // 忽略损坏的统计缓存
    }
  }

  /**
   * 持久化当日累计用量。
   * @returns 无返回值
   */
  private saveDailyUsage(): void {
    try {
      fs.mkdirSync(APP_DATA_DIR, { recursive: true });
      const tmp = `${DAILY_USAGE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.today, null, 2), "utf8");
      fs.renameSync(tmp, DAILY_USAGE_PATH);
    } catch {
      // 忽略磁盘写入异常
    }
  }

  /**
   * 触发指标快照广播回调。
   * @returns 无返回值
   */
  private emit(): void {
    this.onUpdate(this.getSnapshot());
  }
}
