/**
 * Antigravity Pet Electron 主进程入口
 * 串联：双宠物独立配置、Hooks 状态机、真实配额与用量采集、Swift 原生窗口追踪、系统托盘与多窗口编排。
 */

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  screen,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  ActiveReminderAlert,
  AppConfig,
  AttentionDecision,
  CompanionGrowthSnapshot,
  CompanionTitleKey,
  CustomBackgroundMeta,
  DiagnosticLevel,
  DispatchTaskRequest,
  EnvironmentStatus,
  HostClientType,
  MetricsSnapshot,
  PendingAttentionPayload,
  PetLibraryItem,
  PetStateName,
  PetStatePayload,
  ReminderRepeat,
  ScheduledReminder,
  SessionSnapshot,
  StatsWindowKey,
} from "../src/shared/protocol";
import { STATE_LABELS } from "../src/shared/tool-labels";
import { readActiveAccountProfile } from "./account";
import {
  APP_DATA_DIR,
  CODEX_PETS_DIR,
  createDefaultConfig,
  loadConfig,
  saveConfig,
  USER_PETS_DIR,
} from "./config";
import { DiagnosticsLogger } from "./diagnostics";
import {
  loadPersistedGrowthState,
  savePersistedGrowthState,
} from "./growth";
import {
  GLOBAL_HOOKS_PATH,
  inspectHooksStatus,
  installHooks,
  uninstallHooks,
} from "./hooks-installer";
import { SessionStateServer } from "./ipc-server";
import { MetricsManager, resolveAgyCliPath } from "./metrics";
import { loadPetLibrary } from "./pet-registry";
import { ReminderStore } from "./reminders";
import { calcCacheHitRate, StatsStore } from "./stats-store";
import {
  dispatchTaskViaAgy,
  getAvailableModels,
  listLocalProjects,
} from "./task-dispatcher";
import {
  DEFAULT_HOST_THEME_PLUGIN_DIR,
  inspectHostThemePlugin,
  removeHostThemePlugin,
  syncHostThemePlugin,
} from "./theme-sync";
import { AppUpdater, AUTO_CHECK_COOLDOWN_MS } from "./updater";
import { WellnessScheduler, type WellnessSystemSignals } from "./wellness";
import { computeAnchorOffsetFromScreen, NativeWindowTracker } from "./window-tracker";
import { resolveAppPaths, WindowManager } from "./windows";

// 确保单实例运行，重复启动时唤醒已有主界面
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let currentConfig: AppConfig = loadConfig();
let petLibrary: PetLibraryItem[] = [];
let pendingAttention: PendingAttentionPayload | null = null;
let tray: Tray | null = null;
let lastPetInteractionAt = 0;

let windowManager: WindowManager;
let stateServer: SessionStateServer;
let metricsManager: MetricsManager;
let statsStore: StatsStore;
let windowTracker: NativeWindowTracker;
let appPaths: ReturnType<typeof resolveAppPaths>;
let metricsRefreshTimer: NodeJS.Timeout | null = null;
let trayRebuildTimer: NodeJS.Timeout | null = null;
let levelUpDelayTimer: NodeJS.Timeout | null = null;
let wellnessCheckTimer: NodeJS.Timeout | null = null;
const wellnessScheduler = new WellnessScheduler();
let reminderCheckTimer: NodeJS.Timeout | null = null;
let reminderStore: ReminderStore;
let appUpdater: AppUpdater;
let updateStartupTimer: NodeJS.Timeout | null = null;
let updatePeriodicTimer: NodeJS.Timeout | null = null;
let healthHeartbeatTimer: NodeJS.Timeout | null = null;
let wakeRecoverTimer: NodeJS.Timeout | null = null;
let themeSyncDebounceTimer: NodeJS.Timeout | null = null;
const diagnostics = new DiagnosticsLogger({
  logFilePath: path.join(APP_DATA_DIR, "logs", "app.log"),
});
let activeReminderAlerts: ActiveReminderAlert[] = [];

process.on("uncaughtException", (err) => {
  diagnostics.error("main", `未捕获异常: ${err.message}`, err.stack);
  diagnostics.flushSync();
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  diagnostics.error("main", `未处理的 Promise 拒绝: ${msg}`, stack);
});
let cachedBatteryPercent: number | null = null;
let lastBatteryCheckAt = 0;
let batteryCheckInFlight = false;
let lastHostFrontmost = false;
let lastBroadcastGrowthSig = "";
let growthBaselineReady = false;
let lastAnnouncedLevel: number | null = null;
let lastAnnouncedTitleKey: CompanionTitleKey | undefined;
let pendingLevelUp: { level: number; title: string; titleChanged: boolean } | null = null;
let pendingTitleChange: { title: string; titleKey: CompanionTitleKey } | null = null;
let lastTitleChangeBubbleAt = 0;
let lastLowQuotaBubbleAt = 0;
let lastHighContextConvId = "";
let lastHighContextBubbleAt = 0;

/** 正在执行任务中的繁忙态集合（此期间不打断工作态弹出拟人化提醒） */
const BUSY_PET_STATES = new Set<PetStateName>([
  "thinking",
  "reading",
  "coding",
  "command",
  "searching",
  "subagent",
  "running",
  "needs_input",
]);

/**
 * 同步伴侣成长快照并在满足升级条件时登记待播报升级事件（仅在任务结束间隙触发，绝不在首次扫盘刷屏）。
 * @param allowCelebrate 是否允许登记升级庆祝（启动历史扫盘期间传 false）
 * @returns 最新成长快照
 */
function syncGrowthSnapshot(allowCelebrate: boolean): CompanionGrowthSnapshot {
  const growth = statsStore.getGrowthSnapshot();
  const sig = `${growth.level}|${growth.xp}|${growth.titleKey}`;
  if (sig !== lastBroadcastGrowthSig) {
    lastBroadcastGrowthSig = sig;
    windowManager.broadcast("growth:updated", growth);
  }

  if (!allowCelebrate || !growthBaselineReady) {
    if (lastAnnouncedLevel === null || growth.level > lastAnnouncedLevel) {
      lastAnnouncedLevel = growth.level;
      lastAnnouncedTitleKey = growth.titleKey;
      savePersistedGrowthState({
        lastAnnouncedLevel: growth.level,
        lastTitleKey: growth.titleKey,
      });
    }
    return growth;
  }

  if (lastAnnouncedLevel !== null && growth.level > lastAnnouncedLevel) {
    pendingLevelUp = {
      level: growth.level,
      title: growth.title,
      titleChanged: Boolean(lastAnnouncedTitleKey && lastAnnouncedTitleKey !== growth.titleKey),
    };
    pendingTitleChange = null;
  } else if (
    lastAnnouncedTitleKey &&
    growth.titleKey !== lastAnnouncedTitleKey &&
    growth.titleKey !== "starter" &&
    growth.titleKey !== "recharging"
  ) {
    pendingTitleChange = {
      title: growth.title,
      titleKey: growth.titleKey,
    };
  } else if (growth.titleKey === "recharging" && lastAnnouncedTitleKey !== "recharging") {
    lastAnnouncedTitleKey = "recharging";
    if (lastAnnouncedLevel !== null) {
      savePersistedGrowthState({
        lastAnnouncedLevel,
        lastTitleKey: lastAnnouncedTitleKey,
      });
    }
  }
  return growth;
}

/**
 * 在任务结束间隙（ready / idle）按优先级触发升级庆祝、新称号解锁或高上下文拟人化气泡（不打断工作态）。
 * @returns 无返回值
 */
function maybeEmitTaskEndPersonaBubbles(): void {
  const primary = stateServer.getPrimarySession(currentConfig.desktopPet.hostScope ?? "both");
  const curState: PetStateName = primary?.effectiveState ?? "idle";
  if (BUSY_PET_STATES.has(curState)) return;

  // 1. 优先处理待播报的升级庆祝（像素烟花彩纸 + 欢呼双跳）
  if (pendingLevelUp && currentConfig.growth.enabled && currentConfig.growth.personaBubblesEnabled) {
    const queued = pendingLevelUp;
    pendingLevelUp = null;
    pendingTitleChange = null;
    const latestGrowth = statsStore.getGrowthSnapshot();
    lastAnnouncedLevel = Math.max(lastAnnouncedLevel ?? 0, queued.level);
    lastAnnouncedTitleKey = latestGrowth.titleKey;
    savePersistedGrowthState({
      lastAnnouncedLevel,
      lastTitleKey: lastAnnouncedTitleKey,
    });

    if (levelUpDelayTimer) {
      clearTimeout(levelUpDelayTimer);
    }
    levelUpDelayTimer = setTimeout(() => {
      levelUpDelayTimer = null;
      const nowPrimary = stateServer.getPrimarySession(currentConfig.desktopPet.hostScope ?? "both");
      if (nowPrimary && BUSY_PET_STATES.has(nowPrimary.effectiveState)) return;
      if (!currentConfig.growth.enabled || !currentConfig.growth.personaBubblesEnabled) return;
      const text = queued.titleChanged
        ? `升到 Lv.${queued.level} · 解锁「${queued.title}」♪`
        : `刚啃完这波任务，升到 Lv.${queued.level} 啦 ♪`;
      windowManager.broadcast("pet:persona-bubble", {
        kind: "levelup",
        text,
        shortText: `升到 Lv.${queued.level} ♪`,
        animation: "levelup",
        ts: Date.now(),
      });
    }, 1400);
    return;
  }

  // 2. 周度习惯称号单独切换时的轻庆祝（金色像素星光 + 1 小时防抖冷却）
  if (
    pendingTitleChange &&
    currentConfig.growth.enabled &&
    currentConfig.growth.personaBubblesEnabled
  ) {
    const queuedTitle = pendingTitleChange;
    pendingTitleChange = null;
    lastAnnouncedTitleKey = queuedTitle.titleKey;
    if (lastAnnouncedLevel !== null) {
      savePersistedGrowthState({
        lastAnnouncedLevel,
        lastTitleKey: lastAnnouncedTitleKey,
      });
    }
    const now = Date.now();
    if (now - lastTitleChangeBubbleAt >= 60 * 60 * 1000) {
      lastTitleChangeBubbleAt = now;
      windowManager.broadcast("pet:persona-bubble", {
        kind: "title_change",
        text: `本周解锁新称号「${queuedTitle.title}」♪`,
        shortText: `称号·${queuedTitle.title}`,
        animation: "title",
        ts: now,
      });
      return;
    }
  }

  // 3. 上下文窗口占用 >= 85% 时的轻提示（同会话 20 分钟冷却）
  if (currentConfig.growth.personaBubblesEnabled) {
    const cs = metricsManager.getSnapshot().currentSession;
    const now = Date.now();
    if (
      cs.contextUsagePercent != null &&
      cs.contextUsagePercent >= 85 &&
      (cs.conversationId !== lastHighContextConvId || now - lastHighContextBubbleAt > 20 * 60 * 1000)
    ) {
      lastHighContextConvId = cs.conversationId ?? "";
      lastHighContextBubbleAt = now;
      windowManager.broadcast("pet:persona-bubble", {
        kind: "high_context",
        text: `脑容量快满啦（${cs.contextUsagePercent.toFixed(1)}%），建议开新会话`,
        shortText: `上下文 ${cs.contextUsagePercent.toFixed(0)}%`,
        ts: now,
      });
      return;
    }
  }

  // 4. 健康关怀 / 久坐喝水智能提醒（在任务结束间隙触发，高强度大任务刚收尾可顺势温和提醒）
  const cs = metricsManager.getSnapshot().currentSession;
  const highIntensityJustEnded = Boolean(
    (primary?.lastTurnDurationMs && primary.lastTurnDurationMs >= 90_000) ||
      (cs.contextUsagePercent != null && cs.contextUsagePercent >= 80),
  );
  maybeEmitWellnessReminder(highIntensityJustEnded);
}

/**
 * 异步只读查询 macOS 当前电池百分比（仅在电池供电且开启低电量提醒时最多每 60 秒执行一次，插电态零开销）。
 * @returns 无返回值
 */
function refreshBatteryPercentAsync(): void {
  if (batteryCheckInFlight) return;
  const now = Date.now();
  if (now - lastBatteryCheckAt < 60_000) return;
  batteryCheckInFlight = true;
  lastBatteryCheckAt = now;
  execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 1500 }, (err, stdout) => {
    batteryCheckInFlight = false;
    if (err || !stdout) return;
    const match = stdout.match(/(\d{1,3})%/);
    if (match) {
      const pct = Number(match[1]);
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        cachedBatteryPercent = pct;
      }
    }
  });
}

/**
 * 采集零权限 macOS 系统只读状态信号（系统闲置秒数、供电与电量、热降频档位）。
 * @param highIntensityJustEnded 本次评估是否紧跟在一轮高强度任务收尾之后
 * @returns WellnessSystemSignals
 */
function collectWellnessSignals(highIntensityJustEnded: boolean): WellnessSystemSignals {
  const wl = currentConfig.wellness;
  const signals: WellnessSystemSignals = { highIntensityJustEnded };

  try {
    if (typeof powerMonitor.getSystemIdleState === "function") {
      signals.screenLocked = powerMonitor.getSystemIdleState(60) === "locked";
    }
  } catch {
    // 忽略异常环境
  }

  if (wl?.systemIdleTracking !== false) {
    try {
      signals.systemIdleSeconds = powerMonitor.getSystemIdleTime();
    } catch {
      // 忽略异常环境
    }
  }

  if (wl?.lowBatteryAlertEnabled !== false) {
    try {
      const onBattery =
        typeof powerMonitor.isOnBatteryPower === "function"
          ? powerMonitor.isOnBatteryPower()
          : false;
      signals.onBattery = onBattery;
      if (onBattery) {
        refreshBatteryPercentAsync();
        signals.batteryPercent = cachedBatteryPercent;
      } else {
        cachedBatteryPercent = null;
        signals.batteryPercent = null;
      }
    } catch {
      // 忽略异常环境
    }
  }

  if (wl?.thermalAlertEnabled !== false) {
    try {
      if (typeof powerMonitor.getCurrentThermalState === "function") {
        signals.thermalState = powerMonitor.getCurrentThermalState();
      }
    } catch {
      // 忽略异常环境
    }
  }

  return signals;
}

/**
 * 评估并在合适时机发送一次健康关怀提醒（任务繁忙或免打扰时段内绝不打扰）。
 * @param highIntensityJustEnded 是否刚结束一轮高强度大任务
 * @returns 无返回值
 */
function maybeEmitWellnessReminder(highIntensityJustEnded = false): void {
  if (!currentConfig.wellness?.enabled || !stateServer || !windowManager) return;
  const primary = stateServer.getPrimarySession(currentConfig.desktopPet.hostScope ?? "both");
  const curState: PetStateName = primary?.effectiveState ?? "idle";
  const isBusy = BUSY_PET_STATES.has(curState);
  const isSleeping = curState === "sleep";
  const msg = wellnessScheduler.evaluate(currentConfig.wellness, {
    isBusy,
    isSleeping,
    signals: collectWellnessSignals(highIntensityJustEnded),
  });
  if (!msg) return;
  windowManager.broadcast("pet:persona-bubble", {
    kind: "wellness",
    text: msg.text,
    shortText: msg.shortText,
    animation: "wellness",
    wellnessScene: msg.scene,
    interactive: true,
    durationMs: 7500,
    ts: Date.now(),
  });
}

/**
 * 按健康关怀开关启停轻量检查定时器（每 30 秒检查一次；关闭总开关后彻底零定时器）。
 * @returns 无返回值
 */
function syncWellnessTimer(): void {
  if (wellnessCheckTimer) {
    clearInterval(wellnessCheckTimer);
    wellnessCheckTimer = null;
  }
  if (!currentConfig.wellness?.enabled) return;
  wellnessCheckTimer = setInterval(() => {
    maybeEmitWellnessReminder();
  }, 30_000);
}

/**
 * 播放 macOS 原生柔和提示音（Glass.aiff，音量 0.45；异步非阻塞，关闭开关时完全静默）。
 * @returns 无返回值
 */
function playGentleReminderChime(): void {
  if (currentConfig.reminders?.soundEnabled === false) return;
  if (process.platform !== "darwin") return;
  const soundFile = "/System/Library/Sounds/Glass.aiff";
  if (!fs.existsSync(soundFile)) return;
  execFile("/usr/bin/afplay", ["-v", "0.45", soundFile], { timeout: 4000 }, () => {
    // 忽略音频播放异常
  });
}

/**
 * 广播当前活跃的定时提醒浮窗队列并同步显示/隐藏浮窗。
 * @returns 无返回值
 */
function syncReminderAlertsUi(): void {
  if (!windowManager) return;
  windowManager.syncReminderWindow(activeReminderAlerts);
  windowManager.broadcast("reminders:alerts-updated", activeReminderAlerts);
}

/**
 * 巡检是否有到点的定时事件提醒（锁屏态等待解锁；合盖错过 <= 30 分钟解锁后柔和补提）。
 * @returns 无返回值
 */
function pollScheduledReminders(): void {
  if (!reminderStore || !windowManager) return;
  const screenLocked =
    typeof powerMonitor.getSystemIdleState === "function" &&
    powerMonitor.getSystemIdleState(60) === "locked";
  const due = reminderStore.pollDue(Date.now(), screenLocked);
  if (due.length === 0) {
    syncReminderTimer();
    return;
  }

  activeReminderAlerts = [...activeReminderAlerts, ...due];
  syncReminderAlertsUi();
  windowManager.broadcast("reminders:updated", reminderStore.list());
  playGentleReminderChime();
  // 触发宠物像素双铃小闹钟摇晃动画与短气泡
  const first = due[0];
  windowManager.broadcast("pet:persona-bubble", {
    kind: "wellness",
    text: `叮咚！到点啦：${first.title}`,
    shortText: "叮咚！到点啦",
    animation: "wellness",
    wellnessScene: "alarm",
    interactive: false,
    durationMs: 3200,
    ts: Date.now(),
  });
  syncReminderTimer();
}

/**
 * 精准调度下一次定时提醒唤醒（在最后 1 分钟内按毫秒精准对齐至整点 :00 触发，远期每 60 秒轻同步防时钟漂移；无待触发事件时零定时器）。
 * @returns 无返回值
 */
function syncReminderTimer(): void {
  if (reminderCheckTimer) {
    clearTimeout(reminderCheckTimer);
    reminderCheckTimer = null;
  }
  if (!reminderStore) return;
  const pending = reminderStore.list().filter((r) => r.enabled && !r.completed);
  if (pending.length === 0) return;

  const earliestAt = pending.reduce((min, r) => {
    const t = r.snoozeAt ?? r.triggerAt;
    return t < min ? t : min;
  }, Infinity);
  const deltaMs = earliestAt - Date.now();
  // 若已到点且可能正处于锁屏态，每 5 秒轻复查一次等待解锁；否则精准对齐到触发时刻 + 60ms（最长单次等待 60 秒）
  const delayMs = deltaMs <= 0 ? 5_000 : Math.min(60_000, Math.max(120, deltaMs + 60));
  reminderCheckTimer = setTimeout(() => {
    reminderCheckTimer = null;
    pollScheduledReminders();
  }, delayMs);
}

/**
 * 5h 配额触及低阈值时发送拟人化温和气泡提醒（30 分钟冷却且不打断繁忙工作态）。
 * @returns 无返回值
 */
function maybeEmitLowQuotaPersonaBubble(): void {
  if (!currentConfig.growth.personaBubblesEnabled) return;
  if (!metricsManager.isLowQuota(currentConfig.metrics.lowQuotaThreshold)) return;
  const now = Date.now();
  if (now - lastLowQuotaBubbleAt < 30 * 60 * 1000) return;
  const primary = stateServer.getPrimarySession(currentConfig.desktopPet.hostScope ?? "both");
  if (primary && BUSY_PET_STATES.has(primary.effectiveState)) return;

  lastLowQuotaBubbleAt = now;
  windowManager.broadcast("pet:persona-bubble", {
    kind: "low_quota",
    text: "吃太撑啦，5h 配额快见底咯",
    shortText: "5h 配额偏低",
    ts: now,
  });
}

/**
 * 从最近用户输入清洗紧凑会话标题摘要（当 transcript 尚未完成扫描时作为回退）。
 * @param raw 原始输入文本
 * @returns 清洗后的短标题
 */
function summarizeUserInput(raw?: string): string {
  if (!raw) return "";
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const cleaned = (match ? match[1] : raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > 40 ? `${cleaned.slice(0, 39)}…` : cleaned;
}

/**
 * 为实时会话快照补全真实会话标题与 主 / 子 / 蜂 角色归属。
 * @param sessions 原始实时会话数组
 * @returns 补全标题与角色后的会话数组
 */
function enrichSessions(sessions: SessionSnapshot[]): SessionSnapshot[] {
  return sessions.map((s) => {
    const meta = statsStore ? statsStore.getSessionMeta(s.conversationId) : null;
    const shortId = s.conversationId.slice(0, 8);
    const metaTitle = meta?.title && meta.title !== shortId ? meta.title : "";
    const title = metaTitle || summarizeUserInput(s.lastUserInput) || `会话 #${shortId}`;
    return {
      ...s,
      title,
      agentRole: meta?.role ?? "main",
      agentLabel: meta?.label ?? "主",
      rootConversationId: meta?.rootId ?? s.conversationId,
      project:
        s.project && s.project !== "Antigravity"
          ? s.project
          : meta?.project || s.project || "Antigravity",
    };
  });
}

/**
 * 汇总生成推送给双宠物浮窗的最新实时状态载荷。
 * @returns PetStatePayload
 */
function buildPetStatePayload(): PetStatePayload {
  const scope = currentConfig.desktopPet.hostScope ?? "both";
  const primary = stateServer.getPrimarySession(scope);
  const lowQuota = metricsManager.isLowQuota(currentConfig.metrics.lowQuotaThreshold);
  const fallbackClient: HostClientType = scope === "antigravity-ide" ? "antigravity-ide" : "antigravity";
  if (!primary) {
    return {
      state: "idle",
      detailText: lowQuota ? "配额偏低" : STATE_LABELS.idle,
      client: fallbackClient,
      hostFrontmost: windowTracker.isAnyHostFrontmost(),
      lowQuota,
      updatedAt: Date.now(),
    };
  }
  const detailText =
    primary.effectiveState === "sleep"
      ? STATE_LABELS.sleep
      : primary.toolDetail || STATE_LABELS[primary.effectiveState];
  return {
    state: primary.effectiveState,
    detailText,
    toolName: primary.toolName,
    conversationId: primary.conversationId,
    client: primary.client,
    hostFrontmost: windowTracker.isAnyHostFrontmost(),
    lowQuota,
    updatedAt: primary.updatedAt,
  };
}

/**
 * 格式化 Token 数量为紧凑人类可读格式。
 * @param n Token 数量
 * @returns 格式化字符串
 */
function formatTokensCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * 构造并刷新 macOS 菜单栏托盘菜单（包含实时配额、用量、快捷开关与宿主唤起）。
 * @returns 无返回值
 */
function rebuildTrayMenu(): void {
  if (!tray) return;
  const metrics = metricsManager.getSnapshot();
  const primary = stateServer.getPrimarySession();
  const stateLabel = primary ? STATE_LABELS[primary.effectiveState] : STATE_LABELS.idle;

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: `状态：${stateLabel}${primary?.project ? ` · ${primary.project}` : ""}`,
      enabled: false,
    },
  ];

  if (currentConfig.metrics.showMetricsInTray) {
    const hiddenSet = new Set(currentConfig.metrics.hiddenQuotaGroups ?? []);
    const visibleQuotas = metrics.quota.items.filter((q) => !hiddenSet.has(q.group));
    if (visibleQuotas.length > 0) {
      for (const q of visibleQuotas) {
        const shortGroup = q.group.includes("Gemini") ? "Gemini" : q.group.replace(/\s+models$/i, "");
        const shortWin = q.label.includes("Five Hour") ? "5h" : "周";
        template.push({
          label: `配额 ${shortGroup}(${shortWin})：剩余 ${q.remainingPercent}%`,
          enabled: false,
        });
      }
    } else if (metrics.quota.loading) {
      template.push({ label: "配额：刷新中…", enabled: false });
    }

    const cs = metrics.currentSession;
    if (cs.contextUsedTokens != null) {
      const ctxLabel = cs.contextLimitTokens
        ? `${formatTokensCompact(cs.contextUsedTokens)} / ${formatTokensCompact(cs.contextLimitTokens)} (${(cs.contextUsagePercent ?? 0).toFixed(1)}%)`
        : formatTokensCompact(cs.contextUsedTokens);
      template.push({
        label: `当前上下文：${ctxLabel}`,
        enabled: false,
      });
    }
    if (cs.tokens) {
      const total = cs.tokens.inputTokens + cs.tokens.cacheReadTokens + cs.tokens.outputTokens;
      template.push({
        label: `当前会话：${formatTokensCompact(total)} tok · 缓存 ${cs.tokens.cacheHitRate}%`,
        enabled: false,
      });
    }
    if (cs.lastTokensPerSec !== null || cs.firstResponseMs !== null) {
      const speed = cs.lastTokensPerSec !== null ? `${cs.lastTokensPerSec} tok/s` : "—";
      const lat = cs.firstResponseMs !== null ? `${(cs.firstResponseMs / 1000).toFixed(1)}s` : "—";
      template.push({
        label: `速率：${speed} · 响应 ${lat}`,
        enabled: false,
      });
    }
    const todayTotal =
      metrics.today.inputTokens + metrics.today.cacheReadTokens + metrics.today.outputTokens;
    template.push({
      label: `今日累计：${formatTokensCompact(todayTotal)} tok（${metrics.today.turns} 次）`,
      enabled: false,
    });
  }

  template.push(
    { type: "separator" },
    {
      label: "唤起 Antigravity 窗口",
      click: () => windowTracker.activateHost(primary?.client ?? "antigravity"),
    },
    {
      label: "快捷派发新任务…",
      click: () => windowManager.openDispatchWindow(windowTracker.getSnapshot().frontmostBundleId),
    },
    {
      label: "立即刷新配额",
      click: () => void metricsManager.refreshQuota(),
    },
    { type: "separator" },
    {
      label: currentConfig.desktopPet.visible ? "✓ 显示桌面宠物" : "显示桌面宠物",
      click: () => {
        applyConfigUpdate({
          ...currentConfig,
          desktopPet: { ...currentConfig.desktopPet, visible: !currentConfig.desktopPet.visible },
        });
      },
    },
    {
      label: currentConfig.promptMascot.visible ? "✓ 显示输入框吉祥物" : "显示输入框吉祥物",
      click: () => {
        applyConfigUpdate({
          ...currentConfig,
          promptMascot: {
            ...currentConfig.promptMascot,
            visible: !currentConfig.promptMascot.visible,
          },
        });
      },
    },
    {
      label: "切换桌面宠物",
      submenu: petLibrary.map((p) => ({
        label: p.displayName,
        type: "radio",
        checked: currentConfig.desktopPet.pet === p.id,
        click: () => {
          applyConfigUpdate({
            ...currentConfig,
            desktopPet: { ...currentConfig.desktopPet, pet: p.id },
          });
        },
      })),
    },
    {
      label: "切换输入框吉祥物",
      submenu: petLibrary.map((p) => ({
        label: p.displayName,
        type: "radio",
        checked: currentConfig.promptMascot.pet === p.id,
        click: () => {
          applyConfigUpdate({
            ...currentConfig,
            promptMascot: { ...currentConfig.promptMascot, pet: p.id },
          });
        },
      })),
    },
    { type: "separator" },
    {
      label: "打开应用主界面",
      click: () => windowManager.showMainWindow(),
    },
    {
      label: "退出 Antigravity Pet",
      click: () => {
        windowManager.markQuitting();
        app.quit();
      },
    },
  );

  tray.setContextMenu(Menu.buildFromTemplate(template));
}

/**
 * 按触发来源（桌面宠物 / 输入框吉祥物）解析应唤起的目标宿主客户端，严格遵循各自独立配置的 hostScope。
 * @param kind 触发来源（desktop / mascot）
 * @returns 目标宿主客户端类型
 */
function resolveHostTargetForKind(kind: "desktop" | "mascot"): HostClientType {
  const scope =
    kind === "mascot"
      ? currentConfig.promptMascot.hostScope ?? "both"
      : currentConfig.desktopPet.hostScope ?? "both";
  if (scope === "antigravity" || scope === "antigravity-ide") {
    return scope;
  }
  if (kind === "mascot") {
    const tracked = windowManager.getLastTrackedHost()?.client;
    if (tracked === "antigravity" || tracked === "antigravity-ide") {
      return tracked;
    }
  }
  return stateServer.getPrimarySession(scope)?.client ?? "antigravity";
}

/**
 * 弹出宠物右键菜单。
 * @param kind 右键点击来源（desktop / mascot）
 * @returns 无返回值
 */
function popupPetContextMenu(kind: "desktop" | "mascot"): void {
  const activePetId =
    kind === "desktop" ? currentConfig.desktopPet.pet : currentConfig.promptMascot.pet;

  const menu = Menu.buildFromTemplate([
    {
      label: "唤起 Antigravity 窗口",
      click: () => windowTracker.activateHost(resolveHostTargetForKind(kind)),
    },
    {
      label: "快捷派发新任务…",
      click: () => windowManager.openDispatchWindow(windowTracker.getSnapshot().frontmostBundleId),
    },
    {
      label: "打开控制主界面",
      click: () => windowManager.showMainWindow(kind === "desktop" ? "desktop-pet" : "prompt-mascot"),
    },
    { type: "separator" },
    {
      label: kind === "desktop" ? "切换桌面宠物角色" : "切换输入框吉祥物角色",
      submenu: petLibrary.map((p) => ({
        label: p.displayName,
        type: "radio",
        checked: activePetId === p.id,
        click: () => {
          if (kind === "desktop") {
            applyConfigUpdate({
              ...currentConfig,
              desktopPet: { ...currentConfig.desktopPet, pet: p.id },
            });
          } else {
            applyConfigUpdate({
              ...currentConfig,
              promptMascot: { ...currentConfig.promptMascot, pet: p.id },
            });
          }
        },
      })),
    },
    {
      label: kind === "desktop" ? "隐藏桌面宠物" : "隐藏输入框吉祥物",
      click: () => {
        if (kind === "desktop") {
          applyConfigUpdate({
            ...currentConfig,
            desktopPet: { ...currentConfig.desktopPet, visible: false },
          });
        } else {
          applyConfigUpdate({
            ...currentConfig,
            promptMascot: { ...currentConfig.promptMascot, visible: false },
          });
        }
      },
    },
    {
      label: "刷新配额",
      click: () => void metricsManager.refreshQuota(),
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        windowManager.markQuitting();
        app.quit();
      },
    },
  ]);

  menu.popup();
}

/**
 * 防抖刷新 macOS 菜单栏托盘（避免高频 Hook 事件反复重建 NSMenu 阻塞主线程）。
 * @returns 无返回值
 */
function scheduleTrayRebuild(): void {
  if (trayRebuildTimer) return;
  trayRebuildTimer = setTimeout(() => {
    trayRebuildTimer = null;
    rebuildTrayMenu();
  }, 350);
}

/**
 * 将 statsStore 按真实时间戳汇总的今日用量同步至 metricsManager，确保浮卡、托盘与用量统计页严格同源一致。
 * @returns 无返回值
 */
function syncTodayMetricsFromStats(): void {
  if (!statsStore || !metricsManager) return;
  const t = statsStore.getTodayTotals();
  metricsManager.setTodayTotals({
    date: t.date,
    inputTokens: t.inputTokens,
    cacheReadTokens: t.cacheReadTokens,
    outputTokens: t.outputTokens,
    turns: t.calls,
  });
}

/**
 * 按配置的实时监控刷新频率，仅异步检查活跃会话对应的 transcript 变动，不阻塞主线程。
 * @param intervalSeconds 刷新间隔（秒）
 * @returns 无返回值
 */
function restartMetricsRefreshTimer(intervalSeconds: number): void {
  if (metricsRefreshTimer) {
    clearInterval(metricsRefreshTimer);
    metricsRefreshTimer = null;
  }
  const safeSec = Math.max(1, Math.min(300, Math.round(intervalSeconds || 2)));
  metricsRefreshTimer = setInterval(() => {
    const activePaths = stateServer
      .listSessions()
      .map((s) => s.transcriptPath)
      .filter((p): p is string => Boolean(p));
    if (activePaths.length === 0) return;
    void statsStore.scanSpecificFilesAsync(activePaths).then((changed) => {
      if (changed) {
        windowManager.broadcast(
          "calls:updated",
          statsStore.getRecentCalls(currentConfig.metrics.recentCallsLimit),
        );
        syncTodayMetricsFromStats();
        syncGrowthSnapshot(true);
      }
    });
  }, safeSec * 1000);
}

/**
 * 根据当前审批配置计算 hooks.json 中 PreToolUse 的超时秒数。
 * @param cfg 应用配置
 * @returns PreToolUse 超时秒数
 */
function resolvePreToolUseTimeout(cfg: AppConfig): number {
  if (!cfg.approval?.enabled) return 5;
  return Math.max(30, Math.round((cfg.approval.timeoutSeconds || 60) + 10));
}

/**
 * 将超出 4 MiB 上限的自定义大图压缩至安全体积内（用于 Antigravity 联名主题壁纸）。
 * @param srcPath 原图绝对路径
 * @param maxBytes 允许的最大字节数
 * @returns 压缩后的扩展名与缓冲，失败返回 null
 */
function compressImageForHostTheme(
  srcPath: string,
  maxBytes: number,
): { ext: string; buffer: Buffer } | null {
  try {
    const img = nativeImage.createFromPath(srcPath);
    if (img.isEmpty()) return null;
    const orig = img.getSize();
    const maxWidths = [Math.min(orig.width || 2560, 2560), 1920, 1600, 1280];
    const qualities = [86, 74, 62];
    for (const targetW of maxWidths) {
      const resized =
        orig.width > targetW
          ? img.resize({ width: targetW, quality: "better" })
          : img;
      for (const q of qualities) {
        const buf = resized.toJPEG(q);
        if (buf.length > 0 && buf.length <= maxBytes) {
          return { ext: ".jpg", buffer: buf };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 立即执行一次联名主题插件同步并记录诊断日志。
 * @param reason 触发原因标识
 * @returns 同步状态快照
 */
function runHostThemeSyncNow(reason: string) {
  if (themeSyncDebounceTimer) {
    clearTimeout(themeSyncDebounceTimer);
    themeSyncDebounceTimer = null;
  }
  const status = syncHostThemePlugin({
    ui: currentConfig.ui,
    themeSync: currentConfig.themeSync,
    compressImageToLimit: compressImageForHostTheme,
  });
  if (status.error) {
    diagnostics.warn("theme-sync", `联名主题同步失败 (${reason})`, status.error);
  } else {
    diagnostics.info(
      "theme-sync",
      `联名主题已同步 (${reason})`,
      `wallpaper=${status.activeHomeWallpaper} accent=${currentConfig.ui.accentColor}`,
    );
  }
  return status;
}

/**
 * 防抖调度联名主题插件同步（避免拖拽滑块或取色器时频繁读写磁盘）。
 * @param reason 触发原因标识
 * @returns 无返回值
 */
function scheduleHostThemeSync(reason: string): void {
  if (themeSyncDebounceTimer) {
    clearTimeout(themeSyncDebounceTimer);
  }
  themeSyncDebounceTimer = setTimeout(() => {
    themeSyncDebounceTimer = null;
    if (!currentConfig.themeSync?.enabled) return;
    runHostThemeSyncNow(reason);
  }, 400);
}

/**
 * 统一应用配置更新、落盘并同步所有浮窗、定时器与托盘。
 * @param next 新配置
 * @returns 持久化后的完整配置
 */
function applyConfigUpdate(next: AppConfig): AppConfig {
  const prevPoll = currentConfig.metrics.pollIntervalMinutes;
  const prevMetricsSec = currentConfig.metrics.metricsRefreshSeconds;
  const prevCallsLimit = currentConfig.metrics.recentCallsLimit;
  const prevApprovalEnabled = currentConfig.approval?.enabled ?? false;
  const prevApprovalTimeout = currentConfig.approval?.timeoutSeconds ?? 60;
  const prevThemeSyncEnabled = currentConfig.themeSync?.enabled ?? false;
  const prevThemeSyncSig = JSON.stringify(currentConfig.themeSync ?? {});
  const prevThemeUiSig = `${currentConfig.ui.accentColor}|${currentConfig.ui.bgPreset}|${currentConfig.ui.customBg?.filePath ?? ""}`;
  currentConfig = saveConfig(next);
  nativeTheme.themeSource = currentConfig.ui.theme;
  windowManager.syncMainWindowTheme();
  stateServer.setIdleFadeSeconds(currentConfig.desktopPet.idleFadeSeconds);
  if (prevPoll !== currentConfig.metrics.pollIntervalMinutes) {
    metricsManager.startQuotaPolling(currentConfig.metrics.pollIntervalMinutes);
  }
  if (prevMetricsSec !== currentConfig.metrics.metricsRefreshSeconds) {
    restartMetricsRefreshTimer(currentConfig.metrics.metricsRefreshSeconds);
  }
  if (prevCallsLimit !== currentConfig.metrics.recentCallsLimit) {
    windowManager.broadcast(
      "calls:updated",
      statsStore.getRecentCalls(currentConfig.metrics.recentCallsLimit),
    );
  }
  if (
    prevApprovalEnabled !== currentConfig.approval.enabled ||
    prevApprovalTimeout !== currentConfig.approval.timeoutSeconds
  ) {
    const hooksStatus = inspectHooksStatus(appPaths.hookScriptPath, GLOBAL_HOOKS_PATH);
    if (hooksStatus.installed) {
      try {
        installHooks(
          appPaths.hookScriptPath,
          GLOBAL_HOOKS_PATH,
          resolvePreToolUseTimeout(currentConfig),
        );
      } catch {
        // 同步更新失败时不阻断配置保存
      }
    }
  }
  windowManager.syncDesktopPetWindow();
  windowManager.syncPromptMascotWindow(windowTracker.getSnapshot());
  syncWellnessTimer();
  appUpdater?.syncIgnoredVersion(currentConfig.update.ignoredVersion);
  const nextThemeSyncSig = JSON.stringify(currentConfig.themeSync ?? {});
  const nextThemeUiSig = `${currentConfig.ui.accentColor}|${currentConfig.ui.bgPreset}|${currentConfig.ui.customBg?.filePath ?? ""}`;
  if (prevThemeSyncEnabled && !currentConfig.themeSync?.enabled) {
    if (themeSyncDebounceTimer) {
      clearTimeout(themeSyncDebounceTimer);
      themeSyncDebounceTimer = null;
    }
    removeHostThemePlugin();
    diagnostics.info("theme-sync", "已关闭同步总开关，自动移除 Antigravity 联名主题插件");
  } else if (
    currentConfig.themeSync?.enabled &&
    (prevThemeSyncSig !== nextThemeSyncSig || prevThemeUiSig !== nextThemeUiSig)
  ) {
    scheduleHostThemeSync("config-update");
  }
  windowManager.broadcast("config:updated", currentConfig);
  windowManager.broadcast("pet:state", buildPetStatePayload());
  scheduleTrayRebuild();
  return currentConfig;
}

/**
 * 采集完整环境自检状态。
 * @returns EnvironmentStatus
 */
function getEnvironmentStatus(): EnvironmentStatus {
  const hooks = inspectHooksStatus(appPaths.hookScriptPath, GLOBAL_HOOKS_PATH);
  const agyPath = resolveAgyCliPath();
  windowTracker.ping();
  const trackerSnap = windowTracker.getSnapshot();
  const appTrusted =
    process.platform === "darwin"
      ? systemPreferences.isTrustedAccessibilityClient(false)
      : true;
  return {
    hooksPath: GLOBAL_HOOKS_PATH,
    hooksInstalled: hooks.installed,
    hooksValid: hooks.valid,
    hookScriptPath: appPaths.hookScriptPath,
    agyCliPath: agyPath,
    agyCliExists: Boolean(agyPath),
    accessibilityGranted: appTrusted || trackerSnap.accessibilityGranted,
    trackerRunning: windowTracker.isRunning(),
    userPetsDir: USER_PETS_DIR,
    codexPetsDir: CODEX_PETS_DIR,
  };
}

/**
 * 注册全部 ipcMain 处理器。
 * @returns 无返回值
 */
function registerIpcHandlers(): void {
  ipcMain.handle("config:get", () => currentConfig);
  ipcMain.handle("config:save", (_e, next: AppConfig) => {
    const t0 = Date.now();
    const saved = applyConfigUpdate(next);
    const cost = Date.now() - t0;
    if (cost >= 200) {
      diagnostics.warn("ipc", `config:save 耗时较长 ${cost}ms`);
    }
    return saved;
  });
  ipcMain.handle("config:reset-desktop-pos", () =>
    applyConfigUpdate({
      ...currentConfig,
      desktopPet: { ...currentConfig.desktopPet, position: null },
    }),
  );
  ipcMain.handle("config:reset-mascot-anchor", (_e, client: "antigravity" | "antigravity-ide") => {
    const def = createDefaultConfig().promptMascot.anchors[client];
    return applyConfigUpdate({
      ...currentConfig,
      promptMascot: {
        ...currentConfig.promptMascot,
        anchors: {
          ...currentConfig.promptMascot.anchors,
          [client]: def,
        },
      },
    });
  });

  ipcMain.handle("pets:list", () => petLibrary);
  ipcMain.handle("pets:rescan", () => {
    petLibrary = loadPetLibrary(appPaths.builtinPetsDir);
    rebuildTrayMenu();
    return petLibrary;
  });
  ipcMain.handle("pets:open-dir", (_e, which: "user" | "codex") => {
    const dir = which === "user" ? USER_PETS_DIR : CODEX_PETS_DIR;
    fs.mkdirSync(dir, { recursive: true });
    void shell.openPath(dir);
  });

  ipcMain.handle("state:get", () => buildPetStatePayload());
  ipcMain.handle("sessions:list", () => enrichSessions(stateServer.listSessions()));
  ipcMain.handle("sessions:clear-sleeping", () => {
    stateServer.clearSleepingSessions();
    return enrichSessions(stateServer.listSessions());
  });
  ipcMain.handle("metrics:get", () => metricsManager.getSnapshot());
  ipcMain.handle("metrics:refresh-quota", () => metricsManager.refreshQuota());
  ipcMain.handle("growth:get", () => statsStore.getGrowthSnapshot());
  ipcMain.handle("growth:preview-effect", (_e, kind: "levelup" | "title_change") => {
    const g = statsStore.getGrowthSnapshot();
    const isLevelUp = kind === "levelup";
    windowManager.broadcast("pet:persona-bubble", {
      kind,
      text: isLevelUp
        ? `刚啃完这波任务，升到 Lv.${g.level} 啦 ♪`
        : `本周解锁新称号「${g.title}」♪`,
      shortText: isLevelUp ? `升到 Lv.${g.level} ♪` : `称号·${g.title}`,
      animation: isLevelUp ? "levelup" : "title",
      isPreview: true,
      ts: Date.now(),
    });
  });
  ipcMain.handle("wellness:preview", () => {
    const msg = wellnessScheduler.buildPreview(currentConfig.wellness);
    windowManager.broadcast("pet:persona-bubble", {
      kind: "wellness",
      text: msg.text,
      shortText: msg.shortText,
      animation: "wellness",
      wellnessScene: msg.scene,
      interactive: true,
      durationMs: 7500,
      isPreview: true,
      ts: Date.now(),
    });
    return msg;
  });
  ipcMain.handle("wellness:ack", () => {
    wellnessScheduler.acknowledge();
  });
  ipcMain.handle("reminders:list", () => reminderStore.list());
  ipcMain.handle(
    "reminders:add",
    (
      _e,
      input: { title: string; note?: string; triggerAt: number; repeat?: ReminderRepeat },
    ) => {
      reminderStore.add(input);
      const list = reminderStore.list();
      windowManager.broadcast("reminders:updated", list);
      syncReminderTimer();
      return list;
    },
  );
  ipcMain.handle(
    "reminders:update",
    (
      _e,
      payload: {
        id: string;
        patch: Partial<
          Pick<ScheduledReminder, "title" | "note" | "triggerAt" | "repeat" | "enabled" | "completed">
        >;
      },
    ) => {
      reminderStore.update(payload.id, payload.patch);
      const list = reminderStore.list();
      windowManager.broadcast("reminders:updated", list);
      syncReminderTimer();
      return list;
    },
  );
  ipcMain.handle("reminders:delete", (_e, id: string) => {
    reminderStore.remove(id);
    activeReminderAlerts = activeReminderAlerts.filter((a) => a.reminderId !== id);
    syncReminderAlertsUi();
    const list = reminderStore.list();
    windowManager.broadcast("reminders:updated", list);
    syncReminderTimer();
    return list;
  });
  ipcMain.handle("reminders:clear-completed", () => {
    reminderStore.clearCompleted();
    const list = reminderStore.list();
    windowManager.broadcast("reminders:updated", list);
    syncReminderTimer();
    return list;
  });
  ipcMain.handle("reminders:alerts-get", () => activeReminderAlerts);
  ipcMain.handle("reminders:alert-dismiss", (_e, alertId: string) => {
    lastPetInteractionAt = Date.now();
    activeReminderAlerts = activeReminderAlerts.filter((a) => a.id !== alertId);
    syncReminderAlertsUi();
  });
  ipcMain.handle(
    "reminders:alert-snooze",
    (_e, payload: { alertId: string; minutes?: number }) => {
      lastPetInteractionAt = Date.now();
      const target = activeReminderAlerts.find((a) => a.id === payload.alertId);
      activeReminderAlerts = activeReminderAlerts.filter((a) => a.id !== payload.alertId);
      syncReminderAlertsUi();
      if (target && !target.isPreview) {
        reminderStore.snooze(target.reminderId, payload.minutes ?? 5);
        windowManager.broadcast("reminders:updated", reminderStore.list());
        syncReminderTimer();
      }
    },
  );
  ipcMain.handle("reminders:alert-preview", () => {
    const now = Date.now();
    const previewAlert: ActiveReminderAlert = {
      id: `preview_rem_${now}`,
      reminderId: "preview",
      title: "下午 15:30 评审需求方案",
      note: "提前准备好演示页面，顺便带杯水去会议室",
      scheduledAt: now,
      repeat: "weekdays",
      isPreview: true,
      ts: now,
    };
    activeReminderAlerts = [
      previewAlert,
      ...activeReminderAlerts.filter((a) => !a.isPreview),
    ];
    syncReminderAlertsUi();
    playGentleReminderChime();
    windowManager.broadcast("pet:persona-bubble", {
      kind: "wellness",
      text: "叮咚！到点啦：评审需求方案",
      shortText: "叮咚！到点啦",
      animation: "wellness",
      wellnessScene: "alarm",
      interactive: false,
      isPreview: true,
      durationMs: 3200,
      ts: now,
    });
  });
  ipcMain.handle("reminders:resize", (_e, height: number) => {
    windowManager.resizeReminderWindow(height);
  });
  ipcMain.handle("calls:recent", (_e, limit?: number) =>
    statsStore.getRecentCalls(limit ?? currentConfig.metrics.recentCallsLimit),
  );
  ipcMain.handle("calls:refresh", async () => {
    await statsStore.scanTranscriptsAsync(false);
    const list = statsStore.getRecentCalls(currentConfig.metrics.recentCallsLimit);
    syncTodayMetricsFromStats();
    windowManager.broadcast("calls:updated", list);
    return list;
  });
  ipcMain.handle(
    "stats:get",
    async (_e, payload: { window: StatsWindowKey; forceRescan?: boolean }) => {
      const snap = await statsStore.buildStatsSnapshotAsync(
        payload.window,
        Boolean(payload.forceRescan),
      );
      syncTodayMetricsFromStats();
      return snap;
    },
  );
  ipcMain.handle("attention:get", () => pendingAttention);
  ipcMain.handle("attention:dismiss", () => {
    // 若关闭的是真实挂起中的工具审批，交还给宿主 ask 弹窗，防止 Hook 进程一直挂起
    if (pendingAttention && pendingAttention.mode === "approval" && !pendingAttention.isPreview) {
      stateServer.resolveApproval(pendingAttention.id, "ask", "用户在桌宠端关闭提醒，转交宿主确认");
    }
    pendingAttention = null;
    windowManager.syncAttentionWindow(null);
    windowManager.broadcast("attention:updated", null);
  });
  ipcMain.handle(
    "attention:decide",
    (_e, payload: { id: string; decision: AttentionDecision; reason?: string }) => {
      const current = pendingAttention;
      if (current && current.id === payload.id && current.isPreview) {
        pendingAttention = null;
        windowManager.syncAttentionWindow(null);
        windowManager.broadcast("attention:updated", null);
        return true;
      }
      const resolved = stateServer.resolveApproval(payload.id, payload.decision, payload.reason);
      if (payload.decision === "ask" && current) {
        windowTracker.activateHost(current.client);
      }
      pendingAttention = null;
      windowManager.syncAttentionWindow(null);
      windowManager.broadcast("attention:updated", null);
      return resolved;
    },
  );
  ipcMain.handle("attention:resize", (_e, height: number) => {
    windowManager.resizeAttentionWindow(height);
  });
  ipcMain.handle("attention:preview", (_e, mode: "question" | "approval") => {
    const now = Date.now();
    pendingAttention =
      mode === "approval"
        ? {
            id: `preview-approval-${now}`,
            mode: "approval",
            conversationId: "preview",
            client: "antigravity",
            project: "demo-project",
            toolName: "run_command",
            summary: "请求执行 run_command，请选择是否放行：",
            commandPreview: "npm test && npm run build:all",
            cwd: "~/workspace/demo-project",
            expiresAt: now + Math.max(15, currentConfig.approval.timeoutSeconds) * 1000,
            isPreview: true,
            ts: now,
          }
        : {
            id: `preview-question-${now}`,
            mode: "question",
            conversationId: "preview",
            client: "antigravity",
            project: "demo-project",
            toolName: "ask_question",
            summary: "接下来你想先处理哪一项优化？",
            questions: ["接下来你想先处理哪一项优化？"],
            questionItems: [
              {
                question: "这是一个单选交互示例，你想体验哪种展示效果？",
                options: [
                  "(Recommended) 选项 A：单题分页预览（推荐）",
                  "选项 B：普通备选项",
                  "选项 C：另一个测试项",
                ],
                multiSelect: false,
              },
              {
                question: "这是一个多选交互示例，你平时最常用到哪些场景？",
                options: [
                  "(Recommended) 代码审查与重构",
                  "页面开发与样式调试",
                  "问题排查与性能优化",
                ],
                multiSelect: true,
              },
            ],
            isPreview: true,
            ts: now,
          };
    windowManager.syncAttentionWindow(pendingAttention);
    windowManager.broadcast("attention:updated", pendingAttention);
  });

  ipcMain.handle("env:status", () => getEnvironmentStatus());
  ipcMain.handle("account:get", () =>
    readActiveAccountProfile(
      metricsManager?.getSnapshot().quota,
      currentConfig.accountOverrides,
    ),
  );
  ipcMain.handle("ui:set-window-opacity", (_e, opacity: number) => {
    windowManager.setMainWindowOpacity(opacity);
  });
  ipcMain.handle("ui:pick-bg-image", async (event): Promise<{ ok: boolean; data?: CustomBackgroundMeta; error?: string }> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const opts: Electron.OpenDialogOptions = {
      title: "导入背景图片（PNG / JPEG / WebP，最大 16 MB）",
      properties: ["openFile"],
      filters: [{ name: "图片文件", extensions: ["png", "jpg", "jpeg", "webp"] }],
    };
    const res = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) {
      return { ok: false };
    }
    const srcPath = res.filePaths[0];
    try {
      const stat = fs.statSync(srcPath);
      if (stat.size > 16 * 1024 * 1024) {
        return { ok: false, error: "图片体积超过 16 MB 上限，请选择更小的图片" };
      }
      const bgDir = path.join(APP_DATA_DIR, "backgrounds");
      fs.mkdirSync(bgDir, { recursive: true });
      // 清理旧的自定义背景缓存避免磁盘堆积
      for (const old of fs.readdirSync(bgDir)) {
        try {
          fs.unlinkSync(path.join(bgDir, old));
        } catch {
          // 忽略删除异常
        }
      }
      const ext = path.extname(srcPath).toLowerCase() || ".png";
      const baseName = path.basename(srcPath, path.extname(srcPath));
      const destPath = path.join(bgDir, `custom-bg-${Date.now()}${ext}`);
      fs.copyFileSync(srcPath, destPath);
      const size = nativeImage.createFromPath(destPath).getSize();
      return {
        ok: true,
        data: {
          filePath: destPath,
          fileUrl: pathToFileURL(destPath).toString(),
          name: baseName,
          width: size.width,
          height: size.height,
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "导入背景图片失败",
      };
    }
  });
  ipcMain.handle("ui:remove-bg-image", () => {
    const prev = currentConfig.ui.customBg?.filePath;
    if (prev && fs.existsSync(prev)) {
      try {
        fs.unlinkSync(prev);
      } catch {
        // 忽略清理异常
      }
    }
    return applyConfigUpdate({
      ...currentConfig,
      ui: {
        ...currentConfig.ui,
        bgPreset: currentConfig.ui.bgPreset === "custom" ? "default" : currentConfig.ui.bgPreset,
        customBg: null,
      },
    });
  });
  ipcMain.handle("env:install-hooks", () => {
    try {
      const res = installHooks(
        appPaths.hookScriptPath,
        GLOBAL_HOOKS_PATH,
        resolvePreToolUseTimeout(currentConfig),
      );
      return { ok: true, message: `已写入 ${res.path}` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "写入 hooks.json 失败",
      };
    }
  });
  ipcMain.handle("env:uninstall-hooks", () => {
    try {
      uninstallHooks(GLOBAL_HOOKS_PATH);
      return { ok: true, message: "已从 hooks.json 移除 antigravity-pet 钩子" };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "卸载 hooks.json 失败",
      };
    }
  });
  ipcMain.handle("env:request-accessibility", () => {
    if (process.platform === "darwin") {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
    windowTracker.requestAccessibilityPrompt();
  });
  ipcMain.handle("env:open-accessibility", () => {
    void shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    );
  });

  ipcMain.handle(
    "host:activate",
    (event, client?: HostClientType, opts?: { petIfFrontmost?: boolean }): "activated" | "pet" => {
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      const fromMascotHover =
        windowManager.isHoverCardWindow(senderWin) &&
        windowManager.getActiveHoverKind() === "mascot";
      windowManager.hideHoverCard();
      const kind: "desktop" | "mascot" = fromMascotHover ? "mascot" : "desktop";
      const scope =
        kind === "mascot"
          ? currentConfig.promptMascot.hostScope ?? "both"
          : currentConfig.desktopPet.hostScope ?? "both";
      if (
        opts?.petIfFrontmost &&
        windowTracker.isHostFrontmost(scope, windowManager.isMainWindowFocused())
      ) {
        return "pet";
      }
      const target = client ?? resolveHostTargetForKind(kind);
      windowTracker.activateHost(target);
      return "activated";
    },
  );
  ipcMain.handle("window:show-main", (_e, tab?: string) => {
    windowManager.hideHoverCard();
    windowManager.showMainWindow(tab);
  });
  ipcMain.handle("window:open-dispatch", () => {
    lastPetInteractionAt = Date.now();
    windowManager.openDispatchWindow(windowTracker.getSnapshot().frontmostBundleId);
  });
  ipcMain.handle("window:close-self", (event) => {
    lastPetInteractionAt = Date.now();
    const win = BrowserWindow.fromWebContents(event.sender);
    const isDispatch = windowManager.isDispatchWindow(win);
    if (win && !win.isDestroyed()) win.hide();
    if (isDispatch) {
      // macOS 下 dispatchWin 为非激活态 panel，关闭时原应用仍在焦点，无需强制切应用（防止滞后快照误切回宿主）
      windowManager.consumeDispatchReturnBundleId();
    }
  });
  ipcMain.handle("task:dispatch", (_e, req: DispatchTaskRequest) => dispatchTaskViaAgy(req));
  ipcMain.handle("task:copy-and-open-app", (event, prompt: string) => {
    lastPetInteractionAt = Date.now();
    const text = (prompt || "").trim();
    if (!text) return false;
    clipboard.writeText(text);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.hide();
    // 消费返回目标避免误切回旧应用，直接激活 Antigravity.app
    windowManager.consumeDispatchReturnBundleId();
    windowTracker.activateHost("antigravity");
    // 系统通知 + 桌宠气泡双重提醒用户按 ⌘+V 粘贴发送
    if (Notification.isSupported()) {
      new Notification({
        title: "已复制任务至剪贴板",
        body: "已切换到 Antigravity.app，按 ⌘+V 粘贴并发送即可创建可见对话",
        silent: true,
      }).show();
    }
    windowManager.broadcast("pet:state", {
      ...buildPetStatePayload(),
      state: "happy",
      detailText: "已复制，按 ⌘+V 粘贴发送",
      updatedAt: Date.now(),
    });
    return true;
  });
  ipcMain.handle("task:projects", () => listLocalProjects());
  ipcMain.handle("task:models", (_e, forceRefresh?: boolean) =>
    getAvailableModels(Boolean(forceRefresh)),
  );
  ipcMain.handle("task:pick-dir", async (event) => {
    windowManager.setDispatchDialogOpen(true);
    try {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const opts: Electron.OpenDialogOptions = {
        properties: ["openDirectory"],
        title: "选择任务工作目录",
      };
      const res = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts);
      return res.canceled ? null : res.filePaths[0] ?? null;
    } finally {
      windowManager.setDispatchDialogOpen(false);
    }
  });

  ipcMain.handle(
    "pet:move",
    (_e, payload: { kind: "desktop" | "mascot"; x: number; y: number; commit: boolean }) => {
      if (payload.kind === "mascot") {
        windowManager.setMascotDragging(!payload.commit);
      }
      windowManager.movePetWindow(payload.kind, payload.x, payload.y);
      if (payload.commit) {
        if (payload.kind === "desktop") {
          currentConfig = saveConfig({
            ...currentConfig,
            desktopPet: {
              ...currentConfig.desktopPet,
              position: { x: Math.round(payload.x), y: Math.round(payload.y) },
            },
          });
          windowManager.broadcast("config:updated", currentConfig);
        } else {
          const host = windowManager.getLastTrackedHost();
          const bounds = windowManager.getPetWindowBounds("mascot");
          if (host && bounds) {
            const hostKey = host.client === "antigravity-ide" ? "antigravity-ide" : "antigravity";
            const preset = currentConfig.promptMascot.anchors[hostKey].preset;
            const nextAnchor = computeAnchorOffsetFromScreen(
              host,
              preset,
              bounds.x,
              bounds.y,
              bounds.width,
              bounds.height,
            );
            currentConfig = saveConfig({
              ...currentConfig,
              promptMascot: {
                ...currentConfig.promptMascot,
                anchors: {
                  ...currentConfig.promptMascot.anchors,
                  [hostKey]: nextAnchor,
                },
              },
            });
            windowManager.broadcast("config:updated", currentConfig);
          }
        }
      }
    },
  );

  ipcMain.handle("pet:get-pos", (_e, kind: "desktop" | "mascot") => {
    lastPetInteractionAt = Date.now();
    const b = windowManager.getPetWindowBounds(kind);
    return b ? { x: b.x, y: b.y } : null;
  });

  ipcMain.handle("pet:context-menu", (_e, kind: "desktop" | "mascot") => {
    lastPetInteractionAt = Date.now();
    popupPetContextMenu(kind);
  });

  ipcMain.handle("pet:cycle-skin", (_e, kind: "desktop" | "mascot") => {
    lastPetInteractionAt = Date.now();
    if (petLibrary.length === 0) return currentConfig;
    const currentId =
      kind === "desktop" ? currentConfig.desktopPet.pet : currentConfig.promptMascot.pet;
    const idx = petLibrary.findIndex((p) => p.id === currentId);
    const nextId = petLibrary[(idx + 1) % petLibrary.length].id;
    if (kind === "desktop") {
      return applyConfigUpdate({
        ...currentConfig,
        desktopPet: { ...currentConfig.desktopPet, pet: nextId },
      });
    }
    return applyConfigUpdate({
      ...currentConfig,
      promptMascot: { ...currentConfig.promptMascot, pet: nextId },
    });
  });

  ipcMain.handle("hover-card:click-toggle", (_e, kind: "desktop" | "mascot") => {
    lastPetInteractionAt = Date.now();
    windowManager.toggleInfoCardByClick(kind);
  });
  ipcMain.handle(
    "hover-card:toggle",
    (_e, payload: { kind: "desktop" | "mascot"; visible: boolean }) => {
      windowManager.toggleHoverCard(payload.kind, payload.visible);
    },
  );
  ipcMain.handle("hover-card:hold", (_e, holding: boolean) => {
    windowManager.setHoverCardHeld(holding);
  });
  ipcMain.handle("hover-card:resize", (_e, height: number) => {
    windowManager.resizeHoverCard(height);
  });
  ipcMain.handle(
    "pet:ignore-mouse",
    (_e, payload: { kind: "desktop" | "mascot"; ignore: boolean }) => {
      windowManager.setPetIgnoreMouseEvents(payload.kind, payload.ignore);
    },
  );

  // ── 应用版本更新检查与 DMG 应用内下载 ───────────────────────
  ipcMain.handle("update:get-status", () => appUpdater.getSnapshot());
  ipcMain.handle("update:check", () => appUpdater.checkForUpdates({ manual: true }));
  ipcMain.handle("update:download", () => appUpdater.downloadDmg());
  ipcMain.handle("update:cancel-download", () => appUpdater.cancelDownload());
  ipcMain.handle("update:open-dmg", () => appUpdater.openDownloadedDmg());
  ipcMain.handle("update:open-release", () => appUpdater.openReleasePage());
  ipcMain.handle("update:ignore-version", (_e, version: string) => {
    const clean = typeof version === "string" ? version.trim() : "";
    applyConfigUpdate({
      ...currentConfig,
      update: {
        ...currentConfig.update,
        ignoredVersion: clean,
      },
    });
    return appUpdater.getSnapshot();
  });

  // ── 实时运行监测、诊断日志与浮窗自愈 ─────────────────────────
  ipcMain.handle("diag:get-summary", () => diagnostics.getSummary());
  ipcMain.handle("diag:open-log", async () => {
    diagnostics.flushSync();
    const filePath = diagnostics.getLogFilePath();
    if (!fs.existsSync(filePath)) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "", "utf8");
    }
    const err = await shell.openPath(filePath);
    return { ok: !err, error: err || undefined };
  });
  ipcMain.handle("diag:reveal-log", () => {
    diagnostics.flushSync();
    const filePath = diagnostics.getLogFilePath();
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      void shell.openPath(path.dirname(filePath));
    }
  });
  ipcMain.handle("diag:clear-log", () => diagnostics.clear());
  ipcMain.handle("diag:recover-windows", () => {
    windowManager.recoverFloatingWindows("manual-btn");
    return diagnostics.getSummary();
  });
  ipcMain.on(
    "diag:report",
    (
      _e,
      payload: { level?: DiagnosticLevel; scope?: string; message?: string; detail?: string },
    ) => {
      if (!payload || typeof payload.message !== "string") return;
      const lvl: DiagnosticLevel =
        payload.level === "ERROR" || payload.level === "WARN" ? payload.level : "INFO";
      diagnostics.log(lvl, payload.scope || "renderer", payload.message, payload.detail);
    },
  );

  // ── Antigravity 宿主联名主题插件同步 ────────────────────────
  ipcMain.handle("theme-sync:status", () => inspectHostThemePlugin());
  ipcMain.handle("theme-sync:sync-now", () => runHostThemeSyncNow("manual-btn"));
  ipcMain.handle("theme-sync:remove", () => {
    if (themeSyncDebounceTimer) {
      clearTimeout(themeSyncDebounceTimer);
      themeSyncDebounceTimer = null;
    }
    const status = removeHostThemePlugin();
    if (currentConfig.themeSync?.enabled) {
      applyConfigUpdate({
        ...currentConfig,
        themeSync: { ...currentConfig.themeSync, enabled: false },
      });
    }
    diagnostics.info("theme-sync", "已移除 Antigravity 联名主题插件");
    return status;
  });
  ipcMain.handle("theme-sync:open-dir", () => {
    const target = fs.existsSync(DEFAULT_HOST_THEME_PLUGIN_DIR)
      ? DEFAULT_HOST_THEME_PLUGIN_DIR
      : path.dirname(DEFAULT_HOST_THEME_PLUGIN_DIR);
    fs.mkdirSync(target, { recursive: true });
    void shell.openPath(target);
  });
}

/**
 * 创建系统托盘图标。
 * @returns 无返回值
 */
function setupTray(): void {
  const trayPath = appPaths.iconPath.replace(/icon\.png$/, "tray-icon.png");
  const rawBuf = fs.existsSync(trayPath)
    ? fs.readFileSync(trayPath)
    : fs.existsSync(appPaths.iconPath)
      ? fs.readFileSync(appPaths.iconPath)
      : null;
  let icon = rawBuf
    ? nativeImage.createFromBuffer(rawBuf, { scaleFactor: 2.0 })
    : nativeImage.createFromPath(appPaths.iconPath);
  if (!icon.isEmpty()) {
    const size = icon.getSize();
    if (size.width > 20 || size.height > 20) {
      icon = icon.resize({ width: 18, height: 18, quality: "best" });
    }
  }
  tray = new Tray(icon);
  tray.setToolTip("Antigravity Pet");
  tray.on("click", () => {
    windowManager.showMainWindow();
  });
  rebuildTrayMenu();
}

app.on("second-instance", () => {
  if (windowManager) {
    windowManager.showMainWindow();
  }
});

app.on("activate", () => {
  // 点击/双击桌宠、浮卡或快捷派发窗触发的 macOS 应用激活不弹出主界面（含同步坐标校验，彻底消除竞态）
  if (Date.now() - lastPetInteractionAt < 1200 || windowManager?.isCursorOverFloatingWindow()) {
    return;
  }
  if (windowManager) {
    windowManager.showMainWindow();
  }
});

app.on("before-quit", () => {
  windowManager?.markQuitting();
  if (metricsRefreshTimer) {
    clearInterval(metricsRefreshTimer);
    metricsRefreshTimer = null;
  }
  if (trayRebuildTimer) {
    clearTimeout(trayRebuildTimer);
    trayRebuildTimer = null;
  }
  if (levelUpDelayTimer) {
    clearTimeout(levelUpDelayTimer);
    levelUpDelayTimer = null;
  }
  if (wellnessCheckTimer) {
    clearInterval(wellnessCheckTimer);
    wellnessCheckTimer = null;
  }
  if (reminderCheckTimer) {
    clearTimeout(reminderCheckTimer);
    reminderCheckTimer = null;
  }
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer);
    updateStartupTimer = null;
  }
  if (updatePeriodicTimer) {
    clearInterval(updatePeriodicTimer);
    updatePeriodicTimer = null;
  }
  if (healthHeartbeatTimer) {
    clearInterval(healthHeartbeatTimer);
    healthHeartbeatTimer = null;
  }
  if (wakeRecoverTimer) {
    clearTimeout(wakeRecoverTimer);
    wakeRecoverTimer = null;
  }
  if (themeSyncDebounceTimer) {
    clearTimeout(themeSyncDebounceTimer);
    themeSyncDebounceTimer = null;
  }
  diagnostics.stopEventLoopMonitor();
  diagnostics.info("main", "应用即将退出 (before-quit)");
  diagnostics.flushSync();
  appUpdater?.cancelDownload();
  statsStore?.flushCacheSync();
  stateServer?.stop();
  metricsManager?.stopQuotaPolling();
  windowTracker?.stop();
});

app.whenReady().then(() => {
  appPaths = resolveAppPaths();
  currentConfig = loadConfig();
  nativeTheme.themeSource = currentConfig.ui.theme;
  nativeTheme.on("updated", () => {
    windowManager?.syncMainWindowTheme();
  });
  petLibrary = loadPetLibrary(appPaths.builtinPetsDir);

  // 若配置中的宠物已被移除或不存在，自动回退到首个可用宠物（优先 hajimi）并回写配置
  let migratedPetConfig = false;
  if (!petLibrary.some((p) => p.id === currentConfig.desktopPet.pet) && petLibrary[0]) {
    currentConfig.desktopPet.pet = petLibrary[0].id;
    migratedPetConfig = true;
  }
  if (!petLibrary.some((p) => p.id === currentConfig.promptMascot.pet) && petLibrary[0]) {
    currentConfig.promptMascot.pet = petLibrary[0].id;
    migratedPetConfig = true;
  }
  if (migratedPetConfig) {
    saveConfig(currentConfig);
  }

  // 若已安装全局钩子但应用位置发生迁移（例如从构建目录安装到 /Applications），自动修正 hook-bridge 路径
  const bootHooksStatus = inspectHooksStatus(appPaths.hookScriptPath, GLOBAL_HOOKS_PATH);
  if (bootHooksStatus.installed && !bootHooksStatus.valid) {
    try {
      installHooks(
        appPaths.hookScriptPath,
        GLOBAL_HOOKS_PATH,
        resolvePreToolUseTimeout(currentConfig),
      );
    } catch {
      // 忽略自动修复异常，用户仍可在接入说明页手动点安装
    }
  }

  windowManager = new WindowManager({
    preloadPath: appPaths.preloadPath,
    distDir: appPaths.distDir,
    iconPath: appPaths.iconPath,
    getConfig: () => currentConfig,
    getLibrary: () => petLibrary,
    onDiagnostic: (level, scope, message, detail) => diagnostics.log(level, scope, message, detail),
  });
  diagnostics.info(
    "main",
    `应用启动 v${app.getVersion()}`,
    `platform=${process.platform} arch=${process.arch} electron=${process.versions.electron}`,
  );
  diagnostics.startEventLoopMonitor();

  metricsManager = new MetricsManager((snapshot: MetricsSnapshot) => {
    windowManager.broadcast("metrics:updated", snapshot);
    windowManager.broadcast("pet:state", buildPetStatePayload());
    scheduleTrayRebuild();
    maybeEmitLowQuotaPersonaBubble();
  });

  statsStore = new StatsStore();
  reminderStore = new ReminderStore();
  appUpdater = new AppUpdater({
    currentVersion: app.getVersion(),
    cachePath: path.join(APP_DATA_DIR, "update-cache.json"),
    downloadsDir: app.getPath("downloads"),
    getConfig: () => currentConfig.update,
    onStatusChange: (snap) => {
      windowManager?.broadcast("update:status", snap);
    },
    openPath: (filePath) => shell.openPath(filePath),
    openExternal: (url) => shell.openExternal(url),
  });
  const persistedGrowth = loadPersistedGrowthState();
  if (persistedGrowth) {
    lastAnnouncedLevel = persistedGrowth.lastAnnouncedLevel;
    lastAnnouncedTitleKey = persistedGrowth.lastTitleKey;
  }

  stateServer = new SessionStateServer(currentConfig.desktopPet.idleFadeSeconds, {
    onStateChanged: () => {
      const payload = buildPetStatePayload();
      windowManager.broadcast("pet:state", payload);
      windowManager.broadcast("sessions:updated", enrichSessions(stateServer.listSessions()));
      scheduleTrayRebuild();
      if (BUSY_PET_STATES.has(payload.state) || payload.state === "ready") {
        wellnessScheduler.recordActivity();
      }
      if (payload.state === "ready" || payload.state === "idle") {
        maybeEmitTaskEndPersonaBubbles();
      }
    },
    onSessionMetaUpdate: (params) => {
      metricsManager.syncActiveSessionMeta(params);
    },
    onTranscriptUpdate: (params) => {
      const res = metricsManager.recordSessionTranscript(params);
      if (res.lastCall) {
        const c = res.lastCall;
        const callId = `${params.conversationId}:${c.stepIndex ?? c.timestamp}`;
        const sessionObj = stateServer.listSessions().find((s) => s.conversationId === params.conversationId);
        statsStore.recordHookCall({
          id: callId,
          conversationId: params.conversationId,
          rootConversationId: params.conversationId,
          stepIndex: c.stepIndex ?? 0,
          agentRole: "main",
          agentLabel: "主",
          project: sessionObj?.project || "Antigravity",
          timestamp: c.timestamp,
          model: c.model,
          inputTokens: c.inputTokens,
          cacheReadTokens: c.cacheReadTokens,
          outputTokens: c.outputTokens,
          cacheHitRate: calcCacheHitRate(c.inputTokens, c.cacheReadTokens),
          firstResponseMs: params.firstResponseMs ?? null,
          durationMs: params.turnDurationMs ?? null,
          tokensPerSec: res.tokensPerSec ?? null,
          costUsd: null,
          source: "hook",
        });
        windowManager.broadcast(
          "calls:updated",
          statsStore.getRecentCalls(currentConfig.metrics.recentCallsLimit),
        );
        syncTodayMetricsFromStats();
        syncGrowthSnapshot(true);
      }
      return {
        tokens: res.tokens ?? undefined,
        tokensPerSec: res.tokensPerSec,
      };
    },
    onAttentionRequired: (payload) => {
      if (payload.mode === "question" && !currentConfig.approval.questionPopupEnabled) {
        return;
      }
      pendingAttention = payload;
      windowManager.syncAttentionWindow(payload);
      windowManager.broadcast("attention:updated", payload);
    },
    onAttentionCleared: (conversationId) => {
      if (pendingAttention && pendingAttention.conversationId === conversationId) {
        pendingAttention = null;
        windowManager.syncAttentionWindow(null);
        windowManager.broadcast("attention:updated", null);
      }
    },
  });

  windowTracker = new NativeWindowTracker(appPaths.trackerBinPath, (snap) => {
    windowManager.syncPromptMascotWindow(snap);
    const nextFront = windowTracker.isAnyHostFrontmost();
    if (nextFront !== lastHostFrontmost) {
      lastHostFrontmost = nextFront;
      windowManager.broadcast("pet:state", buildPetStatePayload());
    }
  });

  registerIpcHandlers();
  stateServer.start();
  windowTracker.start();
  syncTodayMetricsFromStats();
  metricsManager.startQuotaPolling(currentConfig.metrics.pollIntervalMinutes);
  restartMetricsRefreshTimer(currentConfig.metrics.metricsRefreshSeconds);
  syncWellnessTimer();
  syncReminderTimer();
  if (currentConfig.themeSync?.enabled) {
    runHostThemeSyncNow("startup");
  } else if (inspectHostThemePlugin().installed) {
    removeHostThemePlugin();
    diagnostics.info("theme-sync", "启动检测到同步总开关为关闭态，已自动清理残留联名主题插件");
  }
  // 启动后延迟 2 秒检查一次是否有刚到点或 30 分钟内错过的定时事件
  setTimeout(() => pollScheduledReminders(), 2000);
  // 启动后延迟 6 秒静默检查一次 GitHub 新版本（遵守 autoCheck 开关与 12 小时冷却），并每 12 小时复查一次
  updateStartupTimer = setTimeout(() => {
    updateStartupTimer = null;
    if (currentConfig.update?.autoCheck) {
      void appUpdater.checkForUpdates({ manual: false });
    }
  }, 6000);
  updatePeriodicTimer = setInterval(() => {
    if (currentConfig.update?.autoCheck) {
      void appUpdater.checkForUpdates({ manual: false });
    }
  }, AUTO_CHECK_COOLDOWN_MS);
  // 监听 macOS 系统睡眠、锁屏、供电切换、显示器变化与热状态变化（零敏感权限）
  const scheduleFloatingRecovery = (reason: string): void => {
    if (wakeRecoverTimer) clearTimeout(wakeRecoverTimer);
    wakeRecoverTimer = setTimeout(() => {
      wakeRecoverTimer = null;
      windowManager?.recoverFloatingWindows(reason);
    }, 800);
  };
  powerMonitor.on("suspend", () => {
    diagnostics.info("power", "系统进入休眠 (suspend)");
    wellnessScheduler.onSystemAway();
  });
  powerMonitor.on("lock-screen", () => {
    diagnostics.info("power", "系统锁屏 (lock-screen)");
    wellnessScheduler.onSystemAway();
  });
  powerMonitor.on("resume", () => {
    // 掀盖唤醒但尚未解锁屏幕时继续保持暂停，等 unlock-screen 再恢复
    const stillLocked =
      typeof powerMonitor.getSystemIdleState === "function" &&
      powerMonitor.getSystemIdleState(60) === "locked";
    diagnostics.info("power", "系统从休眠唤醒 (resume)", `stillLocked=${stillLocked}`);
    if (stillLocked) {
      wellnessScheduler.onSystemAway();
    } else {
      wellnessScheduler.onSystemBack();
      pollScheduledReminders();
      scheduleFloatingRecovery("power-resume");
    }
  });
  powerMonitor.on("unlock-screen", () => {
    diagnostics.info("power", "屏幕已解锁 (unlock-screen)");
    wellnessScheduler.onSystemBack();
    pollScheduledReminders();
    scheduleFloatingRecovery("unlock-screen");
  });
  screen.on("display-metrics-changed", () => scheduleFloatingRecovery("display-metrics-changed"));
  screen.on("display-added", () => scheduleFloatingRecovery("display-added"));
  screen.on("display-removed", () => scheduleFloatingRecovery("display-removed"));

  // 每 15 分钟写入一行轻量健康心跳（内存、窗口状态、活跃会话数），便于排查长时间运行异常
  healthHeartbeatTimer = setInterval(() => {
    const s = diagnostics.getSummary();
    diagnostics.info(
      "health",
      `rss=${s.rssMb}MB stalls=${s.stallCount} maxLag=${s.maxLagMs}ms err=${s.errorCount} sessions=${stateServer.listSessions().length}`,
      windowManager.getWindowHealthSummary(),
    );
  }, 15 * 60 * 1000);
  powerMonitor.on("on-ac", () => {
    cachedBatteryPercent = null;
    wellnessScheduler.onPowerAC();
  });
  powerMonitor.on("on-battery", () => {
    if (currentConfig.wellness?.enabled && currentConfig.wellness?.lowBatteryAlertEnabled !== false) {
      lastBatteryCheckAt = 0;
      refreshBatteryPercentAsync();
    }
  });
  powerMonitor.on("thermal-state-change", () => {
    if (currentConfig.wellness?.enabled && currentConfig.wellness?.thermalAlertEnabled !== false) {
      maybeEmitWellnessReminder(false);
    }
  });
  // 延迟异步预热全量 transcript 缓存与官方模型列表，确保主窗口秒开零阻塞
  setTimeout(() => {
    void statsStore.scanTranscriptsAsync(false).then(() => {
      syncTodayMetricsFromStats();
      windowManager.broadcast(
        "calls:updated",
        statsStore.getRecentCalls(currentConfig.metrics.recentCallsLimit),
      );
      windowManager.broadcast("sessions:updated", enrichSessions(stateServer.listSessions()));
      // 首次历史日志聚合完成后静默建立基线，避免把历史已达成的等级连弹升级气泡
      syncGrowthSnapshot(false);
      growthBaselineReady = true;
    });
    void getAvailableModels(false);
  }, 600);
  setupTray();

  windowManager.showMainWindow();
  windowManager.syncDesktopPetWindow();
  windowManager.syncPromptMascotWindow(windowTracker.getSnapshot());
});
