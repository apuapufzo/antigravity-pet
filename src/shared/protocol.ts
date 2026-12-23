/**
 * 前后端共享协议类型定义（状态、双宠独立配置、会话、指标配额、窗口追踪）
 */

/** 支持的 12 种细化宠物状态（向后兼容 7 状态与 Codex 9 行精灵表） */
export type PetStateName =
  | "idle"
  | "thinking"
  | "reading"
  | "coding"
  | "command"
  | "searching"
  | "subagent"
  | "running"
  | "needs_input"
  | "ready"
  | "happy"
  | "blocked"
  | "sleep";

/** 支持的宿主客户端类型 */
export type HostClientType = "antigravity" | "antigravity-ide" | "cli";

/** 宿主兼容范围设置 */
export type HostScope = "both" | "antigravity" | "antigravity-ide";

/** 桌宠双击行为（dispatch=快捷派发 / host=打开宿主界面 / pet=摸头互动） */
export type DoubleClickAction = "dispatch" | "host" | "pet";

/** 单个状态的动画帧定义 */
export interface StateSpec {
  row: number;
  frames: number;
  fps: number;
  /** 一次性播放：播完末帧后停止循环 */
  once?: boolean;
  /** 一次性动画播完后自动转入的状态 */
  then?: string;
  /** 交替动画行（如左右来回奔跑） */
  alt?: { row: number; frames: number; fps?: number };
  /** 交替周期（秒），默认 3 秒 */
  altEverySeconds?: number;
}

/** 宠物清单定义 */
export interface PetManifest {
  version: number;
  name: string;
  display_name: string;
  description: string;
  frame: [number, number];
  cols: number;
  rows: number;
  sheet: string;
  states: Record<string, StateSpec>;
}

/** 宠物库扫描条目 */
export interface PetLibraryItem {
  id: string;
  displayName: string;
  description: string;
  source: "builtin" | "user" | "codex";
  manifest: PetManifest;
  sheetUrl: string;
  /** 推荐用于输入框吉祥物的紧凑迷你角色标记 */
  isMini?: boolean;
}

/** 桌面宠物独立配置 */
export interface DesktopPetConfig {
  visible: boolean;
  pet: string;
  scale: number;
  opacity: number;
  alwaysOnTop: boolean;
  visibleOnAllWorkspaces: boolean;
  /** 桌宠监听的目标宿主客户端范围（默认 both 同时监听 App 与 IDE） */
  hostScope: HostScope;
  doubleClickAction: DoubleClickAction;
  bubbleEnabled: boolean;
  showToolDetail: boolean;
  bubbleSeconds: number;
  idleFadeSeconds: number;
  sleepOpacity: number;
  hoverCardEnabled: boolean;
  /** 持久化屏幕坐标；null 表示默认右下角 */
  position: { x: number; y: number } | null;
}

/** 单个宿主客户端的锚点偏移 */
export interface HostAnchorOffset {
  preset: "bottom-center" | "bottom-right" | "bottom-left";
  offsetX: number;
  offsetY: number;
}

/** 客户端输入框上方轻量吉祥物独立配置 */
export interface PromptMascotConfig {
  visible: boolean;
  pet: string;
  scale: number;
  opacity: number;
  sleepOpacity: number;
  hostScope: HostScope;
  forceAlwaysOnTop: boolean;
  bubbleEnabled: boolean;
  showToolDetail: boolean;
  hoverCardEnabled: boolean;
  /** 按宿主 Bundle ID 分别记住相对位置偏移 */
  anchors: {
    antigravity: HostAnchorOffset;
    "antigravity-ide": HostAnchorOffset;
  };
}

/** 指标与配额展示配置 */
export interface MetricsDisplayConfig {
  pollIntervalMinutes: number;
  /** 实时速度/耗时与调用列表的增量刷新间隔（秒），同时保留 Hook 事件毫秒级触发 */
  metricsRefreshSeconds: number;
  /** 统计面板自动增量刷新间隔（秒）；0 表示仅手动刷新 */
  statsRefreshSeconds: number;
  /** 最近调用面板保留与展示条数 */
  recentCallsLimit: number;
  /** 被隐藏的配额分组名列表（空数组 = 默认全部显示 Gemini 与其他模型） */
  hiddenQuotaGroups: string[];
  lowQuotaThreshold: number;
  showQuotaInHover: boolean;
  showContextInHover: boolean;
  showTokensInHover: boolean;
  showSpeedInHover: boolean;
  showLatencyInHover: boolean;
  showModelInHover: boolean;
  showMetricsInTray: boolean;
}

/** 桌宠待确认弹窗与工具审批配置 */
export interface ToolApprovalConfig {
  /** 宿主弹出 ask_question 等选择/提问时，是否自动弹出桌宠预览提醒卡片（默认开启，不影响 Turbo 模式） */
  questionPopupEnabled: boolean;
  /** 是否开启高风险工具执行前桌宠审批拦截（默认关闭，Turbo 模式建议保持关闭） */
  enabled: boolean;
  /** 启用审批拦截的工具名称列表（如 run_command / write_file / edit_file） */
  tools: string[];
  /** 等待审批超时秒数（超时自动交还给宿主 ask 弹窗，绝不静默误放行） */
  timeoutSeconds: number;
}

/** 主界面主题模式（system=跟随系统 / light=浅色 / dark=深色） */
export type ThemeMode = "system" | "light" | "dark";

/** 主界面视觉风格（glass=仿 Apple 液态玻璃 / pixel=全像素复古） */
export type UiStyleMode = "glass" | "pixel";

/** 主界面背景预设类型 */
export type BackgroundPresetId = "default" | "celadon" | "sunset" | "aurora" | "sakura" | "custom";

/** 导入的自定义本地背景图片信息 */
export interface CustomBackgroundMeta {
  filePath: string;
  fileUrl: string;
  name: string;
  width: number;
  height: number;
}

/** 主界面外观与背景配置 */
export interface UiConfig {
  theme: ThemeMode;
  /** 主界面视觉风格（glass=液态玻璃 / pixel=像素复古） */
  uiStyle: UiStyleMode;
  /** 主界面整体窗口不透明度（0.55 - 1.0） */
  windowOpacity: number;
  /** 面板/卡片不透明度（0.40 - 1.0，调低可更清楚看到壁纸） */
  panelOpacity: number;
  /** 主题强调色（HEX，如 #5b7cfa） */
  accentColor: string;
  /** 切换壁纸时自动从图片取色作为主题强调色 */
  autoAccentFromBg: boolean;
  /** 当前启用的背景皮肤或 custom */
  bgPreset: BackgroundPresetId;
  /** 本地导入的自定义背景图元数据 */
  customBg: CustomBackgroundMeta | null;
  /** 背景图片横向焦点位置（0 - 100%） */
  bgPosX: number;
  /** 背景图片纵向焦点位置（0 - 100%） */
  bgPosY: number;
  /** 背景柔和模糊度（0 - 24 px） */
  bgBlur: number;
}

/** 订阅套餐等级 */
export type AccountPlanTier = "ultra" | "pro" | "paid" | "free" | "unknown";

/** 按邮箱独立记忆的账号展示名与订阅档位覆盖（仅存本地配置） */
export interface AccountProfileOverride {
  /** 自定义展示名（留空表示回退自动识别） */
  displayName?: string;
  /** 手动指定订阅档位（auto 表示沿用自动识别） */
  planTier?: "auto" | "pro" | "ultra" | "free";
}

/** 当前本机登录账号概要信息（仅读取非敏感配置字段） */
export interface AccountProfile {
  displayName: string;
  email: string;
  initial: string;
  /** 是否命中真实 Google 账号昵称（false 时仅使用邮箱前缀） */
  isRealName?: boolean;
  /** 是否应用了用户按邮箱本地保存的展示名/套餐微调 */
  hasManualOverride?: boolean;
  /** 本地缓存命中同账号时的头像 Data URL */
  avatarUrl?: string;
  /** 是否处于付费订阅状态（控制 Google 官方头像订阅圆环） */
  hasSubscription: boolean;
  /** 订阅档位标识 */
  planTier: AccountPlanTier;
  /** 展示用套餐名称（如 Pro / Ultra / Pro / Ultra / Free） */
  planLabel: string;
  /** 套餐来源说明（用于悬浮提示） */
  planHint?: string;
  source: string;
}

/** 健康关怀提醒触发模式（focus=智能连续专注感知 / interval=固定间隔定时） */
export type WellnessReminderMode = "focus" | "interval";

/** 健康关怀提醒主题 */
export type WellnessTopic = "water" | "stretch" | "eyes" | "restroom";

/** 健康关怀具体场景（包含 4 大主题、系统低电量/发热关怀与定时事件小闹钟） */
export type WellnessScene = WellnessTopic | "battery" | "thermal" | "alarm";

/** 定时事件提醒重复周期 */
export type ReminderRepeat = "none" | "daily" | "weekdays" | "weekly";

/** 单条定时提醒事件（持久化于 ~/.antigravity-pet/reminders.json） */
export interface ScheduledReminder {
  id: string;
  /** 提醒标题（如：产品周会 / 去拿快递） */
  title: string;
  /** 可选补充备注 */
  note?: string;
  /** 计划触发时间戳（ms） */
  triggerAt: number;
  /** 若用户点了「5 分钟后」暂缓，记录本次暂缓触发时间（不影响常规重复计划） */
  snoozeAt?: number | null;
  /** 重复周期 */
  repeat: ReminderRepeat;
  /** 是否启用提醒 */
  enabled: boolean;
  /** 是否已完成 */
  completed: boolean;
  /** 最近一次实际触发时间（ms） */
  lastFiredAt?: number | null;
  /** 创建时间（ms） */
  createdAt: number;
}

/** 当前正展示在桌宠上方浮窗中的单条到点提醒载荷 */
export interface ActiveReminderAlert {
  id: string;
  reminderId: string;
  title: string;
  note?: string;
  /** 原定计划触发时间戳（ms） */
  scheduledAt: number;
  repeat: ReminderRepeat;
  /** 若因合盖错过但在 30 分钟内补提，记录延迟分钟数 */
  missedMinutes?: number;
  /** 是否为用户点击「试看浮窗」触发的预览 */
  isPreview?: boolean;
  ts: number;
}

/** 定时事件提醒全局偏好配置 */
export interface RemindersConfig {
  /** 到点弹出浮窗时播放柔和系统提示音（默认开启） */
  soundEnabled: boolean;
}

/** 单条免打扰时间段（HH:mm，支持跨午夜如 22:00 ~ 08:30） */
export interface WellnessQuietRange {
  start: string;
  end: string;
}

/** 健康关怀与久坐喝水提醒配置 */
export interface WellnessConfig {
  /** 总开关（关闭后零定时器运行） */
  enabled: boolean;
  /** 触发模式（默认 focus：智能连续专注感知，不打断工作态） */
  mode: WellnessReminderMode;
  /** 提醒间隔（分钟，默认 45） */
  intervalMinutes: number;
  /** 启用的轮换关怀主题 */
  topics: WellnessTopic[];
  /** 启用全系统盯屏活跃度感知（通过 macOS 系统闲置时间，无需额外权限） */
  systemIdleTracking: boolean;
  /** 启用未插电低电量轻提醒（<= 20% 状态跃迁时触发一次） */
  lowBatteryAlertEnabled: boolean;
  /** 启用设备发热降频轻提醒（serious / critical 状态触发一次） */
  thermalAlertEnabled: boolean;
  /** 是否启用免打扰时段 */
  quietHoursEnabled: boolean;
  /** 自定义免打扰时段列表（支持多组时段增删，命中任意一条即静默） */
  quietRanges: WellnessQuietRange[];
  /** 旧版单时段开始时间（仅用于向后兼容迁移） */
  quietStart?: string;
  /** 旧版单时段结束时间（仅用于向后兼容迁移） */
  quietEnd?: string;
  /** 可选自定义提醒文案（多句用换行或 | 分隔，留空则使用内置文案） */
  customMessages: string;
}

/** 伴侣轻量成长等级与拟人化情境提醒配置 */
export interface GrowthConfig {
  /** 总开关：开启宠物成长等级与习惯称号 */
  enabled: boolean;
  /** 开启拟人化情境气泡提醒（升级庆祝 / 5h 配额偏低 / 上下文偏高） */
  personaBubblesEnabled: boolean;
  /** 在单击浮卡中展示等级与称号行（总开关开启时生效） */
  showInHoverCard: boolean;
}

/** 伴侣习惯称号键 */
export type CompanionTitleKey =
  | "starter"
  | "recharging"
  | "chat_companion"
  | "swarm_commander"
  | "terminal_hacker"
  | "code_craftsman"
  | "cache_alchemist"
  | "all_rounder";

/** 伴侣成长等级与习惯称号快照（基于本地历史日志实时聚合） */
export interface CompanionGrowthSnapshot {
  level: number;
  xp: number;
  currentLevelXp: number;
  nextLevelXp: number;
  progressPercent: number;
  title: string;
  titleKey: CompanionTitleKey;
  titleReason: string;
  totalOutputTokens: number;
  totalCalls: number;
  traits: {
    chatRatio: number;
    toolPerTurn: number;
    commandRatio: number;
    swarmRatio: number;
    cacheHitRate: number;
    projectCount: number;
  };
}

/** 拟人化情境气泡单次推送载荷（不覆盖真实工作状态） */
export interface PersonaBubblePayload {
  kind: "levelup" | "title_change" | "low_quota" | "high_context" | "wellness";
  text: string;
  shortText: string;
  animation?: "happy" | "levelup" | "title" | "wellness";
  /** 健康关怀场景标识（用于匹配对应动作编排与像素小道具特效） */
  wellnessScene?: WellnessScene;
  /** 是否允许用户轻点气泡回应（不点仍会在 durationMs 后自动淡出） */
  interactive?: boolean;
  /** 气泡自动淡出时长（ms，默认 4500） */
  durationMs?: number;
  /** 是否为用户在主界面主动点击“试看特效/试看提醒”触发的预览 */
  isPreview?: boolean;
  ts: number;
}

/** 应用版本更新检查偏好配置 */
export interface UpdateConfig {
  /** 启动时自动检查 GitHub 新版本（默认开启，12 小时冷却不频繁打扰） */
  autoCheck: boolean;
  /** 用户点击「忽略此版本」后记录的版本号（如 "1.0.2"） */
  ignoredVersion: string;
}

/** GitHub Release 新版本元数据 */
export interface UpdateReleaseInfo {
  version: string;
  tagName: string;
  name: string;
  notes: string;
  publishedAt: string;
  htmlUrl: string;
  /** 适配当前 macOS 架构的 .dmg 安装包信息（无 DMG 资产时为 null） */
  dmgAsset: {
    name: string;
    downloadUrl: string;
    size: number;
  } | null;
}

/** 更新检查阶段状态 */
export type UpdateCheckState = "idle" | "checking" | "available" | "up_to_date" | "error";

/** 应用内 DMG 下载状态 */
export type UpdateDownloadState = "idle" | "downloading" | "downloaded" | "error" | "cancelled";

/** 全局更新检查与下载实时快照 */
export interface UpdateStatusSnapshot {
  currentVersion: string;
  checkState: UpdateCheckState;
  lastCheckedAt: number | null;
  error?: string;
  release: UpdateReleaseInfo | null;
  /** 是否存在比当前版本更新且未被忽略的新版本 */
  hasUpdate: boolean;
  /** 最新版本是否已被用户忽略 */
  isIgnored: boolean;
  download: {
    state: UpdateDownloadState;
    receivedBytes: number;
    totalBytes: number;
    percent: number;
    filePath?: string;
    error?: string;
  };
}

/** 诊断日志级别 */
export type DiagnosticLevel = "INFO" | "WARN" | "ERROR";

/** 运行健康监测与诊断日志摘要 */
export interface DiagnosticsSummary {
  logFilePath: string;
  logDisplayPath: string;
  logSizeBytes: number;
  uptimeSeconds: number;
  rssMb: number;
  stallCount: number;
  maxLagMs: number;
  warnCount: number;
  errorCount: number;
  lastError?: string;
  recentLines: string[];
}

/** 同步至 Antigravity 宿主时的首页（Home）壁纸策略 */
export type HostHomeWallpaperMode = "follow" | "starlight" | "none";

/** 同步至 Antigravity 宿主时的输入框与卡片质感预设（基于 /theme 协议 card / cardBorder token） */
export type HostComposerStyle = "tinted" | "classic" | "frosted";

/** 桌宠外观同步至 Antigravity 宿主联名主题插件的配置 */
export interface HostThemeSyncConfig {
  /** 总开关：是否生成并热更新 ~/.gemini/config/plugins/antigravity-pet-theme/（默认关闭） */
  enabled: boolean;
  /** 是否同步桌宠当前主题强调色（经 WCAG 对比度自动校正） */
  syncAccent: boolean;
  /** 首页（Home）壁纸策略：follow=跟随桌宠皮肤/壁纸 / starlight=联名像素星轨 / none=无壁纸 */
  homeWallpaperMode: HostHomeWallpaperMode;
  /** 输入框与消息卡片质感预设 */
  composerStyle: HostComposerStyle;
  /** 是否同步对话区（Chat）微透底纹壁纸（默认关闭） */
  syncChatWallpaper: boolean;
  /** 对话区壁纸不透明度（0.04 ~ 0.25，默认 0.10） */
  chatWallpaperOpacity: number;
}

/** Antigravity 联名主题插件同步状态 */
export interface HostThemeSyncStatus {
  installed: boolean;
  pluginDir: string;
  pluginDisplayDir: string;
  presetLabel: string;
  lastSyncedAt: number | null;
  activeHomeWallpaper: string;
  /** 实际写入浅色主题的 Accent 色值（#rrggbb） */
  syncedLightAccent?: string;
  /** 实际写入深色主题的 Accent 色值（#rrggbb） */
  syncedDarkAccent?: string;
  error?: string;
}

/** 全局持久化配置（~/.antigravity-pet/config.json） */
export interface AppConfig {
  version: number;
  desktopPet: DesktopPetConfig;
  promptMascot: PromptMascotConfig;
  metrics: MetricsDisplayConfig;
  approval: ToolApprovalConfig;
  growth: GrowthConfig;
  wellness: WellnessConfig;
  reminders: RemindersConfig;
  ui: UiConfig;
  themeSync: HostThemeSyncConfig;
  update: UpdateConfig;
  /** 按邮箱独立记忆的账号名称与套餐微调映射（键为小写邮箱） */
  accountOverrides?: Record<string, AccountProfileOverride>;
}

/** 单个会话的实时状态快照 */
export interface SessionSnapshot {
  conversationId: string;
  client: HostClientType;
  state: PetStateName;
  effectiveState: PetStateName;
  event: string;
  toolName?: string;
  toolDetail?: string;
  /** 真实会话标题（来自 transcript 首条请求或最近用户输入摘要） */
  title?: string;
  /** 会话所属角色类型（主 / 子 / 蜂） */
  agentRole?: AgentRoleType;
  /** 会话角色展示标签（主 / 子1 / 蜂1） */
  agentLabel?: string;
  /** 所属根会话 ID */
  rootConversationId?: string;
  project?: string;
  cwd?: string;
  modelName?: string;
  transcriptPath?: string;
  lastUserInput?: string;
  error?: string;
  /** 最近一次 PreInvocation 时间戳（ms，单次唤醒起点，用于首字响应与生成速率） */
  invocationStartedAt?: number;
  /** 本轮用户请求的总体开始时间戳（ms，跨后台任务异步唤醒持续累计至 fullyIdle） */
  turnStartedAt?: number;
  /** 上一次 Stop 时是否仍有后台任务/子代理在运行（fullyIdle === false） */
  hasBackgroundTasks?: boolean;
  /** 最近一次首次响应耗时（ms，从 PreInvocation 到首个工具/响应落盘） */
  firstResponseMs?: number;
  /** 最近一轮总耗时（ms，含后台长任务等待与续跑） */
  lastTurnDurationMs?: number;
  /** 最近一轮端到端平均生成速率（tok/s） */
  lastTokensPerSec?: number;
  /** 本会话累计 Token 用量 */
  tokens?: SessionTokenSummary;
  updatedAt: number;
}

/** 会话 Token 用量统计 */
export interface SessionTokenSummary {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitRate: number;
  turns: number;
  model?: string;
}

/** 单项配额窗口数据（来自 agy usage --json） */
export interface QuotaWindowItem {
  group: string;
  label: string;
  remainingPercent: number;
  resetAt?: string;
}

/** 全局配额与用量汇总快照 */
export interface MetricsSnapshot {
  quota: {
    items: QuotaWindowItem[];
    /** 来自 agy usage --json 的已解锁模型列表（用于官方订阅状态判定） */
    unlockedModels?: string[];
    updatedAt: number | null;
    loading: boolean;
    error: string | null;
  };
  today: {
    date: string;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    turns: number;
  };
  currentSession: {
    conversationId: string | null;
    model: string | null;
    tokens: SessionTokenSummary | null;
    /** 当前上下文窗口已占用 Token（最新一轮 input + cacheRead） */
    contextUsedTokens: number | null;
    /** 当前模型上下文窗口上限（读取自本地 pricing_catalog.json 的 limit.context） */
    contextLimitTokens: number | null;
    /** 当前上下文占用百分比（0-100，精确到 0.1） */
    contextUsagePercent: number | null;
    firstResponseMs: number | null;
    lastTurnDurationMs: number | null;
    lastTokensPerSec: number | null;
  };
}

/** 推送给宠物窗口的实时状态载荷 */
export interface PetStatePayload {
  state: PetStateName;
  detailText: string;
  toolName?: string;
  conversationId?: string;
  client: HostClientType;
  hostFrontmost: boolean;
  lowQuota: boolean;
  updatedAt: number;
}

/** 待确认卡片中的结构化问题项（含选项预览） */
export interface AttentionQuestionItem {
  question: string;
  options: string[];
  multiSelect?: boolean;
}

/** 桌宠工具审批决策结果 */
export type AttentionDecision = "allow" | "deny" | "ask";

/** 待确认请求提醒载荷（支持「提问预览」与「工具审批」双模式） */
export interface PendingAttentionPayload {
  id: string;
  /** question = 提问/选择预览（需切回宿主提交）；approval = PreToolUse 工具审批（可直接点允许/拒绝） */
  mode: "question" | "approval";
  conversationId: string;
  client: HostClientType;
  project: string;
  toolName: string;
  summary: string;
  questions?: string[];
  /** 结构化提问与选项列表（用于 ask_question 选项预览） */
  questionItems?: AttentionQuestionItem[];
  /** 工具审批时的命令/文件路径预览 */
  commandPreview?: string;
  /** 工具审批时的工作目录 */
  cwd?: string;
  /** 工具审批截止时间戳（ms，用于倒计时展示） */
  expiresAt?: number;
  /** 是否为配置页触发的本地演示预览 */
  isPreview?: boolean;
  ts: number;
}

/** Swift 原生窗口追踪器上报的单帧数据 */
export interface HostWindowFrame {
  bundleId: string;
  client: HostClientType;
  frontmost: boolean;
  visible: boolean;
  minimized: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Swift 追踪器整体状态快照 */
export interface TrackerSnapshot {
  accessibilityGranted: boolean;
  frontmostBundleId: string;
  windows: HostWindowFrame[];
}

/** Hooks 与环境自检状态 */
export interface EnvironmentStatus {
  hooksPath: string;
  hooksInstalled: boolean;
  hooksValid: boolean;
  hookScriptPath: string;
  agyCliPath: string | null;
  agyCliExists: boolean;
  accessibilityGranted: boolean;
  trackerRunning: boolean;
  userPetsDir: string;
  codexPetsDir: string;
}

/** 快捷派发任务请求 */
export interface DispatchTaskRequest {
  prompt: string;
  projectId?: string;
  cwd?: string;
  model?: string;
}

/** 本机 Antigravity 工程选项（来自 ~/.gemini/config/projects/*.json） */
export interface LocalProjectItem {
  id: string;
  name: string;
  path: string;
  updatedAt: number;
}

/** 官方模型选项（来自 ~/.gemini/bin/agy models） */
export interface AvailableModelItem {
  id: string;
  name: string;
}

/** 快捷派发任务结果 */
export interface DispatchTaskResult {
  ok: boolean;
  pid?: number;
  message: string;
}

/** Agent 角色类型：主代理 / 子代理 / 蜂群成员 */
export type AgentRoleType = "main" | "sub" | "swarm";

/** 单次模型调用明细记录（供「调用明细」面板展示） */
export interface CallHistoryEntry {
  id: string;
  conversationId: string;
  /** 归属根会话 ID（用于将主/子/蜂归入同一会话连线组） */
  rootConversationId: string;
  /** 步骤序号（如 #53） */
  stepIndex: number;
  /** Agent 角色类型（main=主 / sub=子 / swarm=蜂） */
  agentRole: AgentRoleType;
  /** 展示徽章文案（如 主 / 子1 / 蜂1） */
  agentLabel: string;
  /** 所属项目名 */
  project: string;
  timestamp: number;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitRate: number;
  /** 首阶段响应耗时（ms，Hook 实测；历史补扫无法获取时为 null） */
  firstResponseMs: number | null;
  /** 本轮总耗时（ms） */
  durationMs: number | null;
  /** 请求级生成速度（tok/s） */
  tokensPerSec: number | null;
  /** 基于本地 pricing_catalog.json 计算的预估美元费用；无匹配单价时为 null */
  costUsd: number | null;
  source: "hook" | "transcript";
}

/** 统计时间窗口类型 */
export type StatsWindowKey = "today" | "1d" | "7d" | "14d" | "30d" | "all";

/** 排行榜通用条目（适用于模型排行 / 项目排行 / 会话排行） */
export interface UsageRankRow {
  key: string;
  label: string;
  subLabel?: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  calls: number;
  cacheHitRate: number;
  avgSpeed: number | null;
  avgLatencyMs: number | null;
  costUsd: number;
  sharePercent: number;
}

/** 趋势曲线单点数据（按小时或按天） */
export interface TrendPoint {
  key: string;
  label: string;
  fullLabel: string;
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  calls: number;
}

/** 独立统计面板汇总快照 */
export interface UsageStatsSnapshot {
  window: StatsWindowKey;
  rangeLabel: string;
  usdToCny: number | null;
  totals: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    totalTokens: number;
    calls: number;
    cacheHitRate: number;
    avgSpeed: number | null;
    avgLatencyMs: number | null;
    costUsd: number;
  };
  trendGranularity: "hour" | "day";
  trendPoints: TrendPoint[];
  peakPoint: TrendPoint | null;
  models: UsageRankRow[];
  projects: UsageRankRow[];
  sessions: UsageRankRow[];
  scannedFiles: number;
  reusedFiles: number;
  updatedAt: number;
}
