/**
 * 渲染进程访问 Preload API 的强类型封装
 */

import type {
  AccountProfile,
  ActiveReminderAlert,
  AppConfig,
  AttentionDecision,
  AvailableModelItem,
  CallHistoryEntry,
  CompanionGrowthSnapshot,
  CustomBackgroundMeta,
  DiagnosticLevel,
  DiagnosticsSummary,
  DispatchTaskRequest,
  DispatchTaskResult,
  EnvironmentStatus,
  HostClientType,
  HostThemeSyncStatus,
  LocalProjectItem,
  MetricsSnapshot,
  PendingAttentionPayload,
  PersonaBubblePayload,
  PetLibraryItem,
  PetStatePayload,
  ReminderRepeat,
  ScheduledReminder,
  SessionSnapshot,
  StatsWindowKey,
  UpdateStatusSnapshot,
  UsageStatsSnapshot,
  WellnessScene,
} from "./protocol";

export interface AgyPetAPI {
  getConfig: () => Promise<AppConfig>;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  resetDesktopPetPosition: () => Promise<AppConfig>;
  resetMascotAnchor: (client: "antigravity" | "antigravity-ide") => Promise<AppConfig>;
  listPets: () => Promise<PetLibraryItem[]>;
  rescanPets: () => Promise<PetLibraryItem[]>;
  openPetsDir: (which: "user" | "codex") => Promise<void>;

  getPetState: () => Promise<PetStatePayload>;
  listSessions: () => Promise<SessionSnapshot[]>;
  clearSleepingSessions: () => Promise<SessionSnapshot[]>;
  getMetrics: () => Promise<MetricsSnapshot>;
  refreshQuota: () => Promise<MetricsSnapshot>;
  getGrowth: () => Promise<CompanionGrowthSnapshot>;
  previewGrowthEffect: (kind: "levelup" | "title_change") => Promise<void>;
  previewWellnessReminder: () => Promise<{ scene: WellnessScene; text: string; shortText: string }>;
  acknowledgeWellness: () => Promise<void>;
  listReminders: () => Promise<ScheduledReminder[]>;
  addReminder: (input: {
    title: string;
    note?: string;
    triggerAt: number;
    repeat?: ReminderRepeat;
  }) => Promise<ScheduledReminder[]>;
  updateReminder: (
    id: string,
    patch: Partial<
      Pick<ScheduledReminder, "title" | "note" | "triggerAt" | "repeat" | "enabled" | "completed">
    >,
  ) => Promise<ScheduledReminder[]>;
  deleteReminder: (id: string) => Promise<ScheduledReminder[]>;
  clearCompletedReminders: () => Promise<ScheduledReminder[]>;
  getActiveReminderAlerts: () => Promise<ActiveReminderAlert[]>;
  dismissReminderAlert: (alertId: string) => Promise<void>;
  snoozeReminderAlert: (alertId: string, minutes?: number) => Promise<void>;
  previewReminderAlert: () => Promise<void>;
  resizeReminderWindow: (height: number) => Promise<void>;
  getRecentCalls: (limit?: number) => Promise<CallHistoryEntry[]>;
  refreshRecentCalls: () => Promise<CallHistoryEntry[]>;
  getUsageStats: (window: StatsWindowKey, forceRescan?: boolean) => Promise<UsageStatsSnapshot>;
  getPendingAttention: () => Promise<PendingAttentionPayload | null>;
  dismissAttention: () => Promise<void>;
  decideAttention: (id: string, decision: AttentionDecision, reason?: string) => Promise<boolean>;
  resizeAttentionWindow: (height: number) => Promise<void>;
  previewAttention: (mode: "question" | "approval") => Promise<void>;

  getEnvStatus: () => Promise<EnvironmentStatus>;
  getAccountProfile: () => Promise<AccountProfile | null>;
  setMainWindowOpacity: (opacity: number) => Promise<void>;
  pickBackgroundImage: () => Promise<{ ok: boolean; data?: CustomBackgroundMeta; error?: string }>;
  removeBackgroundImage: () => Promise<AppConfig>;
  installHooks: () => Promise<{ ok: boolean; message: string }>;
  uninstallHooks: () => Promise<{ ok: boolean; message: string }>;
  requestAccessibility: () => Promise<void>;
  openAccessibilitySettings: () => Promise<void>;

  activateHost: (
    client?: HostClientType,
    opts?: { petIfFrontmost?: boolean },
  ) => Promise<"activated" | "pet">;
  showMainWindow: (tab?: string) => Promise<void>;
  openDispatchWindow: () => Promise<void>;
  closeCurrentWindow: () => Promise<void>;
  dispatchTask: (req: DispatchTaskRequest) => Promise<DispatchTaskResult>;
  copyAndOpenHostApp: (prompt: string) => Promise<boolean>;
  listLocalProjects: () => Promise<LocalProjectItem[]>;
  getAvailableModels: (forceRefresh?: boolean) => Promise<AvailableModelItem[]>;
  pickDirectory: () => Promise<string | null>;

  movePetWindow: (
    kind: "desktop" | "mascot",
    x: number,
    y: number,
    commit: boolean,
  ) => Promise<void>;
  getWindowPosition: (kind: "desktop" | "mascot") => Promise<{ x: number; y: number } | null>;
  showPetContextMenu: (kind: "desktop" | "mascot") => Promise<void>;
  cyclePetSkin: (kind: "desktop" | "mascot") => Promise<AppConfig>;
  toggleInfoCard: (kind: "desktop" | "mascot") => Promise<void>;
  setHoverCardVisible: (kind: "desktop" | "mascot", visible: boolean) => Promise<void>;
  holdHoverCard: (holding: boolean) => Promise<void>;
  resizeHoverCard: (height: number) => Promise<void>;
  setIgnoreMouseEvents: (kind: "desktop" | "mascot", ignore: boolean) => Promise<void>;

  getUpdateStatus: () => Promise<UpdateStatusSnapshot>;
  checkForUpdates: () => Promise<UpdateStatusSnapshot>;
  downloadUpdateDmg: () => Promise<UpdateStatusSnapshot>;
  cancelUpdateDownload: () => Promise<UpdateStatusSnapshot>;
  openDownloadedUpdateDmg: () => Promise<{ ok: boolean; error?: string }>;
  openUpdateReleasePage: () => Promise<void>;
  ignoreUpdateVersion: (version: string) => Promise<UpdateStatusSnapshot>;

  getDiagnosticsSummary: () => Promise<DiagnosticsSummary>;
  openDiagnosticsLog: () => Promise<{ ok: boolean; error?: string }>;
  revealDiagnosticsLog: () => Promise<void>;
  clearDiagnosticsLog: () => Promise<DiagnosticsSummary>;
  recoverFloatingWindows: () => Promise<DiagnosticsSummary>;
  reportDiagnostic: (
    level: DiagnosticLevel,
    scope: string,
    message: string,
    detail?: string,
  ) => void;

  getThemeSyncStatus: () => Promise<HostThemeSyncStatus>;
  syncHostThemeNow: () => Promise<HostThemeSyncStatus>;
  removeHostThemePlugin: () => Promise<HostThemeSyncStatus>;
  openHostThemeDir: () => Promise<void>;

  onStateUpdate: (cb: (payload: PetStatePayload) => void) => () => void;
  onPersonaBubble: (cb: (payload: PersonaBubblePayload) => void) => () => void;
  onConfigUpdate: (cb: (cfg: AppConfig) => void) => () => void;
  onMetricsUpdate: (cb: (metrics: MetricsSnapshot) => void) => () => void;
  onGrowthUpdate: (cb: (growth: CompanionGrowthSnapshot) => void) => () => void;
  onSessionsUpdate: (cb: (sessions: SessionSnapshot[]) => void) => () => void;
  onCallsUpdate: (cb: (calls: CallHistoryEntry[]) => void) => () => void;
  onAttentionUpdate: (cb: (payload: PendingAttentionPayload | null) => void) => () => void;
  onRemindersUpdate: (cb: (items: ScheduledReminder[]) => void) => () => void;
  onReminderAlertsUpdate: (cb: (alerts: ActiveReminderAlert[]) => void) => () => void;
  onUpdateStatus: (cb: (status: UpdateStatusSnapshot) => void) => () => void;
  onSwitchTab: (cb: (tab: string) => void) => () => void;
}

declare global {
  interface Window {
    agyPetAPI: AgyPetAPI;
  }
}

/**
 * 获取预加载注入的 IPC 桥接对象。
 * @returns AgyPetAPI 实例
 */
export function getBridge(): AgyPetAPI {
  if (!window.agyPetAPI) {
    throw new Error("未检测到 agyPetAPI 预加载桥接对象");
  }
  return window.agyPetAPI;
}

/**
 * 为当前渲染窗口安装全局未捕获异常与 Promise 拒绝监听，自动上报到主进程诊断日志。
 * @param scope 窗口域名称（如 dashboard / pet / hover-card / reminder）
 * @returns 无返回值
 */
export function installRendererErrorReporter(scope: string): void {
  const report = (msg: string, detail?: string): void => {
    try {
      window.agyPetAPI?.reportDiagnostic?.("ERROR", scope, msg, detail);
    } catch {
      // 上报失败不应引发二次异常
    }
  };
  window.addEventListener("error", (e) => {
    const loc = e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : "";
    report(e.message || "未捕获脚本错误", e.error?.stack || loc);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    const msg = r instanceof Error ? r.message : String(r ?? "未知 Promise 拒绝");
    const stack = r instanceof Error ? r.stack : undefined;
    report(`未处理异步拒绝: ${msg}`, stack);
  });
}
