/**
 * Electron Preload 预加载安全桥接层
 * 通过 contextBridge 向所有渲染进程暴露类型化、受限的 IPC API。
 */

import { contextBridge, ipcRenderer } from "electron";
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
} from "../src/shared/protocol";

/**
 * 注册 IPC 事件监听并返回取消订阅函数。
 * @param channel 通道名
 * @param listener 回调函数
 * @returns 取消订阅函数
 */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, data: T) => listener(data);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const agyPetAPI = {
  // ── 配置与宠物库 ──────────────────────────────────────────
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke("config:get"),
  saveConfig: (next: AppConfig): Promise<AppConfig> => ipcRenderer.invoke("config:save", next),
  resetDesktopPetPosition: (): Promise<AppConfig> => ipcRenderer.invoke("config:reset-desktop-pos"),
  resetMascotAnchor: (client: "antigravity" | "antigravity-ide"): Promise<AppConfig> =>
    ipcRenderer.invoke("config:reset-mascot-anchor", client),
  listPets: (): Promise<PetLibraryItem[]> => ipcRenderer.invoke("pets:list"),
  rescanPets: (): Promise<PetLibraryItem[]> => ipcRenderer.invoke("pets:rescan"),
  openPetsDir: (which: "user" | "codex"): Promise<void> => ipcRenderer.invoke("pets:open-dir", which),

  // ── 状态、会话与指标 ──────────────────────────────────────
  getPetState: (): Promise<PetStatePayload> => ipcRenderer.invoke("state:get"),
  listSessions: (): Promise<SessionSnapshot[]> => ipcRenderer.invoke("sessions:list"),
  clearSleepingSessions: (): Promise<SessionSnapshot[]> =>
    ipcRenderer.invoke("sessions:clear-sleeping"),
  getMetrics: (): Promise<MetricsSnapshot> => ipcRenderer.invoke("metrics:get"),
  refreshQuota: (): Promise<MetricsSnapshot> => ipcRenderer.invoke("metrics:refresh-quota"),
  getGrowth: (): Promise<CompanionGrowthSnapshot> => ipcRenderer.invoke("growth:get"),
  previewGrowthEffect: (kind: "levelup" | "title_change"): Promise<void> =>
    ipcRenderer.invoke("growth:preview-effect", kind),
  previewWellnessReminder: (): Promise<{
    scene: "water" | "stretch" | "eyes" | "restroom" | "battery" | "thermal" | "alarm";
    text: string;
    shortText: string;
  }> => ipcRenderer.invoke("wellness:preview"),
  acknowledgeWellness: (): Promise<void> => ipcRenderer.invoke("wellness:ack"),
  listReminders: (): Promise<ScheduledReminder[]> => ipcRenderer.invoke("reminders:list"),
  addReminder: (input: {
    title: string;
    note?: string;
    triggerAt: number;
    repeat?: ReminderRepeat;
  }): Promise<ScheduledReminder[]> => ipcRenderer.invoke("reminders:add", input),
  updateReminder: (
    id: string,
    patch: Partial<
      Pick<ScheduledReminder, "title" | "note" | "triggerAt" | "repeat" | "enabled" | "completed">
    >,
  ): Promise<ScheduledReminder[]> => ipcRenderer.invoke("reminders:update", { id, patch }),
  deleteReminder: (id: string): Promise<ScheduledReminder[]> =>
    ipcRenderer.invoke("reminders:delete", id),
  clearCompletedReminders: (): Promise<ScheduledReminder[]> =>
    ipcRenderer.invoke("reminders:clear-completed"),
  getActiveReminderAlerts: (): Promise<ActiveReminderAlert[]> =>
    ipcRenderer.invoke("reminders:alerts-get"),
  dismissReminderAlert: (alertId: string): Promise<void> =>
    ipcRenderer.invoke("reminders:alert-dismiss", alertId),
  snoozeReminderAlert: (alertId: string, minutes = 5): Promise<void> =>
    ipcRenderer.invoke("reminders:alert-snooze", { alertId, minutes }),
  previewReminderAlert: (): Promise<void> => ipcRenderer.invoke("reminders:alert-preview"),
  resizeReminderWindow: (height: number): Promise<void> =>
    ipcRenderer.invoke("reminders:resize", height),
  getRecentCalls: (limit?: number): Promise<CallHistoryEntry[]> =>
    ipcRenderer.invoke("calls:recent", limit),
  refreshRecentCalls: (): Promise<CallHistoryEntry[]> => ipcRenderer.invoke("calls:refresh"),
  getUsageStats: (window: StatsWindowKey, forceRescan = false): Promise<UsageStatsSnapshot> =>
    ipcRenderer.invoke("stats:get", { window, forceRescan }),
  getPendingAttention: (): Promise<PendingAttentionPayload | null> =>
    ipcRenderer.invoke("attention:get"),
  dismissAttention: (): Promise<void> => ipcRenderer.invoke("attention:dismiss"),
  decideAttention: (id: string, decision: AttentionDecision, reason?: string): Promise<boolean> =>
    ipcRenderer.invoke("attention:decide", { id, decision, reason }),
  resizeAttentionWindow: (height: number): Promise<void> =>
    ipcRenderer.invoke("attention:resize", height),
  previewAttention: (mode: "question" | "approval"): Promise<void> =>
    ipcRenderer.invoke("attention:preview", mode),

  // ── 环境自检与 Hooks 管理 ──────────────────────────────────
  getEnvStatus: (): Promise<EnvironmentStatus> => ipcRenderer.invoke("env:status"),
  getAccountProfile: (): Promise<AccountProfile | null> => ipcRenderer.invoke("account:get"),
  setMainWindowOpacity: (opacity: number): Promise<void> =>
    ipcRenderer.invoke("ui:set-window-opacity", opacity),
  pickBackgroundImage: (): Promise<{ ok: boolean; data?: CustomBackgroundMeta; error?: string }> =>
    ipcRenderer.invoke("ui:pick-bg-image"),
  removeBackgroundImage: (): Promise<AppConfig> => ipcRenderer.invoke("ui:remove-bg-image"),
  installHooks: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke("env:install-hooks"),
  uninstallHooks: (): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke("env:uninstall-hooks"),
  requestAccessibility: (): Promise<void> => ipcRenderer.invoke("env:request-accessibility"),
  openAccessibilitySettings: (): Promise<void> => ipcRenderer.invoke("env:open-accessibility"),

  // ── 窗口互动与宿主唤起 ────────────────────────────────────
  activateHost: (
    client?: HostClientType,
    opts?: { petIfFrontmost?: boolean },
  ): Promise<"activated" | "pet"> => ipcRenderer.invoke("host:activate", client, opts),
  showMainWindow: (tab?: string): Promise<void> => ipcRenderer.invoke("window:show-main", tab),
  openDispatchWindow: (): Promise<void> => ipcRenderer.invoke("window:open-dispatch"),
  closeCurrentWindow: (): Promise<void> => ipcRenderer.invoke("window:close-self"),
  dispatchTask: (req: DispatchTaskRequest): Promise<DispatchTaskResult> =>
    ipcRenderer.invoke("task:dispatch", req),
  copyAndOpenHostApp: (prompt: string): Promise<boolean> =>
    ipcRenderer.invoke("task:copy-and-open-app", prompt),
  listLocalProjects: (): Promise<LocalProjectItem[]> => ipcRenderer.invoke("task:projects"),
  getAvailableModels: (forceRefresh = false): Promise<AvailableModelItem[]> =>
    ipcRenderer.invoke("task:models", forceRefresh),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("task:pick-dir"),

  // ── 浮窗定位与菜单/悬停卡 ─────────────────────────────────
  movePetWindow: (kind: "desktop" | "mascot", x: number, y: number, commit: boolean): Promise<void> =>
    ipcRenderer.invoke("pet:move", { kind, x, y, commit }),
  getWindowPosition: (kind: "desktop" | "mascot"): Promise<{ x: number; y: number } | null> =>
    ipcRenderer.invoke("pet:get-pos", kind),
  showPetContextMenu: (kind: "desktop" | "mascot"): Promise<void> =>
    ipcRenderer.invoke("pet:context-menu", kind),
  cyclePetSkin: (kind: "desktop" | "mascot"): Promise<AppConfig> =>
    ipcRenderer.invoke("pet:cycle-skin", kind),
  toggleInfoCard: (kind: "desktop" | "mascot"): Promise<void> =>
    ipcRenderer.invoke("hover-card:click-toggle", kind),
  setHoverCardVisible: (kind: "desktop" | "mascot", visible: boolean): Promise<void> =>
    ipcRenderer.invoke("hover-card:toggle", { kind, visible }),
  holdHoverCard: (holding: boolean): Promise<void> =>
    ipcRenderer.invoke("hover-card:hold", holding),
  resizeHoverCard: (height: number): Promise<void> =>
    ipcRenderer.invoke("hover-card:resize", height),
  setIgnoreMouseEvents: (kind: "desktop" | "mascot", ignore: boolean): Promise<void> =>
    ipcRenderer.invoke("pet:ignore-mouse", { kind, ignore }),

  // ── 应用版本更新（混合方案 A + B） ─────────────────────────
  getUpdateStatus: (): Promise<UpdateStatusSnapshot> => ipcRenderer.invoke("update:get-status"),
  checkForUpdates: (): Promise<UpdateStatusSnapshot> => ipcRenderer.invoke("update:check"),
  downloadUpdateDmg: (): Promise<UpdateStatusSnapshot> => ipcRenderer.invoke("update:download"),
  cancelUpdateDownload: (): Promise<UpdateStatusSnapshot> =>
    ipcRenderer.invoke("update:cancel-download"),
  openDownloadedUpdateDmg: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("update:open-dmg"),
  openUpdateReleasePage: (): Promise<void> => ipcRenderer.invoke("update:open-release"),
  ignoreUpdateVersion: (version: string): Promise<UpdateStatusSnapshot> =>
    ipcRenderer.invoke("update:ignore-version", version),

  // ── 实时运行监测与诊断日志 ─────────────────────────────────
  getDiagnosticsSummary: (): Promise<DiagnosticsSummary> =>
    ipcRenderer.invoke("diag:get-summary"),
  openDiagnosticsLog: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("diag:open-log"),
  revealDiagnosticsLog: (): Promise<void> => ipcRenderer.invoke("diag:reveal-log"),
  clearDiagnosticsLog: (): Promise<DiagnosticsSummary> => ipcRenderer.invoke("diag:clear-log"),
  recoverFloatingWindows: (): Promise<DiagnosticsSummary> =>
    ipcRenderer.invoke("diag:recover-windows"),
  reportDiagnostic: (
    level: DiagnosticLevel,
    scope: string,
    message: string,
    detail?: string,
  ): void => {
    ipcRenderer.send("diag:report", { level, scope, message, detail });
  },

  // ── Antigravity 宿主联名主题插件同步 ────────────────────────
  getThemeSyncStatus: (): Promise<HostThemeSyncStatus> => ipcRenderer.invoke("theme-sync:status"),
  syncHostThemeNow: (): Promise<HostThemeSyncStatus> => ipcRenderer.invoke("theme-sync:sync-now"),
  removeHostThemePlugin: (): Promise<HostThemeSyncStatus> =>
    ipcRenderer.invoke("theme-sync:remove"),
  openHostThemeDir: (): Promise<void> => ipcRenderer.invoke("theme-sync:open-dir"),

  // ── 主进程推送事件订阅 ────────────────────────────────────
  onStateUpdate: (cb: (payload: PetStatePayload) => void) => subscribe("pet:state", cb),
  onPersonaBubble: (cb: (payload: PersonaBubblePayload) => void) =>
    subscribe("pet:persona-bubble", cb),
  onConfigUpdate: (cb: (cfg: AppConfig) => void) => subscribe("config:updated", cb),
  onMetricsUpdate: (cb: (metrics: MetricsSnapshot) => void) => subscribe("metrics:updated", cb),
  onGrowthUpdate: (cb: (growth: CompanionGrowthSnapshot) => void) => subscribe("growth:updated", cb),
  onSessionsUpdate: (cb: (sessions: SessionSnapshot[]) => void) => subscribe("sessions:updated", cb),
  onCallsUpdate: (cb: (calls: CallHistoryEntry[]) => void) => subscribe("calls:updated", cb),
  onAttentionUpdate: (cb: (payload: PendingAttentionPayload | null) => void) =>
    subscribe("attention:updated", cb),
  onRemindersUpdate: (cb: (items: ScheduledReminder[]) => void) =>
    subscribe("reminders:updated", cb),
  onReminderAlertsUpdate: (cb: (alerts: ActiveReminderAlert[]) => void) =>
    subscribe("reminders:alerts-updated", cb),
  onUpdateStatus: (cb: (status: UpdateStatusSnapshot) => void) =>
    subscribe("update:status", cb),
  onSwitchTab: (cb: (tab: string) => void) => subscribe("main:switch-tab", cb),
};

contextBridge.exposeInMainWorld("agyPetAPI", agyPetAPI);

export type AgyPetBridgeAPI = typeof agyPetAPI;
