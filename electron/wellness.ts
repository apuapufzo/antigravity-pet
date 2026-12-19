/**
 * 健康关怀与久坐喝水智能提醒调度模块
 *
 * 设计原则：
 * 1. 纯内存时间戳追踪，结合 Electron powerMonitor 零权限感知系统级键鼠活跃度、供电/低电量与发热状态
 * 2. 支持「智能连续专注感知（模式 A，默认）」与「固定间隔定时（模式 B）」
 * 3. 任务繁忙时静默顺延至任务结束间隙；离开电脑超过 10 分钟（含系统闲置/锁屏/休眠）自动清零专注计时
 * 4. 支持多组自定义免打扰时段（兼容跨午夜如 22:00 ~ 08:30 与午休 12:00 ~ 14:00）与共享防刷屏冷却池
 */

import type {
  WellnessConfig,
  WellnessQuietRange,
  WellnessScene,
  WellnessTopic,
} from "../src/shared/protocol";

/** 连续无活动超过 10 分钟视为已自然休息，重置连续专注计时 */
export const NATURAL_BREAK_MS = 10 * 60 * 1000;

/** 系统级活跃度采样判定阈值（秒）：最近 120 秒内有过键鼠操作视为正在用电脑 */
export const SYSTEM_ACTIVE_THRESHOLD_SEC = 120;

/** 任意两条关怀提醒之间的最小防刷屏间隔（3 分钟） */
export const MIN_ALERT_GAP_MS = 3 * 60 * 1000;

/** 低电量轻提醒触发阈值（%） */
export const LOW_BATTERY_THRESHOLD = 20;

/** 电量回升复位阈值（%）：回充至 30% 以上或插电后允许下一次低电量时再提醒 */
export const LOW_BATTERY_RESET_THRESHOLD = 30;

/** 设备过热轻提醒最小冷却时间（30 分钟） */
export const THERMAL_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

/** 健康关怀提醒输出结果（附带场景标识以匹配专属动画与像素道具） */
export interface WellnessReminderResult {
  scene: WellnessScene;
  text: string;
  shortText: string;
}

/** 可选 macOS 系统级只读信号（零敏感权限） */
export interface WellnessSystemSignals {
  /** 系统当前是否处于锁屏界面（来自 powerMonitor.getSystemIdleState === "locked"） */
  screenLocked?: boolean;
  /** 系统距离上次键鼠操作的闲置秒数（来自 powerMonitor.getSystemIdleTime） */
  systemIdleSeconds?: number;
  /** 当前是否处于电池供电状态 */
  onBattery?: boolean;
  /** 当前电池百分比（0 ~ 100，无法读取或插电时可为空） */
  batteryPercent?: number | null;
  /** 设备当前热状态（来自 powerMonitor.getCurrentThermalState） */
  thermalState?: "unknown" | "nominal" | "fair" | "serious" | "critical";
  /** 当前会话是否刚结束一轮高强度大任务（耗时久或上下文偏高），适合顺势收尾休息 */
  highIntensityJustEnded?: boolean;
}

/** 各关怀主题对应的温和拟人文案池 */
const TOPIC_MESSAGES: Record<
  WellnessTopic,
  Array<{ text: (mins: number) => string; shortText: string }>
> = {
  water: [
    { text: (m) => `连续专注 ${m} 分钟啦，起来喝口温水吧 ♪`, shortText: "喝口水吧 ♪" },
    { text: () => `口渴预警！先抿两口水润润喉再继续～`, shortText: "记得喝水 ♪" },
  ],
  stretch: [
    { text: (m) => `已经连肝 ${m} 分钟啦，起身伸个懒腰走两步吧`, shortText: "起身走走 ♪" },
    { text: () => `肩膀久坐会酸哦，站起来活动 1 分钟吧 ♪`, shortText: "活动一下 ♪" },
  ],
  eyes: [
    { text: (m) => `盯屏 ${m} 分钟咯，远眺窗外 20 秒护护眼吧`, shortText: "远眺护眼 ♪" },
    { text: () => `眨眨眼看看远处，让眼睛和大脑一起缓一缓 ♪`, shortText: "休息下眼睛" },
  ],
  restroom: [
    { text: () => `这波刚好告一段落，去趟洗手间顺便走动下吧`, shortText: "去放松一下" },
    { text: (m) => `连续工作 ${m} 分钟啦，去趟洗手间透透气吧 ♪`, shortText: "歇一会吧 ♪" },
  ],
};

/**
 * 解析 HH:mm 字符串为当天分钟数（0 ~ 1439）。
 * @param hhmm 时间字符串（如 "22:00"）
 * @returns 当天分钟数；非法格式返回 null
 */
function parseTimeToMinutes(hhmm: string): number | null {
  const m = (hhmm || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

/**
 * 判断指定时刻是否落在单个自定义免打扰时段内（自动支持跨午夜如 22:00 ~ 08:30 与日间如 12:00 ~ 14:00）。
 * @param now 当前时间 Date
 * @param startHHMM 开始时刻（HH:mm）
 * @param endHHMM 结束时刻（HH:mm）
 * @returns 是否处于该免打扰时段
 */
export function isWithinQuietHours(now: Date, startHHMM: string, endHHMM: string): boolean {
  const start = parseTimeToMinutes(startHHMM);
  const end = parseTimeToMinutes(endHHMM);
  if (start === null || end === null || start === end) {
    return false;
  }
  const cur = now.getHours() * 60 + now.getMinutes();
  if (start < end) {
    return cur >= start && cur < end;
  }
  // 跨午夜时段（例如 22:00 -> 08:30）
  return cur >= start || cur < end;
}

/**
 * 判断指定时刻是否命中任意一条免打扰时段。
 * @param now 当前时间 Date
 * @param ranges 免打扰时段列表
 * @returns 命中任意时段返回 true
 */
export function isWithinAnyQuietRange(now: Date, ranges: WellnessQuietRange[]): boolean {
  if (!Array.isArray(ranges) || ranges.length === 0) return false;
  return ranges.some((r) => isWithinQuietHours(now, r.start, r.end));
}

/**
 * 解析配置中的有效免打扰时段列表（向后兼容旧版 quietStart/quietEnd）。
 * @param cfg 健康关怀配置
 * @returns 时段数组
 */
function resolveQuietRanges(cfg: WellnessConfig): WellnessQuietRange[] {
  if (Array.isArray(cfg.quietRanges)) {
    return cfg.quietRanges;
  }
  if (cfg.quietStart && cfg.quietEnd) {
    return [{ start: cfg.quietStart, end: cfg.quietEnd }];
  }
  return [];
}

/**
 * 按配置生成当前轮次展示的健康关怀文案与匹配场景（即便使用自定义文案也会轮换主题动画）。
 * @param cfg 健康关怀配置
 * @param elapsedMinutes 本轮累计专注/间隔分钟数
 * @param rotationIndex 轮换游标
 * @returns 场景标识、完整桌宠文案与紧凑吉祥物短文案
 */
export function pickWellnessMessage(
  cfg: WellnessConfig,
  elapsedMinutes: number,
  rotationIndex: number,
): WellnessReminderResult {
  const topics: WellnessTopic[] =
    cfg.topics && cfg.topics.length > 0 ? cfg.topics : ["water", "stretch", "eyes", "restroom"];
  const topic = topics[Math.abs(rotationIndex) % topics.length];

  const customList = (cfg.customMessages || "")
    .split(/[\n|｜]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (customList.length > 0) {
    const picked = customList[Math.abs(rotationIndex) % customList.length];
    return {
      scene: topic,
      text: picked,
      shortText: picked.length > 10 ? `${picked.slice(0, 9)}…` : picked,
    };
  }

  const pool = TOPIC_MESSAGES[topic] ?? TOPIC_MESSAGES.water;
  const variant = pool[Math.floor(Math.abs(rotationIndex) / topics.length) % pool.length];
  const mins = Math.max(1, Math.round(elapsedMinutes));
  return {
    scene: topic,
    text: variant.text(mins),
    shortText: variant.shortText,
  };
}

/** 纯内存健康关怀提醒调度器 */
export class WellnessScheduler {
  private focusStartedAt: number | null = null;
  private lastActivityAt: number | null = null;
  private intervalAnchorAt: number;
  private pendingDue = false;
  private pausedBySystem = false;
  private rotationIndex = 0;
  private lastAlertAt = 0;
  private lowBatteryAlerted = false;
  private lastThermalAlertAt = 0;
  private thermalOverheated = false;

  /**
   * 构造健康关怀调度器。
   * @param nowMs 初始时间戳（默认 Date.now()）
   */
  constructor(nowMs = Date.now()) {
    this.intervalAnchorAt = nowMs;
  }

  /**
   * 记录一次宿主活跃事件（PreInvocation / PreToolUse / PostToolUse / Stop）。
   * 若系统正处于休眠/锁屏暂停态则忽略后台任务回调，避免合盖期间误累计；
   * 若距离上次活跃超过 10 分钟，视为刚休息回来并重新开启本轮连续专注计时。
   * @param nowMs 当前时间戳
   * @returns 无返回值
   */
  recordActivity(nowMs = Date.now()): void {
    if (this.pausedBySystem) {
      return;
    }
    if (
      this.focusStartedAt === null ||
      (this.lastActivityAt !== null && nowMs - this.lastActivityAt >= NATURAL_BREAK_MS)
    ) {
      this.focusStartedAt = nowMs;
      this.pendingDue = false;
    }
    this.lastActivityAt = nowMs;
  }

  /**
   * 系统进入睡眠或锁屏时重置连续专注计时，避免离开电脑期间误累计。
   * @returns 无返回值
   */
  onSystemAway(): void {
    this.pausedBySystem = true;
    this.focusStartedAt = null;
    this.lastActivityAt = null;
    this.pendingDue = false;
  }

  /**
   * 系统唤醒或解锁屏幕时恢复计时起点。
   * @param nowMs 当前时间戳
   * @returns 无返回值
   */
  onSystemBack(nowMs = Date.now()): void {
    this.pausedBySystem = false;
    this.focusStartedAt = null;
    this.lastActivityAt = null;
    this.intervalAnchorAt = nowMs;
    this.pendingDue = false;
  }

  /**
   * 接通外接电源时立刻重置低电量已提醒标记，确保下次再拔电低电量时可正常提醒。
   * @returns 无返回值
   */
  onPowerAC(): void {
    this.lowBatteryAlerted = false;
  }

  /**
   * 用户点击气泡或摸头回应提醒后立即重置下一轮计时。
   * @param nowMs 当前时间戳
   * @returns 无返回值
   */
  acknowledge(nowMs = Date.now()): void {
    this.focusStartedAt = null;
    this.lastActivityAt = null;
    this.intervalAnchorAt = nowMs;
    this.pendingDue = false;
    this.lastAlertAt = nowMs;
  }

  /**
   * 评估当前时刻是否应当弹出一次健康关怀或系统环境轻提醒。
   * @param cfg 当前健康关怀配置
   * @param opts 运行态上下文（当前时间戳、宿主是否繁忙、桌宠是否处于休眠态、可选系统信号）
   * @returns 到点且处于非繁忙间隙时返回场景与文案，否则返回 null
   */
  evaluate(
    cfg: WellnessConfig,
    opts: {
      nowMs?: number;
      isBusy: boolean;
      isSleeping: boolean;
      signals?: WellnessSystemSignals;
    },
  ): WellnessReminderResult | null {
    if (!cfg.enabled || this.pausedBySystem) {
      return null;
    }
    const nowMs = opts.nowMs ?? Date.now();
    const signals = opts.signals ?? {};

    // 锁屏界面硬拦截：掀盖未解锁时既不累计盯屏，也不消费低电量/发热等一次性提醒
    if (signals.screenLocked) {
      this.focusStartedAt = null;
      this.lastActivityAt = null;
      this.pendingDue = false;
      this.intervalAnchorAt = nowMs;
      return null;
    }

    // 0. 同步电池与热状态复位条件（即使在免打扰或繁忙期间也保持状态机准确）
    if (
      signals.onBattery === false ||
      (typeof signals.batteryPercent === "number" &&
        signals.batteryPercent >= LOW_BATTERY_RESET_THRESHOLD)
    ) {
      this.lowBatteryAlerted = false;
    }
    if (signals.thermalState === "nominal" || signals.thermalState === "fair") {
      this.thermalOverheated = false;
    }

    // 1. 免打扰多时段校验（命中任意一条立即静默）
    if (cfg.quietHoursEnabled && isWithinAnyQuietRange(new Date(nowMs), resolveQuietRanges(cfg))) {
      this.pendingDue = false;
      return null;
    }

    // 2. 融合全系统键鼠活跃度（零权限 IOKit 空闲秒数）
    const useSystemIdle =
      cfg.systemIdleTracking !== false &&
      typeof signals.systemIdleSeconds === "number" &&
      Number.isFinite(signals.systemIdleSeconds);
    const systemIdleSec = useSystemIdle ? Math.max(0, signals.systemIdleSeconds as number) : null;
    const naturalBreakSec = NATURAL_BREAK_MS / 1000;

    if (systemIdleSec !== null) {
      if (systemIdleSec >= naturalBreakSec) {
        // 全系统已连续闲置超 10 分钟：判定已离开座位，复位本轮计时
        this.focusStartedAt = null;
        this.lastActivityAt = null;
        this.pendingDue = false;
        this.intervalAnchorAt = nowMs;
      } else if (systemIdleSec < SYSTEM_ACTIVE_THRESHOLD_SEC) {
        // 用户近期在任意应用操作了电脑：将活跃时间纳入连续盯屏统计
        const activeAt = nowMs - systemIdleSec * 1000;
        if (
          this.focusStartedAt === null ||
          (this.lastActivityAt !== null && activeAt - this.lastActivityAt >= NATURAL_BREAK_MS)
        ) {
          this.focusStartedAt = activeAt;
          this.pendingDue = false;
        }
        if (this.lastActivityAt === null || activeAt > this.lastActivityAt) {
          this.lastActivityAt = activeAt;
        }
      }
    }

    // 3. 共享冷却时间保护，避免多类提醒短时间内连环弹出
    const inAlertCooldown = this.lastAlertAt > 0 && nowMs - this.lastAlertAt < MIN_ALERT_GAP_MS;

    // 4. 专注 / 定时久坐喝水到点判定（先标记 pendingDue，繁忙时顺延至结束间隙）
    const intervalMins = Math.max(5, Math.min(360, cfg.intervalMinutes || 45));
    const intervalMs = intervalMins * 60 * 1000;
    let elapsedMinutes = intervalMins;

    if (cfg.mode === "focus") {
      if (
        !useSystemIdle &&
        this.lastActivityAt !== null &&
        nowMs - this.lastActivityAt >= NATURAL_BREAK_MS
      ) {
        this.focusStartedAt = null;
        this.pendingDue = false;
      }
      if (this.focusStartedAt !== null) {
        const focusedMs = nowMs - this.focusStartedAt;
        const earlyWrapThresholdMs = Math.max(20, Math.round(intervalMins * 0.7)) * 60 * 1000;
        if (
          focusedMs >= intervalMs ||
          (signals.highIntensityJustEnded && focusedMs >= earlyWrapThresholdMs)
        ) {
          this.pendingDue = true;
          elapsedMinutes = Math.max(1, Math.round(focusedMs / 60_000));
        }
      }
    } else {
      const userAway = systemIdleSec !== null ? systemIdleSec >= naturalBreakSec : opts.isSleeping;
      if (!userAway && nowMs - this.intervalAnchorAt >= intervalMs) {
        this.pendingDue = true;
        elapsedMinutes = Math.max(1, Math.round((nowMs - this.intervalAnchorAt) / 60_000));
      }
    }

    // 宿主正在思考/执行工具时绝不打断
    if (opts.isBusy || inAlertCooldown) {
      return null;
    }

    // 5. 优先评估低电量跃迁轻提醒（未插电且电量 <= 20%，仅提醒一次直到充电/回升）
    if (
      cfg.lowBatteryAlertEnabled !== false &&
      !this.lowBatteryAlerted &&
      signals.onBattery === true &&
      typeof signals.batteryPercent === "number" &&
      signals.batteryPercent > 0 &&
      signals.batteryPercent <= LOW_BATTERY_THRESHOLD
    ) {
      const pct = Math.round(signals.batteryPercent);
      this.lowBatteryAlerted = true;
      this.lastAlertAt = nowMs;
      return {
        scene: "battery",
        text: `电量只剩 ${pct}% 啦，插上电源顺便歇口气吧 ♪`,
        shortText: `电量 ${pct}% ♪`,
      };
    }

    // 6. 评估设备发热轻提醒（仅 serious / critical，且带 30 分钟冷却）
    if (
      cfg.thermalAlertEnabled !== false &&
      (signals.thermalState === "serious" || signals.thermalState === "critical") &&
      !this.thermalOverheated &&
      nowMs - this.lastThermalAlertAt >= THERMAL_ALERT_COOLDOWN_MS
    ) {
      this.thermalOverheated = true;
      this.lastThermalAlertAt = nowMs;
      this.lastAlertAt = nowMs;
      return {
        scene: "thermal",
        text: "电脑有点发烫啦，和它一起歇两分钟缓一缓吧",
        shortText: "电脑发烫啦",
      };
    }

    // 7. 触发久坐 / 喝水 / 护眼 / 洗手间轮换提醒
    if (!this.pendingDue) return null;
    const msg = pickWellnessMessage(cfg, elapsedMinutes, this.rotationIndex);
    this.rotationIndex += 1;
    this.pendingDue = false;
    this.focusStartedAt = null;
    this.intervalAnchorAt = nowMs;
    this.lastAlertAt = nowMs;
    return msg;
  }

  /**
   * 构造一条用于「试看提醒」的即时预览文案与场景（每次点击按已选主题顺序轮换，不修改真实专注计时状态）。
   * @param cfg 当前健康关怀配置
   * @returns 预览场景与文案对象
   */
  buildPreview(cfg: WellnessConfig): WellnessReminderResult {
    const msg = pickWellnessMessage(cfg, cfg.intervalMinutes || 45, this.rotationIndex);
    this.rotationIndex += 1;
    return msg;
  }
}
