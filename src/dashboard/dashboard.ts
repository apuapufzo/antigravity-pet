/**
 * 应用主界面（Dashboard）控制器
 * 负责 5 个导航页的双向配置绑定、双宠 LIVE 实时预览、配额与用量看板、活跃会话列表及 Hooks/权限一键管理。
 */

import { SpriteAnimator } from "../shared/animator";
import { getBridge, installRendererErrorReporter } from "../shared/bridge";
import {
  adaptAccentForTheme,
  CURATED_ACCENTS,
  extractPaletteFromImageUrl,
  hexToRgba,
  PRESET_PALETTES,
} from "./color-extract";
import { closeAllCustomSelects, CustomSelect } from "./custom-select";
import { initBrandEasterEgg } from "./easter-egg";
import { closeAllPixelPickers, PixelDatePicker, PixelTimePicker } from "./pixel-pickers";
import { initUpdateUi, type UpdateUiController } from "./update-ui";
import type {
  AccountProfile,
  AgentRoleType,
  AppConfig,
  BackgroundPresetId,
  CallHistoryEntry,
  CompanionGrowthSnapshot,
  DiagnosticsSummary,
  DoubleClickAction,
  EnvironmentStatus,
  HostAnchorOffset,
  HostComposerStyle,
  HostHomeWallpaperMode,
  HostScope,
  HostThemeSyncStatus,
  MetricsSnapshot,
  PetLibraryItem,
  PetStateName,
  PetStatePayload,
  ReminderRepeat,
  ScheduledReminder,
  SessionSnapshot,
  StatsWindowKey,
  ThemeMode,
  TrendPoint,
  UiConfig,
  UiStyleMode,
  UsageRankRow,
  UsageStatsSnapshot,
  WellnessQuietRange,
  WellnessReminderMode,
  WellnessTopic,
} from "../shared/protocol";
import { STATE_COLORS, STATE_LABELS } from "../shared/tool-labels";

const bridge = getBridge();
installRendererErrorReporter("dashboard");

let config: AppConfig | null = null;
let library: PetLibraryItem[] = [];
let dpAnimator: SpriteAnimator | null = null;
let pmAnimator: SpriteAnimator | null = null;
let dpLoadedId = "";
let pmLoadedId = "";
let petGridLibrarySig = "";
let simulatedState: PetStateName = "idle";
let persistTimer: number | null = null;
let themeSyncStatusRefreshTimer: number | null = null;
let activeAnchorClient: "antigravity" | "antigravity-ide" = "antigravity";

let selDpHostScope: CustomSelect;
let selDblClick: CustomSelect;
let selBubbleSec: CustomSelect;
let selIdleFade: CustomSelect;
let selHostScope: CustomSelect;
let selAnchorClient: CustomSelect;
let selAnchorPreset: CustomSelect;
let selPollMin: CustomSelect;
let selMetricsSec: CustomSelect;
let selCallsLimit: CustomSelect;
let selStatsSec: CustomSelect;
let selApprovalTimeout: CustomSelect;
let selWellnessMode: CustomSelect;
let selWellnessInterval: CustomSelect;
let selReminderRepeat: CustomSelect;
let selTsHomeMode: CustomSelect;
let selTsComposerStyle: CustomSelect;
let remDatePicker: PixelDatePicker;
let remTimePicker: PixelTimePicker;
let quietRangePickers: PixelTimePicker[] = [];
let scheduledReminders: ScheduledReminder[] = [];
let activeReminderFilter: "upcoming" | "history" = "upcoming";
let editingReminderId: string | null = null;
let reminderRepeatValue: ReminderRepeat = "none";
let updateUi: UpdateUiController | null = null;

let activeTab = "desktop-pet";
let activeStatsWindow: StatsWindowKey = "1d";
let activeCallsRoleFilter: "all" | AgentRoleType = "all";
let activeSessionsScope: "active" | "all" = "active";
let activeRankTab: "models" | "projects" | "sessions" = "models";
let activeRankSort: "tokens" | "cost" | "speed" | "calls" = "tokens";
let latestMetrics: MetricsSnapshot | null = null;
let latestGrowth: CompanionGrowthSnapshot | null = null;
let latestCalls: CallHistoryEntry[] = [];
let latestSessions: SessionSnapshot[] = [];
let latestPetState: PetStatePayload | null = null;
let latestStats: UsageStatsSnapshot | null = null;
let statsAutoTimer: number | null = null;
let trendPointCoords: Array<{ x: number; y: number; point: TrendPoint }> = [];
let hoveredTrendIdx = -1;
/** DOM 增量更新签名缓存（避免高频推送销毁节点导致点击无响应） */
let lastQuotaFilterKey: string | null = null;
let lastQuotaListHtml: string | null = null;
let lastCallsRenderSig: string | null = null;
let lastSessionsRenderSig: string | null = null;
/** 窗口隐藏期间的延迟渲染脏标记，恢复可见时一次性同步 */
let pendingConfigSync = false;
let pendingMetricsRender = false;
let pendingGrowthRender = false;
let pendingCallsRender = false;
let pendingSessionsRender = false;
let pendingStateRender = false;

/** 会话轨道连线调色板（最新会话为高亮蓝，历史相邻会话以中性灰/紫/绿/琥珀交替区分） */
const SESSION_RAIL_COLORS = ["#3b82f6", "#94a3b8", "#6366f1", "#10b981", "#f59e0b"];

/** 可供状态模拟器预览的状态清单 */
const SIM_STATES: Array<{ state: PetStateName; label: string }> = [
  { state: "idle", label: "空闲" },
  { state: "thinking", label: "思考" },
  { state: "reading", label: "读代码" },
  { state: "coding", label: "写代码" },
  { state: "command", label: "跑命令" },
  { state: "needs_input", label: "待确认" },
  { state: "ready", label: "已完成" },
  { state: "blocked", label: "出错" },
  { state: "happy", label: "摸头" },
  { state: "sleep", label: "休眠" },
];

/**
 * 更新单个滑块的已填充轨道百分比（驱动自定义液态玻璃滑块的渐变进度条）。
 * @param input 目标 range 输入框
 * @returns 无返回值
 */
function updateRangeTrackFill(input: HTMLInputElement): void {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const val = Number(input.value || 0);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--range-pct", `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
}

/**
 * 同步页面内全部滑块的已填充进度条样式。
 * @returns 无返回值
 */
function syncAllRangeTracks(): void {
  document.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(updateRangeTrackFill);
}

/**
 * 快捷获取 DOM 元素。
 * @param id 元素 ID
 * @returns 强类型元素
 */
function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少预期 DOM 节点: #${id}`);
  return el as T;
}

/**
 * 格式化紧凑 Token 数字。
 * @param n Token 总数
 * @returns 人类可读字符串
 */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** 系统暗色主题媒体查询监听 */
const darkMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

/** 当前壁纸提取出的候选色板 */
let extractedPalette: string[] = PRESET_PALETTES.default.palette;
let lastExtractedBgKey = "";

/** 主题中文标签映射 */
const THEME_LABELS: Record<ThemeMode, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

/**
 * 渲染精选主题色与背景智能提取色板圆点。
 * @param activeHex 当前激活的主题强调色
 * @returns 无返回值
 */
function renderAccentSwatches(activeHex: string): void {
  const normActive = activeHex.toLowerCase();
  const curatedWrap = byId<HTMLDivElement>("ui-curated-swatches");
  curatedWrap.innerHTML = CURATED_ACCENTS.map(
    (c) =>
      `<button type="button" class="accent-swatch${c.hex.toLowerCase() === normActive ? " active" : ""}" data-hex="${c.hex}" title="${c.name} (${c.hex})" style="background:${c.hex}"></button>`,
  ).join("");

  const extWrap = byId<HTMLDivElement>("ui-extracted-swatches");
  extWrap.innerHTML = extractedPalette
    .map(
      (hex) =>
        `<button type="button" class="accent-swatch${hex.toLowerCase() === normActive ? " active" : ""}" data-hex="${hex}" title="提取色 ${hex}" style="background:${hex}"></button>`,
    )
    .join("");
}

/**
 * 按当前背景提取或匹配候选色板，并在开启「自动取色」时同步更新主题强调色。
 * @param ui 当前外观配置
 * @param applyFirst 是否立即将提取到的主色写入 accentColor
 * @returns Promise<void>
 */
async function refreshExtractedPalette(ui: UiConfig, applyFirst: boolean): Promise<void> {
  const bgKey =
    ui.bgPreset === "custom" && ui.customBg?.fileUrl
      ? `custom:${ui.customBg.fileUrl}`
      : `preset:${ui.bgPreset}`;

  if (bgKey !== lastExtractedBgKey || applyFirst) {
    lastExtractedBgKey = bgKey;
    if (ui.bgPreset === "custom" && ui.customBg?.fileUrl) {
      extractedPalette = await extractPaletteFromImageUrl(ui.customBg.fileUrl);
    } else {
      const presetKey = ui.bgPreset === "custom" ? "default" : ui.bgPreset;
      extractedPalette = PRESET_PALETTES[presetKey].palette;
    }
  }

  if (applyFirst && extractedPalette[0] && config) {
    config.ui.accentColor = extractedPalette[0];
    applyDashboardAppearance(config.ui);
    void persistConfig();
    return;
  }
  renderAccentSwatches(ui.accentColor || "#5b7cfa");
}

/**
 * 将完整外观配置（明暗主题、强调色、面板透明度、背景皮肤/图片、焦点位置与模糊度）应用到主界面。
 * @param ui 外观配置对象
 * @returns 无返回值
 */
function applyDashboardAppearance(ui: UiConfig): void {
  const mode = ui.theme ?? "system";
  const effective = mode === "system" ? (darkMediaQuery.matches ? "dark" : "light") : mode;
  const isDark = effective === "dark";
  const root = document.documentElement;

  root.dataset.theme = effective;
  const uiStyle: UiStyleMode = ui.uiStyle === "pixel" ? "pixel" : "glass";
  root.dataset.uiStyle = uiStyle;
  const hasCustomOrSkinBg =
    (ui.bgPreset === "custom" && Boolean(ui.customBg?.fileUrl)) ||
    (Boolean(ui.bgPreset) && ui.bgPreset !== "default" && ui.bgPreset !== "custom");
  root.dataset.hasBg = hasCustomOrSkinBg ? "true" : "false";
  const baseAccent = ui.accentColor || "#5b7cfa";
  const adaptedAccent = adaptAccentForTheme(baseAccent, isDark);
  root.style.setProperty("--accent", adaptedAccent);
  root.style.setProperty("--accent-soft", hexToRgba(adaptedAccent, isDark ? 0.22 : 0.14));
  root.style.setProperty("--accent-glow", hexToRgba(adaptedAccent, isDark ? 0.36 : 0.28));
  const panelAlpha = ui.panelOpacity ?? 0.84;
  const glassTint = ui.windowOpacity ?? 1;
  // 降低「主界面液态玻璃浓淡度」时联动降低底色与卡片不透明度，真正透出 macOS HUD 液态磨砂光影，同时文字保持 100% 清晰
  const effectiveBgAlpha = Math.max(0, Math.min(1, Math.pow(glassTint, 1.35)));
  const effectivePanelAlpha = Math.max(
    0.16,
    Math.min(panelAlpha, 0.18 + glassTint * 0.82),
  );
  const effectiveSidebarAlpha = Math.max(
    0.14,
    Math.min(panelAlpha, 0.14 + glassTint * 0.86),
  );
  root.style.setProperty("--panel-alpha", String(panelAlpha));
  root.style.setProperty("--effective-panel-alpha", effectivePanelAlpha.toFixed(3));
  root.style.setProperty("--effective-sidebar-alpha", effectiveSidebarAlpha.toFixed(3));
  root.style.setProperty("--bg-tint-alpha", effectiveBgAlpha.toFixed(3));

  // 背景层渲染（预设皮肤 vs 自定义图片）
  const bgLayer = byId<HTMLDivElement>("app-bg-layer");
  bgLayer.className = "app-bg-layer";
  if (ui.bgPreset === "custom" && ui.customBg?.fileUrl) {
    bgLayer.style.background = "";
    bgLayer.style.backgroundImage = `url("${ui.customBg.fileUrl}")`;
    bgLayer.style.backgroundSize = "cover";
    bgLayer.style.backgroundPosition = `${ui.bgPosX ?? 50}% ${ui.bgPosY ?? 50}%`;
  } else {
    bgLayer.style.backgroundImage = "";
    bgLayer.style.background = "";
    if (ui.bgPreset && ui.bgPreset !== "default" && ui.bgPreset !== "custom") {
      bgLayer.classList.add(`bg-preset-${ui.bgPreset}`);
    }
    bgLayer.style.backgroundPosition = `${ui.bgPosX ?? 50}% ${ui.bgPosY ?? 50}%`;
  }
  bgLayer.style.filter = (ui.bgBlur ?? 0) > 0 ? `blur(${ui.bgBlur}px)` : "none";

  // 同步设置页控件与侧栏徽标
  byId<HTMLSpanElement>("sidebar-theme-label").textContent = THEME_LABELS[mode];
  document.querySelectorAll<HTMLButtonElement>("#theme-mode-group .theme-mode-card").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === mode);
  });
  document.querySelectorAll<HTMLButtonElement>("#ui-style-group .ui-style-card").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.uiStyle === uiStyle);
  });
  byId<HTMLInputElement>("ui-auto-accent").checked = ui.autoAccentFromBg !== false;
  const safePickerHex = /^#[0-9a-f]{6}$/i.test(baseAccent) ? baseAccent : "#5b7cfa";
  byId<HTMLInputElement>("ui-accent-picker").value = safePickerHex;
  byId<HTMLSpanElement>("ui-accent-hex").textContent = baseAccent.toLowerCase();
  renderAccentSwatches(baseAccent);

  // 背景卡片选中态与自定义壁纸卡片
  const customCard = byId<HTMLDivElement>("ui-custom-bg-card");
  if (ui.customBg?.fileUrl) {
    customCard.style.display = "flex";
    byId<HTMLDivElement>("ui-custom-bg-thumb").style.backgroundImage = `url("${ui.customBg.fileUrl}")`;
    byId<HTMLDivElement>("ui-custom-bg-name").textContent = ui.customBg.name || "自定义壁纸";
    const dimText =
      ui.customBg.width && ui.customBg.height
        ? `${ui.customBg.width} × ${ui.customBg.height} · 本地图片`
        : "本地图片";
    byId<HTMLSpanElement>("ui-custom-bg-meta").textContent = dimText;
  } else {
    customCard.style.display = "none";
  }

  document.querySelectorAll<HTMLDivElement>("#ui-bg-grid .bg-card").forEach((card) => {
    card.classList.toggle("selected", card.dataset.bg === ui.bgPreset);
  });

  byId<HTMLInputElement>("ui-bg-x").value = String(ui.bgPosX ?? 50);
  byId<HTMLSpanElement>("ui-bg-x-val").textContent = `${Math.round(ui.bgPosX ?? 50)}%`;
  byId<HTMLInputElement>("ui-bg-y").value = String(ui.bgPosY ?? 50);
  byId<HTMLSpanElement>("ui-bg-y-val").textContent = `${Math.round(ui.bgPosY ?? 50)}%`;
  byId<HTMLInputElement>("ui-panel-opacity").value = String(ui.panelOpacity ?? 0.84);
  byId<HTMLSpanElement>("ui-panel-opacity-val").textContent = `${Math.round((ui.panelOpacity ?? 0.84) * 100)}%`;
  byId<HTMLInputElement>("ui-win-opacity").value = String(ui.windowOpacity ?? 1);
  byId<HTMLSpanElement>("ui-win-opacity-val").textContent = `${Math.round((ui.windowOpacity ?? 1) * 100)}%`;
  byId<HTMLInputElement>("ui-bg-blur").value = String(ui.bgBlur ?? 0);
  byId<HTMLSpanElement>("ui-bg-blur-val").textContent = `${Math.round(ui.bgBlur ?? 0)} px`;
  syncAllRangeTracks();

  if (activeTab === "stats" && latestStats) {
    renderStatsTrendChart(latestStats, hoveredTrendIdx);
  }
}

/**
 * 更新单个头像框的文字/图片与 Google 官方订阅圆环样式。
 * @param ringEl 外层圆环元素
 * @param avatarEl 内层头像元素
 * @param profile 当前账号概要
 * @returns 无返回值
 */
function applyAccountAvatar(
  ringEl: HTMLElement,
  avatarEl: HTMLElement,
  profile: AccountProfile | null,
): void {
  ringEl.classList.toggle("subscribed", Boolean(profile?.hasSubscription));
  ringEl.classList.toggle("tier-ultra", profile?.planTier === "ultra");
  if (profile?.avatarUrl) {
    avatarEl.innerHTML = `<img src="${profile.avatarUrl}" alt="${profile.displayName}" />`;
  } else {
    avatarEl.textContent = profile?.initial || "A";
  }
}

let latestAccount: AccountProfile | null = null;
let selectedEditTier: "auto" | "pro" | "ultra" | "free" = "auto";

/**
 * 渲染左下角及配额页右上角的当前 Antigravity 登录账号与订阅套餐信息。
 * @param profile 账号概要（未登录时为 null）
 * @returns 无返回值
 */
function renderAccountProfile(profile: AccountProfile | null): void {
  latestAccount = profile;
  const ringEl = byId<HTMLDivElement>("account-avatar-ring");
  const avatarEl = byId<HTMLDivElement>("account-avatar");
  const nameEl = byId<HTMLDivElement>("account-name");
  const emailEl = byId<HTMLDivElement>("account-email");
  const wrapEl = byId<HTMLDivElement>("sidebar-account");

  const qaNameEl = byId<HTMLElement>("qa-name");
  const qaEmailEl = byId<HTMLDivElement>("qa-email");
  const qaPlanEl = byId<HTMLSpanElement>("qa-plan-badge");
  const editorEmailEl = document.getElementById("qa-editor-email");

  applyAccountAvatar(ringEl, avatarEl, profile);

  if (!profile) {
    nameEl.textContent = "未检测到账号";
    emailEl.textContent = "请先在 Antigravity 登录";
    wrapEl.title = "未检测到本机 Antigravity 登录账号";
    qaNameEl.textContent = "未检测到账号";
    qaEmailEl.textContent = "请先在 Antigravity 登录";
    qaPlanEl.textContent = "未登录";
    qaPlanEl.className = "plan-badge";
    qaPlanEl.title = "";
    if (editorEmailEl) editorEmailEl.textContent = "未检测到登录邮箱";
    closeAccountEditor();
    return;
  }

  nameEl.textContent = profile.displayName;
  emailEl.textContent = profile.email;
  wrapEl.title = `${profile.displayName} (${profile.email}) · ${profile.planLabel}（点击编辑显示名与套餐）`;

  qaNameEl.textContent = profile.displayName;
  qaEmailEl.textContent = profile.email;
  qaPlanEl.textContent = profile.planLabel;
  qaPlanEl.className = `plan-badge${profile.hasSubscription ? " subscribed" : ""}${profile.planTier === "ultra" ? " tier-ultra" : ""}`;
  qaPlanEl.title = profile.planHint || profile.planLabel;
  if (editorEmailEl) editorEmailEl.textContent = profile.email;
}

/**
 * 收起左下角账号卡片的悬浮微调弹窗。
 * @returns 无返回值
 */
function closeAccountEditor(): void {
  const editor = document.getElementById("qa-editor");
  const accCard = document.getElementById("sidebar-account");
  if (editor) editor.hidden = true;
  if (accCard) accCard.classList.remove("editing");
}

/**
 * 同步账号微调面板中套餐档位按钮的激活态。
 * @param tier 目标档位
 * @returns 无返回值
 */
function syncAccountEditorTier(tier: "auto" | "pro" | "ultra" | "free"): void {
  selectedEditTier = tier;
  document.querySelectorAll<HTMLButtonElement>(".qa-tier-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tier === tier);
  });
}

/**
 * 将官方配额分组名转换为简洁中文/常用简称。
 * @param group 原始分组名（如 Gemini Models / Claude and GPT models）
 * @returns 展示用简称
 */
function formatQuotaGroupLabel(group: string): string {
  if (/gemini/i.test(group)) return "Gemini";
  if (/claude|gpt/i.test(group)) return "Claude / GPT";
  return group.replace(/\s+models$/i, "").trim() || group;
}

/**
 * 将官方英文配额窗口标签转换为简洁中文（5h 配额 / 周配额等）。
 * @param label 原始窗口名（如 Five Hour Limit Remaining / Weekly Limit Remaining）
 * @returns 简洁中文窗口名
 */
function formatQuotaWindowLabel(label: string): string {
  if (/five\s*hour|5\s*h/i.test(label)) return "5h 配额";
  if (/week/i.test(label)) return "周配额";
  if (/day|24\s*h|daily/i.test(label)) return "日配额";
  if (/month/i.test(label)) return "月配额";
  return label.replace(/\s*limit\s*remaining/i, "").trim() || label;
}

/**
 * 切换侧边栏激活的 Tab 页。
 * @param tab 目标 Tab 名称
 * @returns 无返回值
 */
function switchTab(tab: string): void {
  closeAllCustomSelects();
  closeAllPixelPickers();
  closeAccountEditor();
  activeTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  byId<HTMLButtonElement>("btn-sidebar-settings").classList.toggle("active", tab === "settings");
  document.querySelectorAll<HTMLElement>(".tab-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `tab-${tab}`);
  });
  // 非对应预览页时暂停预览 Canvas 动画，彻底释放 GPU
  if (tab === "desktop-pet") dpAnimator?.resume();
  else dpAnimator?.pause();
  if (tab === "prompt-mascot") pmAnimator?.resume();
  else pmAnimator?.pause();

  if (tab === "metrics" && latestMetrics) {
    renderMetrics(latestMetrics);
  }
  if (tab === "reminders") {
    void bridge.listReminders().then((list) => renderRemindersList(list));
  }
  if (tab === "sessions") {
    void bridge.listSessions().then((list) => renderSessions(list));
  }
  if (tab === "setup") {
    void refreshEnvStatus();
  }
  if (tab === "calls") {
    void loadRecentCalls();
  }
  if (tab === "stats") {
    void loadUsageStats(false);
    restartStatsAutoRefresh();
  } else {
    stopStatsAutoRefresh();
  }
  if (tab === "settings") {
    void refreshDiagnosticsPanel();
    void refreshThemeSyncStatus();
  }
}

/**
 * 保存当前内存中的 config 到主进程。
 * @returns Promise<void>
 */
async function persistConfig(): Promise<void> {
  if (!config) return;
  config = await bridge.saveConfig(config);
  syncFormFromConfig();
  if (activeTab === "desktop-pet" || activeTab === "prompt-mascot") {
    void refreshPreviews();
  }
  if (activeTab === "settings" && config.themeSync?.enabled) {
    if (themeSyncStatusRefreshTimer !== null) {
      window.clearTimeout(themeSyncStatusRefreshTimer);
    }
    themeSyncStatusRefreshTimer = window.setTimeout(() => {
      themeSyncStatusRefreshTimer = null;
      void refreshThemeSyncStatus();
    }, 520);
  }
}

/**
 * 滑块拖动时的防抖保存（60ms 合并一次 IPC 写入，避免拖动时高频刷盘与重建窗口）。
 * @returns 无返回值
 */
function schedulePersistConfig(): void {
  syncFormFromConfig();
  if (!document.hidden && (activeTab === "desktop-pet" || activeTab === "prompt-mascot")) {
    void refreshPreviews();
  }
  if (persistTimer) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    void persistConfig();
  }, 60);
}

/**
 * 绘制单个宠物缩略图（截取第 0 行第 0 帧）到卡片 canvas。
 * @param canvas 目标小画布
 * @param item 宠物库条目
 * @returns 无返回值
 */
function renderPetThumbnail(canvas: HTMLCanvasElement, item: PetLibraryItem): void {
  const [fw, fh] = item.manifest.frame;
  canvas.width = fw;
  canvas.height = fh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = new Image();
  img.onload = () => {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, fw, fh);
    ctx.drawImage(img, 0, 0, fw, fh, 0, 0, fw, fh);
  };
  img.src = item.sheetUrl;
}

/**
 * 渲染桌面宠或输入框吉祥物的角色选择网格。
 * @param containerId 容器 ID
 * @param selectedId 当前选中的宠物 ID
 * @param onSelect 选中回调
 * @returns 无返回值
 */
function renderPetGrid(
  containerId: string,
  selectedId: string,
  onSelect: (petId: string) => void,
  forceRebuild = false,
): void {
  const wrap = byId<HTMLDivElement>(containerId);
  const existingCards = wrap.querySelectorAll<HTMLDivElement>(".pet-card");
  if (!forceRebuild && existingCards.length === library.length && existingCards.length > 0) {
    existingCards.forEach((card) => {
      card.classList.toggle("selected", card.dataset.petId === selectedId);
    });
    return;
  }

  wrap.innerHTML = "";
  for (const item of library) {
    const card = document.createElement("div");
    card.className = `pet-card${item.id === selectedId ? " selected" : ""}`;
    card.dataset.petId = item.id;
    if (item.isMini) {
      const badge = document.createElement("span");
      badge.className = "pet-card-tag";
      badge.textContent = "MINI";
      card.appendChild(badge);
    } else if (item.source !== "builtin") {
      const badge = document.createElement("span");
      badge.className = "pet-card-tag";
      badge.textContent = item.source === "codex" ? "CODEX" : "USER";
      card.appendChild(badge);
    }
    const thumb = document.createElement("canvas");
    thumb.className = "pet-thumb";
    renderPetThumbnail(thumb, item);
    const name = document.createElement("div");
    name.className = "pet-card-name";
    name.textContent = item.displayName;
    card.appendChild(thumb);
    card.appendChild(name);
    card.addEventListener("click", () => onSelect(item.id));
    wrap.appendChild(card);
  }
}

let lastQuietRangesSig = "";

/**
 * 渲染健康关怀的多组自定义免打扰时段行（支持逐行修改时间与删除，缓存签名避免打断正在编辑的时间控件）。
 * @param ranges 免打扰时段数组
 * @returns 无返回值
 */
function renderQuietRangesList(ranges: WellnessQuietRange[]): void {
  const listEl = byId<HTMLDivElement>("wl-quiet-list");
  const addBtn = byId<HTMLButtonElement>("btn-wl-add-quiet");
  const hintEl = byId<HTMLSpanElement>("wl-quiet-count-hint");
  const safeRanges = Array.isArray(ranges) ? ranges : [];

  addBtn.disabled = safeRanges.length >= 6;
  hintEl.textContent = `已配置 ${safeRanges.length} / 6 组时段`;

  const sig = safeRanges.map((r) => `${r.start}-${r.end}`).join("|");
  if (sig === lastQuietRangesSig && listEl.childElementCount > 0) {
    return;
  }
  lastQuietRangesSig = sig;
  for (const p of quietRangePickers) p.destroy();
  quietRangePickers = [];
  listEl.innerHTML = "";

  if (safeRanges.length === 0) {
    const empty = document.createElement("div");
    empty.className = "wl-quiet-empty";
    empty.textContent = "暂无免打扰时段，点击下方「+ 添加免打扰时段」新增";
    listEl.appendChild(empty);
    return;
  }

  safeRanges.forEach((range, idx) => {
    const row = document.createElement("div");
    row.className = "wellness-quiet-item";

    const startSlot = document.createElement("div");
    startSlot.className = "wl-quiet-picker";

    const sep = document.createElement("span");
    sep.className = "wl-time-sep";
    sep.textContent = "至";

    const endSlot = document.createElement("div");
    endSlot.className = "wl-quiet-picker";

    const tag = document.createElement("span");
    tag.className = "wl-quiet-tag";

    let startVal = range.start || "22:00";
    let endVal = range.end || "08:30";
    const updateTag = (): void => {
      tag.textContent = startVal > endVal ? "跨午夜" : "日间";
    };
    updateTag();

    const commitRowChange = (): void => {
      if (!config) return;
      const next = (config.wellness.quietRanges ?? []).map((r, i) =>
        i === idx ? { start: startVal, end: endVal } : { ...r },
      );
      config.wellness.quietRanges = next;
      updateTag();
      lastQuietRangesSig = next.map((r) => `${r.start}-${r.end}`).join("|");
      void persistConfig();
    };

    const startPicker = new PixelTimePicker({
      container: startSlot,
      value: startVal,
      compact: true,
      onChange: (val) => {
        startVal = val;
        commitRowChange();
      },
    });
    const endPicker = new PixelTimePicker({
      container: endSlot,
      value: endVal,
      compact: true,
      onChange: (val) => {
        endVal = val;
        commitRowChange();
      },
    });
    quietRangePickers.push(startPicker, endPicker);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "wl-quiet-del";
    delBtn.title = "删除该免打扰时段";
    delBtn.textContent = "×";
    delBtn.addEventListener("click", () => {
      if (!config) return;
      const next = (config.wellness.quietRanges ?? []).filter((_, i) => i !== idx);
      config.wellness.quietRanges = next;
      lastQuietRangesSig = "";
      renderQuietRangesList(next);
      void persistConfig();
    });

    row.appendChild(startSlot);
    row.appendChild(sep);
    row.appendChild(endSlot);
    row.appendChild(tag);
    row.appendChild(delBtn);
    listEl.appendChild(row);
  });
}

/**
 * 根据健康关怀触发模式同步下方时长控件的标题与说明文案，避免「智能连续专注感知」下产生歧义。
 * @param mode 当前触发模式（focus | interval）
 * @returns 无返回值
 */
function syncWellnessIntervalCopy(mode: WellnessReminderMode): void {
  const labelEl = byId<HTMLLabelElement>("wl-interval-label");
  const hintEl = byId<HTMLParagraphElement>("wl-interval-hint");
  if (mode === "focus") {
    labelEl.textContent = "连续专注阈值";
    hintEl.textContent = "连续专注满该时长后在任务间隙提醒，离席超 10 分钟自动归零";
  } else {
    labelEl.textContent = "提醒间隔";
    hintEl.textContent = "未离席或锁屏时，按此固定周期提醒一次";
  }
}

/**
 * 将内存 config 同步渲染到所有表单控件与标签值。
 * @returns 无返回值
 */
function syncFormFromConfig(): void {
  if (!config) return;
  const dp = config.desktopPet;
  const pm = config.promptMascot;
  const mc = config.metrics;

  // 桌面宠物表单
  byId<HTMLInputElement>("dp-visible").checked = dp.visible;
  byId<HTMLInputElement>("dp-top").checked = dp.alwaysOnTop;
  byId<HTMLInputElement>("dp-all-spaces").checked = dp.visibleOnAllWorkspaces;
  byId<HTMLInputElement>("dp-bubble").checked = dp.bubbleEnabled;
  byId<HTMLInputElement>("dp-tool-detail").checked = dp.showToolDetail;
  byId<HTMLInputElement>("dp-hover-card").checked = dp.hoverCardEnabled;
  const gr = config.growth;
  byId<HTMLInputElement>("dp-growth-enabled").checked = gr?.enabled !== false;
  byId<HTMLInputElement>("dp-persona-bubbles").checked = gr?.personaBubblesEnabled !== false;

  // 健康关怀与免打扰时段配置
  const wl = config.wellness;
  if (wl) {
    byId<HTMLInputElement>("wl-enabled").checked = wl.enabled !== false;
    byId<HTMLDivElement>("wl-sub-panel").classList.toggle("disabled", !wl.enabled);
    selWellnessMode.setValue(wl.mode);
    selWellnessInterval.setValue(String(wl.intervalMinutes));
    syncWellnessIntervalCopy(wl.mode);
    const topicSet = new Set(wl.topics ?? []);
    document.querySelectorAll<HTMLInputElement>(".wl-topic-cb").forEach((cb) => {
      cb.checked = topicSet.has(cb.value as WellnessTopic);
    });
    byId<HTMLInputElement>("wl-sys-idle").checked = wl.systemIdleTracking !== false;
    byId<HTMLInputElement>("wl-low-batt").checked = wl.lowBatteryAlertEnabled !== false;
    byId<HTMLInputElement>("wl-thermal").checked = wl.thermalAlertEnabled !== false;
    byId<HTMLInputElement>("wl-quiet-enabled").checked = Boolean(wl.quietHoursEnabled);
    byId<HTMLDivElement>("wl-quiet-box").classList.toggle("disabled", !wl.quietHoursEnabled);
    renderQuietRangesList(wl.quietRanges ?? []);
    const msgEl = byId<HTMLInputElement>("wl-custom-msg");
    if (document.activeElement !== msgEl) {
      msgEl.value = wl.customMessages || "";
    }
  }
  byId<HTMLInputElement>("rem-sound-enabled").checked = config.reminders?.soundEnabled !== false;
  selDpHostScope.setValue(dp.hostScope ?? "both");
  selDblClick.setValue(dp.doubleClickAction);
  selBubbleSec.setValue(String(dp.bubbleSeconds));
  selIdleFade.setValue(String(dp.idleFadeSeconds));
  byId<HTMLSpanElement>("dp-idle-val").textContent =
    dp.idleFadeSeconds === 0
      ? "关闭"
      : dp.idleFadeSeconds >= 60 && dp.idleFadeSeconds % 60 === 0
        ? `${dp.idleFadeSeconds / 60} 分钟`
        : `${dp.idleFadeSeconds} 秒`;

  byId<HTMLInputElement>("dp-scale").value = String(dp.scale);
  byId<HTMLSpanElement>("dp-scale-val").textContent = `${Math.round(dp.scale * 100)}%`;
  byId<HTMLInputElement>("dp-opacity").value = String(dp.opacity);
  byId<HTMLSpanElement>("dp-opacity-val").textContent = `${Math.round(dp.opacity * 100)}%`;
  byId<HTMLInputElement>("dp-sleep-opacity").value = String(dp.sleepOpacity);
  byId<HTMLSpanElement>("dp-sleep-opacity-val").textContent = `${Math.round(dp.sleepOpacity * 100)}%`;

  // 输入框吉祥物表单
  byId<HTMLInputElement>("pm-visible").checked = pm.visible;
  selHostScope.setValue(pm.hostScope);
  byId<HTMLInputElement>("pm-force-top").checked = pm.forceAlwaysOnTop;
  byId<HTMLInputElement>("pm-bubble").checked = pm.bubbleEnabled;
  byId<HTMLInputElement>("pm-tool-detail").checked = pm.showToolDetail;
  byId<HTMLInputElement>("pm-hover-card").checked = pm.hoverCardEnabled;
  selAnchorClient.setValue(activeAnchorClient);

  const anchor = pm.anchors[activeAnchorClient];
  selAnchorPreset.setValue(anchor.preset);
  byId<HTMLInputElement>("pm-offset-x").value = String(anchor.offsetX);
  byId<HTMLSpanElement>("pm-ox-val").textContent = `${anchor.offsetX} px`;
  byId<HTMLInputElement>("pm-offset-y").value = String(anchor.offsetY);
  byId<HTMLSpanElement>("pm-oy-val").textContent = `${anchor.offsetY} px`;

  byId<HTMLInputElement>("pm-scale").value = String(pm.scale);
  byId<HTMLSpanElement>("pm-scale-val").textContent = `${Math.round(pm.scale * 100)}%`;
  byId<HTMLInputElement>("pm-opacity").value = String(pm.opacity);
  byId<HTMLSpanElement>("pm-opacity-val").textContent = `${Math.round(pm.opacity * 100)}%`;

  // 指标配置
  byId<HTMLInputElement>("mc-quota").checked = mc.showQuotaInHover;
  byId<HTMLInputElement>("mc-context").checked = mc.showContextInHover !== false;
  byId<HTMLInputElement>("mc-tokens").checked = mc.showTokensInHover;
  byId<HTMLInputElement>("mc-speed").checked = mc.showSpeedInHover;
  byId<HTMLInputElement>("mc-latency").checked = mc.showLatencyInHover;
  byId<HTMLInputElement>("mc-model").checked = mc.showModelInHover;
  const mcGrowthEl = byId<HTMLInputElement>("mc-growth-hover");
  mcGrowthEl.checked = config.growth?.showInHoverCard !== false;
  mcGrowthEl.disabled = config.growth?.enabled === false;
  byId<HTMLInputElement>("mc-tray").checked = mc.showMetricsInTray;
  selMetricsSec.setValue(String(mc.metricsRefreshSeconds));
  selCallsLimit.setValue(String(mc.recentCallsLimit));
  selPollMin.setValue(String(mc.pollIntervalMinutes));
  selStatsSec.setValue(String(mc.statsRefreshSeconds));
  byId<HTMLSpanElement>("rc-limit-tag").textContent = `最近 ${mc.recentCallsLimit} 次`;
  byId<HTMLInputElement>("mc-low-threshold").value = String(mc.lowQuotaThreshold);
  byId<HTMLSpanElement>("mc-low-val").textContent = `${mc.lowQuotaThreshold}%`;
  if (activeTab === "stats") {
    restartStatsAutoRefresh();
  }

  // 待确认与工具审批配置
  const ap = config.approval;
  byId<HTMLInputElement>("ap-question-popup").checked = ap.questionPopupEnabled !== false;
  byId<HTMLInputElement>("ap-enabled").checked = ap.enabled;
  byId<HTMLDivElement>("ap-sub-panel").classList.toggle("disabled", !ap.enabled);
  selApprovalTimeout.setValue(String(ap.timeoutSeconds));
  const toolSet = new Set(ap.tools.map((t) => t.toLowerCase()));
  document.querySelectorAll<HTMLInputElement>(".ap-tool-cb").forEach((cb) => {
    cb.checked = toolSet.has(cb.value.toLowerCase());
    cb.disabled = !ap.enabled;
  });

  // 主界面外观与背景设置
  applyDashboardAppearance(config.ui);
  void refreshExtractedPalette(config.ui, false);
  syncThemeSyncForm();
  updateUi?.syncAutoCheckToggle(config.update?.autoCheck !== false);

  // 宠物选角网格（仅在宠物库变动时重建缩略图，平时只切换 selected 类避免反复解码大图）
  const nextSig = library.map((p) => p.id).join(",");
  const needRebuildGrid = nextSig !== petGridLibrarySig;
  petGridLibrarySig = nextSig;

  renderPetGrid(
    "dp-pet-grid",
    dp.pet,
    (id) => {
      if (!config) return;
      config.desktopPet.pet = id;
      void persistConfig();
    },
    needRebuildGrid,
  );
  renderPetGrid(
    "pm-pet-grid",
    pm.pet,
    (id) => {
      if (!config) return;
      config.promptMascot.pet = id;
      void persistConfig();
    },
    needRebuildGrid,
  );

  // 预览元数据
  const dpItem = library.find((p) => p.id === dp.pet);
  byId<HTMLElement>("dp-meta-pet").textContent = dpItem?.displayName ?? dp.pet;
  byId<HTMLElement>("dp-meta-size").textContent = `${Math.round(dp.scale * 100)}% / ${Math.round(dp.opacity * 100)}%`;
  byId<HTMLElement>("dp-meta-top").textContent = dp.alwaysOnTop
    ? dp.visibleOnAllWorkspaces
      ? "始终置顶 + 全屏可见"
      : "始终置顶"
    : "普通层级";

  const pmItem = library.find((p) => p.id === pm.pet);
  byId<HTMLElement>("pm-meta-pet").textContent = pmItem?.displayName ?? pm.pet;
  const scopeLabel: Record<HostScope, string> = {
    both: "Antigravity + IDE",
    antigravity: "仅 Antigravity.app",
    "antigravity-ide": "仅 IDE.app",
  };
  byId<HTMLElement>("pm-meta-scope").textContent = scopeLabel[pm.hostScope];
  byId<HTMLElement>("pm-meta-offset").textContent = `${anchor.preset} (${anchor.offsetX}, ${anchor.offsetY})`;
  syncAllRangeTracks();
  if (latestGrowth) {
    renderGrowth(latestGrowth);
  }
}

/**
 * 渲染桌面宠与输入框吉祥物预览区中的轻量伴侣成长条与习惯称号。
 * @param snap CompanionGrowthSnapshot
 * @returns 无返回值
 */
function renderGrowth(snap: CompanionGrowthSnapshot): void {
  latestGrowth = snap;
  const enabled = config?.growth?.enabled !== false;
  const prefixes: Array<"dp" | "pm"> = ["dp", "pm"];
  const levelEarned = Math.max(0, snap.xp - snap.currentLevelXp);
  const levelSpan = Math.max(1, snap.nextLevelXp - snap.currentLevelXp);
  const remaining = Math.max(0, snap.nextLevelXp - snap.xp);
  const pctText = `${snap.progressPercent.toFixed(1)}%`;
  const xpText = `本级 ${levelEarned.toLocaleString()} / ${levelSpan.toLocaleString()} XP`;
  const xpTitle = `累计总经验：${snap.xp.toLocaleString()} / ${snap.nextLevelXp.toLocaleString()} XP`;
  const nextText = `距 Lv.${snap.level + 1} 差 ${remaining.toLocaleString()}`;

  for (const p of prefixes) {
    const card = byId<HTMLDivElement>(`${p}-growth-card`);
    card.hidden = !enabled;
    if (!enabled) continue;
    byId<HTMLSpanElement>(`${p}-growth-lv`).textContent = `Lv.${snap.level}`;
    const titleEl = byId<HTMLSpanElement>(`${p}-growth-title`);
    titleEl.textContent = snap.title;
    titleEl.title = snap.titleReason;
    byId<HTMLSpanElement>(`${p}-growth-pct`).textContent = pctText;
    const xpEl = byId<HTMLSpanElement>(`${p}-growth-xp`);
    xpEl.textContent = xpText;
    xpEl.title = xpTitle;
    byId<HTMLSpanElement>(`${p}-growth-next`).textContent = nextText;
    byId<HTMLDivElement>(`${p}-growth-fill`).style.width = `${Math.min(100, snap.progressPercent)}%`;
    byId<HTMLDivElement>(`${p}-growth-sub`).textContent = snap.titleReason;
  }
}

/**
 * 刷新桌面宠与输入框吉祥物的 LIVE 预览画布。
 * @returns Promise<void>
 */
async function refreshPreviews(): Promise<void> {
  if (!config || library.length === 0) return;
  if (document.hidden) {
    dpAnimator?.pause();
    pmAnimator?.pause();
    return;
  }

  const dpCanvas = byId<HTMLCanvasElement>("dp-preview-canvas");
  const dpItem = library.find((p) => p.id === config!.desktopPet.pet) ?? library[0];
  if (dpItem) {
    const previewScale = Math.min(0.75, Math.max(0.4, config.desktopPet.scale * 0.72));
    if (!dpAnimator) {
      dpAnimator = new SpriteAnimator(dpCanvas, previewScale);
    }
    if (dpLoadedId !== dpItem.id) {
      dpLoadedId = dpItem.id;
      await dpAnimator.load(dpItem.manifest, dpItem.sheetUrl);
    } else {
      dpAnimator.applyScale(previewScale);
    }
    dpAnimator.setState(simulatedState, false);
    const effOp =
      simulatedState === "sleep"
        ? config.desktopPet.opacity * config.desktopPet.sleepOpacity
        : config.desktopPet.opacity;
    dpCanvas.style.opacity = String(effOp);
  }

  const pmCanvas = byId<HTMLCanvasElement>("pm-preview-canvas");
  const pmItem = library.find((p) => p.id === config!.promptMascot.pet) ?? library[0];
  if (pmItem) {
    const scale = Math.min(0.85, Math.max(0.35, config.promptMascot.scale));
    if (!pmAnimator) {
      pmAnimator = new SpriteAnimator(pmCanvas, scale);
    }
    if (pmLoadedId !== pmItem.id) {
      pmLoadedId = pmItem.id;
      await pmAnimator.load(pmItem.manifest, pmItem.sheetUrl);
    } else {
      pmAnimator.applyScale(scale);
    }
    pmAnimator.setState(simulatedState, false);
    pmCanvas.style.opacity = String(config.promptMascot.opacity);
    if (activeTab !== "prompt-mascot") pmAnimator.pause();
  }
  if (activeTab !== "desktop-pet") dpAnimator?.pause();
}

/**
 * 初始化预览状态模拟器按钮组。
 * @returns 无返回值
 */
function renderSimBar(): void {
  const bar = byId<HTMLDivElement>("dp-sim-bar");
  bar.innerHTML = "";
  for (const s of SIM_STATES) {
    const btn = document.createElement("button");
    btn.className = `sim-chip${s.state === simulatedState ? " active" : ""}`;
    btn.textContent = s.label;
    btn.addEventListener("click", () => {
      simulatedState = s.state;
      byId<HTMLSpanElement>("dp-pb-dot").style.background = STATE_COLORS[s.state];
      byId<HTMLSpanElement>("dp-pb-text").textContent = STATE_LABELS[s.state];
      renderSimBar();
      void refreshPreviews();
    });
    bar.appendChild(btn);
  }
}

/**
 * 计算距离配额重置时间的紧凑中文倒计时（如 1h40m / 2d3h）。
 * @param resetAt ISO 时间字符串
 * @returns 倒计时文本；无效或已过时返回空串或“即将重置”
 */
function formatResetCountdown(resetAt?: string): string {
  if (!resetAt) return "";
  const ts = Date.parse(resetAt);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.ceil((ts - Date.now()) / 60000);
  if (diffMin <= 0) return "即将重置";
  if (diffMin < 60) return `${diffMin}m 后`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 24) {
    return mins > 0 ? `${hours}h${mins}m 后` : `${hours}h 后`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d${remH}h 后` : `${days}d 后`;
}

/**
 * 渲染监控与指标页（配额进度条 + 用量/耗时/速率统计）。
 * @param snap MetricsSnapshot
 * @returns 无返回值
 */
function renderMetrics(snap: MetricsSnapshot): void {
  latestMetrics = snap;
  const quotaWrap = byId<HTMLDivElement>("quota-list");
  const filterWrap = byId<HTMLDivElement>("quota-group-filters");
  const updEl = byId<HTMLSpanElement>("quota-updated-at");

  if (snap.quota.loading) {
    updEl.textContent = "刷新中…";
  } else if (snap.quota.updatedAt) {
    updEl.textContent = `更新于 ${new Date(snap.quota.updatedAt).toLocaleTimeString("zh-CN")}`;
  } else {
    updEl.textContent = "尚未拉取";
  }

  // 渲染每个配额分组的独立显示勾选框（分组未变化时仅原地同步 checked，禁止重建 DOM 吞掉点击事件）
  const uniqueGroups = Array.from(new Set(snap.quota.items.map((item) => item.group)));
  const hiddenSet = new Set(config?.metrics.hiddenQuotaGroups ?? []);
  const filterKey = uniqueGroups.join("|");
  if (filterKey !== lastQuotaFilterKey) {
    lastQuotaFilterKey = filterKey;
    filterWrap.innerHTML = "";
    for (const group of uniqueGroups) {
      const label = document.createElement("label");
      label.className = "quota-filter-chip";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.dataset.group = group;
      cb.checked = !hiddenSet.has(group);
      cb.addEventListener("change", () => {
        if (!config) return;
        const nextHidden = new Set(config.metrics.hiddenQuotaGroups ?? []);
        if (cb.checked) {
          nextHidden.delete(group);
        } else {
          nextHidden.add(group);
        }
        config.metrics.hiddenQuotaGroups = Array.from(nextHidden);
        void persistConfig();
        if (latestMetrics) renderMetrics(latestMetrics);
      });
      const text = document.createElement("span");
      text.textContent = formatQuotaGroupLabel(group);
      text.title = group;
      label.appendChild(cb);
      label.appendChild(text);
      filterWrap.appendChild(label);
    }
  } else {
    filterWrap.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((cb) => {
      const grp = cb.dataset.group;
      if (grp) {
        const expected = !hiddenSet.has(grp);
        if (cb.checked !== expected) cb.checked = expected;
      }
    });
  }

  const visibleItems = snap.quota.items.filter((item) => !hiddenSet.has(item.group));
  let nextQuotaHtml: string;
  if (visibleItems.length > 0) {
    nextQuotaHtml = visibleItems
      .map((item) => {
        const cls =
          item.remainingPercent <= 15 ? "danger" : item.remainingPercent <= 40 ? "warn" : "";
        const countdown = formatResetCountdown(item.resetAt);
        const resetLabel = item.resetAt
          ? `重置时间：${new Date(item.resetAt).toLocaleString("zh-CN")}${countdown ? `（${countdown}）` : ""}`
          : "重置时间：—";
        const groupLabel = formatQuotaGroupLabel(item.group);
        const winLabel = formatQuotaWindowLabel(item.label);
        return `
          <div class="quota-item">
            <div class="quota-top">
              <span>${groupLabel} · ${winLabel}</span>
              <span>剩余 ${item.remainingPercent}%</span>
            </div>
            <div class="quota-track"><div class="quota-fill ${cls}" style="width:${item.remainingPercent}%"></div></div>
            <div class="quota-reset">${resetLabel}</div>
          </div>
        `;
      })
      .join("");
  } else if (snap.quota.items.length > 0) {
    nextQuotaHtml = `<p class="empty-hint">已取消勾选全部配额分组，可在上方重新勾选展示。</p>`;
  } else {
    nextQuotaHtml = `<p class="empty-hint">${snap.quota.error || (snap.quota.loading ? "正在查询 ~/.gemini/bin/agy usage…" : "暂无配额数据")}</p>`;
  }
  if (nextQuotaHtml !== lastQuotaListHtml) {
    lastQuotaListHtml = nextQuotaHtml;
    quotaWrap.innerHTML = nextQuotaHtml;
  }

  const cs = snap.currentSession;
  byId<HTMLSpanElement>("m-current-model").textContent = cs.model || "未捕获模型";
  const ctxTextEl = byId<HTMLElement>("m-context-text");
  const ctxFillEl = byId<HTMLDivElement>("m-context-fill");
  if (cs.contextUsedTokens != null && cs.contextUsedTokens > 0) {
    if (cs.contextLimitTokens && cs.contextUsagePercent != null) {
      ctxTextEl.textContent = `${fmtTokens(cs.contextUsedTokens)} / ${fmtTokens(cs.contextLimitTokens)} (${cs.contextUsagePercent.toFixed(1)}%)`;
      ctxFillEl.style.width = `${Math.min(100, cs.contextUsagePercent)}%`;
      ctxFillEl.className = `quota-fill${cs.contextUsagePercent >= 85 ? " danger" : cs.contextUsagePercent >= 60 ? " warn" : ""}`;
    } else {
      ctxTextEl.textContent = fmtTokens(cs.contextUsedTokens);
      ctxFillEl.style.width = "0%";
      ctxFillEl.className = "quota-fill";
    }
  } else {
    ctxTextEl.textContent = "—";
    ctxFillEl.style.width = "0%";
    ctxFillEl.className = "quota-fill";
  }
  byId<HTMLElement>("m-first-resp").textContent =
    cs.firstResponseMs != null ? `${(cs.firstResponseMs / 1000).toFixed(2)} s` : "—";
  byId<HTMLElement>("m-speed").textContent =
    cs.lastTokensPerSec != null ? `${cs.lastTokensPerSec} tok/s` : "—";
  byId<HTMLElement>("m-session-tok").textContent = cs.tokens
    ? fmtTokens(cs.tokens.inputTokens + cs.tokens.cacheReadTokens + cs.tokens.outputTokens)
    : "—";
  byId<HTMLElement>("m-cache-rate").textContent = cs.tokens ? `${cs.tokens.cacheHitRate}%` : "—";
  byId<HTMLElement>("m-today-tok").textContent = fmtTokens(
    snap.today.inputTokens + snap.today.cacheReadTokens + snap.today.outputTokens,
  );
  byId<HTMLElement>("m-today-turns").textContent = `${snap.today.turns} 次`;
}

/**
 * 拆解模型基础名与思考强度标签（如 gemini-4-neon-high -> gemini-4-neon + high）。
 * @param rawModel 原始模型名
 * @returns 基础名与思考强度
 */
function parseModelLabel(rawModel: string): { base: string; effort: string | null } {
  const s = (rawModel || "").trim();
  if (!s) return { base: "未知模型", effort: null };
  const m = s.match(/^(.*?)[-_ ](low|medium|high|xhigh|max|minimal)$/i);
  if (m && m[1]) return { base: m[1].trim(), effort: m[2].toLowerCase() };
  const p = s.match(/^(.*?)\s*\((low|medium|high|xhigh|max)\)\s*$/i);
  if (p && p[1]) return { base: p[1].trim(), effort: p[2].toLowerCase() };
  return { base: s, effort: null };
}

/**
 * 格式化时间戳为 MM-DD HH:mm 单行展示。
 * @param ms 毫秒时间戳
 * @returns 紧凑时间文本
 */
function fmtCallTime(ms: number): string {
  const d = new Date(ms);
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${mo}-${da} ${hh}:${mm}`;
}

/**
 * 格式化美元费用。
 * @param usd 美元金额
 * @returns 字符串
 */
function fmtUsd(usd: number | null): string {
  if (usd == null) return "—";
  if (usd >= 10) return `$${usd.toFixed(2)}`;
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(3)}`;
}

/**
 * 渲染独立「调用明细」浅色液态玻璃数据表（含 主 / 子 / 蜂 角色徽章与会话连线）。
 * @param calls 最近调用明细数组
 * @returns 无返回值
 */
function renderRecentCalls(calls: CallHistoryEntry[]): void {
  latestCalls = calls;
  const tbody = byId<HTMLTableSectionElement>("rc-tbody");
  const filtered =
    activeCallsRoleFilter === "all"
      ? calls
      : calls.filter((c) => c.agentRole === activeCallsRoleFilter);

  const renderSig = `${activeCallsRoleFilter}|${filtered.length}|${filtered
    .map((c) => `${c.id}:${c.timestamp}:${c.tokensPerSec ?? ""}:${c.firstResponseMs ?? ""}:${c.outputTokens}`)
    .join(";")}`;
  if (renderSig === lastCallsRenderSig) return;
  lastCallsRenderSig = renderSig;

  if (!filtered || filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="rc-empty">当前筛选条件下暂无调用记录</td></tr>`;
    return;
  }

  // 为不同的根会话分配连线色
  const rootColorMap = new Map<string, string>();
  let colorCursor = 0;

  tbody.innerHTML = filtered
    .map((c, idx) => {
      if (!rootColorMap.has(c.rootConversationId)) {
        rootColorMap.set(
          c.rootConversationId,
          SESSION_RAIL_COLORS[colorCursor % SESSION_RAIL_COLORS.length],
        );
        colorCursor += 1;
      }
      const railColor = rootColorMap.get(c.rootConversationId)!;
      const samePrev = idx > 0 && filtered[idx - 1].rootConversationId === c.rootConversationId;
      const sameNext =
        idx + 1 < filtered.length && filtered[idx + 1].rootConversationId === c.rootConversationId;
      const railPosCls =
        !samePrev && !sameNext
          ? "rail-single"
          : !samePrev && sameNext
            ? "rail-start"
            : samePrev && sameNext
              ? "rail-mid"
              : "rail-end";
      const isBranch = c.agentRole !== "main";
      const roleCls =
        c.agentRole === "swarm"
          ? "role-swarm"
          : c.agentRole === "sub"
            ? "role-sub"
            : "role-main";

      const { base, effort } = parseModelLabel(c.model);
      const effortBadge = effort ? `<span class="rc-effort-badge">${effort}</span>` : "";
      const speedHtml =
        c.tokensPerSec != null
          ? `<span class="rc-speed-val">${c.tokensPerSec.toFixed(1)}</span> <span class="rc-speed-unit">tok/s</span>`
          : `<span class="rc-muted">—</span>`;
      const ttftHtml =
        c.firstResponseMs != null
          ? `${(c.firstResponseMs / 1000).toFixed(1)}s`
          : `<span class="rc-muted">—</span>`;
      const ctxTotal = c.inputTokens + c.cacheReadTokens;
      const ctxHtml = `${fmtTokens(ctxTotal)} / ${fmtTokens(c.outputTokens)}`;
      const cacheCls =
        c.cacheHitRate >= 90
          ? "rc-cache-high"
          : c.cacheHitRate >= 70
            ? "rc-cache-good"
            : c.cacheHitRate >= 40
              ? "rc-cache-mid"
              : "rc-cache-low";
      const cacheHtml =
        ctxTotal > 0
          ? `<span class="${cacheCls}">${c.cacheHitRate.toFixed(1)}%</span>`
          : `<span class="rc-muted">—</span>`;
      const costHtml =
        c.costUsd != null ? fmtUsd(c.costUsd) : `<span class="rc-muted">—</span>`;

      const tipParts = [
        `角色：${c.agentLabel}（步骤 #${c.stepIndex}）· 项目：${c.project}`,
        `模型：${c.model}`,
        `新输入：${c.inputTokens.toLocaleString()} | 缓存读取：${c.cacheReadTokens.toLocaleString()} | 输出：${c.outputTokens.toLocaleString()}`,
        c.durationMs != null ? `总耗时：${(c.durationMs / 1000).toFixed(2)}s` : "总耗时：—",
        c.firstResponseMs != null ? `首阶段响应：${(c.firstResponseMs / 1000).toFixed(2)}s` : "首阶段响应：—（历史日志无起点）",
        `来源：${c.source === "hook" ? "Hook 实时采集" : "本地 transcript 增量补扫"}`,
      ];
      const safeTip = tipParts.join("&#10;").replace(/"/g, "&quot;");

      return `
        <tr title="${safeTip}">
          <td class="col-step">
            <span class="step-rail ${railPosCls}${isBranch ? " rail-branch" : ""}" style="--rail-color:${railColor}">${isBranch ? '<span class="step-rail-tick"></span>' : ""}</span>
            <span class="role-pill ${roleCls}">${c.agentLabel}</span>
            <span class="step-num">#${c.stepIndex}</span>
          </td>
          <td class="col-time">${fmtCallTime(c.timestamp)}</td>
          <td class="col-model">${base}${effortBadge}</td>
          <td class="col-speed">${speedHtml}</td>
          <td class="col-ttft">${ttftHtml}</td>
          <td class="col-ctx">${ctxHtml}</td>
          <td class="col-cache">${cacheHtml}</td>
          <td class="col-cost">${costHtml}</td>
        </tr>
      `;
    })
    .join("");
}

/**
 * 异步加载最近调用列表。
 * @returns Promise<void>
 */
async function loadRecentCalls(): Promise<void> {
  const limit = config?.metrics.recentCallsLimit ?? 50;
  const calls = await bridge.getRecentCalls(limit);
  renderRecentCalls(calls);
}

/**
 * 绘制平滑面积折线趋势图（浅色液态玻璃蓝渐变，支持悬停竖线与高亮圆点）。
 * @param snap UsageStatsSnapshot
 * @param highlightIdx 当前悬停点索引（-1 表示无悬停）
 * @returns 无返回值
 */
function renderStatsTrendChart(snap: UsageStatsSnapshot, highlightIdx = -1): void {
  const canvas = byId<HTMLCanvasElement>("stats-trend-canvas");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(360, Math.round(rect.width || 680));
  const cssH = Math.max(190, Math.round(rect.height || 220));
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const padL = 50;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;

  const pts = snap.trendPoints;
  const maxVal = Math.max(1, ...pts.map((p) => p.totalTokens));

  // 水平网格线与 Y 轴刻度
  ctx.strokeStyle = "rgba(28, 31, 46, 0.08)";
  ctx.lineWidth = 1;
  const isDark = document.documentElement.dataset.theme === "dark";
  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(28, 31, 46, 0.08)";
  ctx.lineWidth = 1;
  ctx.fillStyle = isDark ? "#9aa5be" : "#646b7d";
  ctx.font = '10px "SF Mono", monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const ratio = i / 4;
    const y = padT + plotH * (1 - ratio);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillText(fmtTokens(Math.round(maxVal * ratio)), padL - 6, y);
  }

  // 计算各点像素坐标
  const coords = pts.map((p, idx) => {
    const x = pts.length <= 1 ? padL + plotW / 2 : padL + (plotW * idx) / (pts.length - 1);
    const y = padT + plotH - (p.totalTokens / maxVal) * plotH;
    return { x, y, point: p };
  });
  trendPointCoords = coords;

  if (coords.length > 0) {
    // 构造平滑贝塞尔路径
    const drawCurve = () => {
      ctx.moveTo(coords[0].x, coords[0].y);
      for (let i = 0; i < coords.length - 1; i++) {
        const cur = coords[i];
        const next = coords[i + 1];
        const midX = (cur.x + next.x) / 2;
        ctx.bezierCurveTo(midX, cur.y, midX, next.y, next.x, next.y);
      }
    };

    // 渐变填充面积
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, isDark ? "rgba(108, 140, 255, 0.42)" : "rgba(79, 124, 250, 0.34)");
    grad.addColorStop(1, "rgba(79, 124, 250, 0.02)");
    ctx.beginPath();
    drawCurve();
    ctx.lineTo(coords[coords.length - 1].x, padT + plotH);
    ctx.lineTo(coords[0].x, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // 折线描边
    ctx.beginPath();
    drawCurve();
    ctx.strokeStyle = isDark ? "#7c9bff" : "#4b74f5";
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  // X 轴稀疏刻度（约 5 个标签避免重叠）
  const labelStride = Math.max(1, Math.floor((pts.length - 1) / 4));
  ctx.fillStyle = isDark ? "#9aa5be" : "#646b7d";
  ctx.font = '10px "SF Mono", monospace';
  ctx.textBaseline = "top";
  coords.forEach((c, idx) => {
    const isLast = idx === coords.length - 1;
    if (idx % labelStride === 0 || isLast) {
      ctx.textAlign = idx === 0 ? "left" : isLast ? "right" : "center";
      ctx.fillText(c.point.label, c.x, padT + plotH + 8);
    }
  });

  // 悬停竖向参考线与高亮节点
  if (highlightIdx >= 0 && highlightIdx < coords.length) {
    const c = coords[highlightIdx];
    ctx.save();
    ctx.strokeStyle = "rgba(75, 116, 245, 0.45)";
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(c.x, padT);
    ctx.lineTo(c.x, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#4b74f5";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * 渲染当前选中维度（模型 / 项目 / 会话）和排序方式的排行榜。
 * @param snap UsageStatsSnapshot
 * @returns 无返回值
 */
function renderStatsRankList(snap: UsageStatsSnapshot): void {
  byId("rk-tab-models").textContent = `模型排行 (${snap.models.length})`;
  byId("rk-tab-projects").textContent = `项目排行 (${snap.projects.length})`;
  byId("rk-tab-sessions").textContent = `会话排行 (${snap.sessions.length})`;

  const rawList: UsageRankRow[] =
    activeRankTab === "projects"
      ? [...snap.projects]
      : activeRankTab === "sessions"
        ? [...snap.sessions]
        : [...snap.models];

  rawList.sort((a, b) => {
    if (activeRankSort === "cost") return b.costUsd - a.costUsd;
    if (activeRankSort === "speed") return (b.avgSpeed ?? -1) - (a.avgSpeed ?? -1);
    if (activeRankSort === "calls") return b.calls - a.calls;
    return b.totalTokens - a.totalTokens;
  });

  const rankEl = byId<HTMLDivElement>("stats-model-rank");
  if (rawList.length === 0) {
    rankEl.innerHTML = `<p class="empty-hint">该时间窗口内暂无统计数据</p>`;
    return;
  }

  rankEl.innerHTML = rawList
    .map((m) => {
      const denom = Math.max(1, m.totalTokens);
      const inPct = (m.inputTokens / denom) * 100;
      const cachePct = (m.cacheReadTokens / denom) * 100;
      const outPct = (m.outputTokens / denom) * 100;
      const spdText = m.avgSpeed != null ? `均速 ${m.avgSpeed.toFixed(1)} tok/s` : "均速 —";
      const subTag = m.subLabel ? `<span class="hint" style="margin-left:6px;">${m.subLabel}</span>` : "";

      return `
        <div class="rank-row">
          <div class="rank-top">
            <span class="rank-name" title="${m.label}">${m.label}${subTag}</span>
            <div class="rank-right">
              <span class="rank-share-pill">${m.sharePercent.toFixed(1)}%</span>
              <span>${fmtTokens(m.totalTokens)}</span>
              <span class="rank-cost">${fmtUsd(m.costUsd)}</span>
            </div>
          </div>
          <div class="comp-bar-track">
            <div class="comp-seg seg-orange" style="width:${inPct}%"></div>
            <div class="comp-seg seg-blue" style="width:${cachePct}%"></div>
            <div class="comp-seg seg-green" style="width:${outPct}%"></div>
          </div>
          <div class="rank-bottom">
            <div class="rank-breakdown">
              <span><span class="dot-inline dot-orange"></span>输入 ${fmtTokens(m.inputTokens)}</span>
              <span><span class="dot-inline dot-blue"></span>缓存 ${fmtTokens(m.cacheReadTokens)}</span>
              <span><span class="dot-inline dot-green"></span>输出 ${fmtTokens(m.outputTokens)}</span>
            </div>
            <span>调用 ${m.calls} · ${spdText}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

/**
 * 渲染独立「用量统计」面板（总览汇总卡、三色构成条、平滑折线趋势图、三维度排行）。
 * @param snap UsageStatsSnapshot
 * @returns 无返回值
 */
function renderUsageStats(snap: UsageStatsSnapshot): void {
  latestStats = snap;
  const t = snap.totals;
  const grand = Math.max(1, t.totalTokens);
  const inPct = Math.round((t.inputTokens / grand) * 1000) / 10;
  const cachePct = Math.round((t.cacheReadTokens / grand) * 1000) / 10;
  const outPct = Math.round((t.outputTokens / grand) * 1000) / 10;

  byId("stats-range-subtitle").textContent = `${snap.rangeLabel} · 聚合本机全部 Antigravity / IDE 对话与费用`;
  byId("st-total-tok").textContent = fmtTokens(t.totalTokens);
  byId("st-total-calls").textContent = `${t.calls.toLocaleString()} 次`;
  byId("st-cost-usd").textContent = fmtUsd(t.costUsd);
  byId("st-cost-cny").textContent =
    snap.usdToCny && t.costUsd > 0 ? `≈ ¥${Math.round(t.costUsd * snap.usdToCny)}` : "";
  byId("st-cache-rate").textContent = `${t.cacheHitRate.toFixed(1)}%`;
  byId("st-cache-hit-tok").textContent = `命中 ${fmtTokens(t.cacheReadTokens)}`;

  byId("st-input-tok").textContent = fmtTokens(t.inputTokens);
  byId("st-input-pct").textContent = `${inPct.toFixed(1)}%`;
  byId("st-cache-tok").textContent = fmtTokens(t.cacheReadTokens);
  byId("st-cache-pct").textContent = `${cachePct.toFixed(1)}%`;
  byId("st-output-tok").textContent = fmtTokens(t.outputTokens);
  byId("st-output-pct").textContent = `${outPct.toFixed(1)}%`;

  byId("st-bar-input").style.width = `${inPct}%`;
  byId("st-bar-cache").style.width = `${cachePct}%`;
  byId("st-bar-output").style.width = `${outPct}%`;

  const winLabelMap: Record<StatsWindowKey, string> = {
    today: "今天",
    "1d": "1 天",
    "7d": "7 天",
    "14d": "14 天",
    "30d": "30 天",
    all: "全部",
  };
  byId("stats-trend-window-tag").textContent = winLabelMap[snap.window];
  byId("stats-trend-granularity").textContent =
    snap.trendGranularity === "hour"
      ? `按小时 (${snap.trendPoints.length} 点) · 悬停查看`
      : `按天 (${snap.trendPoints.length} 点) · 悬停查看`;

  const peakEl = byId("stats-peak-pill");
  if (snap.peakPoint) {
    peakEl.style.display = "inline-block";
    peakEl.textContent = `峰值 ${snap.peakPoint.fullLabel} · ${fmtTokens(snap.peakPoint.totalTokens)}`;
  } else {
    peakEl.style.display = "none";
  }

  const totalFiles = snap.scannedFiles + snap.reusedFiles;
  byId("stats-scan-meta").textContent =
    `共聚合 ${totalFiles} 个会话日志（增量解析 ${snap.scannedFiles} / 缓存复用 ${snap.reusedFiles}）· 更新于 ${new Date(snap.updatedAt).toLocaleTimeString("zh-CN")}`;

  window.requestAnimationFrame(() => renderStatsTrendChart(snap, hoveredTrendIdx));
  renderStatsRankList(snap);
}

/**
 * 加载统计页数据。
 * @param forceRescan 是否强制全量重扫磁盘
 * @returns Promise<void>
 */
async function loadUsageStats(forceRescan = false): Promise<void> {
  const snap = await bridge.getUsageStats(activeStatsWindow, forceRescan);
  renderUsageStats(snap);
}

/**
 * 停止统计页停留自动刷新定时器。
 * @returns 无返回值
 */
function stopStatsAutoRefresh(): void {
  if (statsAutoTimer) {
    window.clearInterval(statsAutoTimer);
    statsAutoTimer = null;
  }
}

/**
 * 按配置的间隔启动统计页增量自动刷新（仅在停留统计页且间隔 > 0 时运行）。
 * @returns 无返回值
 */
function restartStatsAutoRefresh(): void {
  stopStatsAutoRefresh();
  const sec = config?.metrics.statsRefreshSeconds ?? 60;
  if (document.hidden || activeTab !== "stats" || sec <= 0) return;
  statsAutoTimer = window.setInterval(() => {
    if (!document.hidden && activeTab === "stats") {
      void loadUsageStats(false);
    }
  }, sec * 1000);
}

/** 运行中的子代理在「主会话」视图下保持可见，完成后自动折叠至「全部」 */
const ACTIVE_SUBAGENT_STATES = new Set<PetStateName>([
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
 * 转义 HTML 特殊字符，防止真实会话标题中的尖括号或引号破坏 DOM。
 * @param text 原始文本
 * @returns 安全 HTML 文本
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 渲染活跃会话卡片列表（展示真实会话标题、主/子/蜂角色徽章、工作区标签并默认折叠已结束子代理）。
 * @param sessions 会话快照数组
 * @returns 无返回值
 */
function renderSessions(sessions: SessionSnapshot[]): void {
  latestSessions = sessions;
  const listEl = byId<HTMLDivElement>("session-list");

  const primaryList = sessions.filter((s) => {
    const isSubOrSwarm = s.agentRole === "sub" || s.agentRole === "swarm";
    if (!isSubOrSwarm) return true;
    return ACTIVE_SUBAGENT_STATES.has(s.effectiveState);
  });
  const foldedSubCount = Math.max(0, sessions.length - primaryList.length);
  const sleepingCount = sessions.filter((s) => s.effectiveState === "sleep").length;

  byId("ss-tab-active").textContent = `主会话 (${primaryList.length})`;
  byId("ss-tab-all").textContent = `全部（含子代理 ${sessions.length}）`;
  byId("sessions-filter-hint").textContent =
    activeSessionsScope === "active" && foldedSubCount > 0
      ? `已自动折叠 ${foldedSubCount} 个已结束子代理，切换「全部」可查看`
      : "点击任意卡片可唤起对应宿主窗口";

  const clearBtn = byId<HTMLButtonElement>("btn-clear-sleeping-sessions");
  clearBtn.disabled = sleepingCount === 0;
  clearBtn.textContent = sleepingCount > 0 ? `清理已休眠 (${sleepingCount})` : "清理已休眠";

  const visibleList = activeSessionsScope === "active" ? primaryList : sessions;
  const sig = `${activeSessionsScope}|${visibleList
    .map(
      (s) =>
        `${s.conversationId}:${s.title ?? ""}:${s.agentLabel ?? ""}:${s.effectiveState}:${s.toolDetail ?? ""}:${s.modelName ?? ""}:${s.updatedAt}:${s.tokens?.turns ?? 0}`,
    )
    .join("|")}`;
  if (sig === lastSessionsRenderSig) return;
  lastSessionsRenderSig = sig;

  if (visibleList.length === 0) {
    listEl.innerHTML =
      sessions.length > 0
        ? `<p class="empty-hint">当前暂无活跃主会话，已折叠 ${foldedSubCount} 条历史子代理记录（可切换上方「全部」查看）。</p>`
        : `<p class="empty-hint">暂无实时会话。请先在「接入与说明」页安装 Hooks，随后在 Antigravity 中发起任意对话即可自动同步。</p>`;
    return;
  }
  listEl.innerHTML = "";
  for (const s of visibleList) {
    const card = document.createElement("div");
    card.className = "session-card";
    const tokText = s.tokens
      ? `Token ${fmtTokens(s.tokens.inputTokens + s.tokens.outputTokens)} · 缓存 ${s.tokens.cacheHitRate}%`
      : "暂无用量";
    const timeStr = new Date(s.updatedAt).toLocaleTimeString("zh-CN");
    const roleCls =
      s.agentRole === "swarm"
        ? "role-swarm"
        : s.agentRole === "sub"
          ? "role-sub"
          : "role-main";
    const roleLabel = s.agentLabel || "主";
    const displayTitle = s.title || s.project || `会话 #${s.conversationId.slice(0, 8)}`;
    const shortId = s.conversationId.slice(0, 8);
    card.innerHTML = `
      <div class="session-left">
        <div class="session-title">
          <span class="role-pill ${roleCls}">${escapeHtml(roleLabel)}</span>
          <span class="session-title-text" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</span>
        </div>
        <div class="session-tags">
          <span class="session-project-tag">${escapeHtml(s.project || "Antigravity")}</span>
          <span class="client-tag">${escapeHtml(s.client)}</span>
          <span class="session-id-tag">#${escapeHtml(shortId)}</span>
        </div>
        <div class="session-meta">${escapeHtml(s.toolDetail || STATE_LABELS[s.effectiveState])} · ${escapeHtml(s.modelName || "默认模型")} · ${tokText} · ${timeStr}</div>
      </div>
      <div class="session-state-pill">
        <span class="pb-dot" style="background:${STATE_COLORS[s.effectiveState]}"></span>
        <span>${STATE_LABELS[s.effectiveState]}</span>
      </div>
    `;
    card.addEventListener("click", () => {
      void bridge.activateHost(s.client);
    });
    listEl.appendChild(card);
  }
}

/**
 * 刷新并渲染环境自检与 Hooks 状态。
 * @returns Promise<void>
 */
async function refreshEnvStatus(): Promise<void> {
  const st: EnvironmentStatus = await bridge.getEnvStatus();
  const hooksEl = byId<HTMLDivElement>("env-hooks-status");
  if (st.hooksInstalled && st.hooksValid) {
    hooksEl.className = "status-line ok";
    hooksEl.textContent = `✓ Hooks 已生效（${st.hooksPath}）`;
  } else if (st.hooksInstalled) {
    hooksEl.className = "status-line warn";
    hooksEl.textContent = `⚠ 已发现旧版 Hooks 配置但脚本路径不匹配，请点击「一键安装 / 修复 Hooks」`;
  } else {
    hooksEl.className = "status-line warn";
    hooksEl.textContent = `未安装 Antigravity Hooks，请点击下方按钮一键接入实时状态`;
  }

  const axEl = byId<HTMLDivElement>("env-ax-status");
  if (st.accessibilityGranted) {
    axEl.className = "status-line ok";
    axEl.textContent = `✓ macOS 辅助功能权限已授予 · Swift 窗口追踪助手${st.trackerRunning ? "运行中" : "未启动"}`;
  } else {
    axEl.className = "status-line warn";
    axEl.textContent = `⚠ 未授予辅助功能权限（当前使用基础可见窗口定位）。若系统设置里已开启开关，请先选中 Antigravity Pet 点「-」移除后再重新勾选（重新打包会刷新本地签名哈希）`;
  }

  const cliEl = byId<HTMLDivElement>("env-cli-status");
  if (st.agyCliExists) {
    cliEl.className = "status-line ok";
    cliEl.textContent = `✓ 已检测到官方 agy CLI：${st.agyCliPath}`;
  } else {
    cliEl.className = "status-line warn";
    cliEl.textContent = `⚠ 未检测到 ~/.gemini/bin/agy，配额查询与快捷派发功能将不可用`;
  }
}

/**
 * 同步侧边栏底部的全局实时状态指示。
 * @param payload PetStatePayload
 * @returns 无返回值
 */
function renderSidebarState(payload: PetStatePayload): void {
  byId<HTMLSpanElement>("sidebar-state-dot").style.background =
    STATE_COLORS[payload.state] || "#8e8e93";
  byId<HTMLSpanElement>("sidebar-state-text").textContent =
    payload.detailText || STATE_LABELS[payload.state];
}

/**
 * 初始化主界面全部液态玻璃自定义下拉组件（含时间类自定义输入支持）。
 * @returns 无返回值
 */
function initCustomSelects(): void {
  selDpHostScope = new CustomSelect({
    container: byId("dp-host-scope"),
    options: [
      { value: "both", label: "同时监听 Antigravity.app 与 Antigravity IDE.app" },
      { value: "antigravity", label: "仅监听 Antigravity.app" },
      { value: "antigravity-ide", label: "仅监听 Antigravity IDE.app" },
    ],
    onChange: (val) => {
      if (!config) return;
      config.desktopPet.hostScope = val as HostScope;
      void persistConfig();
    },
  });

  selDblClick = new CustomSelect({
    container: byId("dp-dblclick"),
    options: [
      { value: "dispatch", label: "快捷派发新任务" },
      { value: "host", label: "打开宿主界面" },
      { value: "pet", label: "摸头开心互动" },
    ],
    onChange: (val) => {
      if (!config) return;
      config.desktopPet.doubleClickAction = val as DoubleClickAction;
      void persistConfig();
    },
  });

  selBubbleSec = new CustomSelect({
    container: byId("dp-bubble-sec"),
    options: [
      { value: "3", label: "3 秒" },
      { value: "4", label: "4 秒" },
      { value: "8", label: "8 秒" },
      { value: "0", label: "永不（任务态常驻）" },
    ],
    customNumber: {
      unit: "秒",
      min: 1,
      max: 600,
      placeholder: "自定义秒数",
      formatLabel: (v) => (v === 0 ? "永不（任务态常驻）" : `自定义 ${v} 秒`),
    },
    onChange: (val) => {
      if (!config) return;
      config.desktopPet.bubbleSeconds = Number(val);
      void persistConfig();
    },
  });

  selIdleFade = new CustomSelect({
    container: byId("dp-idle-fade"),
    options: [
      { value: "0", label: "关闭自动休眠" },
      { value: "30", label: "30 秒" },
      { value: "60", label: "60 秒" },
      { value: "180", label: "3 分钟" },
      { value: "300", label: "5 分钟" },
      { value: "600", label: "10 分钟" },
    ],
    customNumber: {
      unit: "秒",
      min: 5,
      max: 86400,
      placeholder: "自定义秒数",
      formatLabel: (v) => (v === 0 ? "关闭自动休眠" : `自定义 ${v} 秒`),
    },
    onChange: (val) => {
      if (!config) return;
      config.desktopPet.idleFadeSeconds = Number(val);
      void persistConfig();
    },
  });

  selHostScope = new CustomSelect({
    container: byId("pm-host-scope"),
    options: [
      { value: "both", label: "同时兼容 Antigravity.app 与 Antigravity IDE.app" },
      { value: "antigravity", label: "仅针对 Antigravity.app" },
      { value: "antigravity-ide", label: "仅针对 Antigravity IDE.app" },
    ],
    onChange: (val) => {
      if (!config) return;
      config.promptMascot.hostScope = val as HostScope;
      void persistConfig();
    },
  });

  selAnchorClient = new CustomSelect({
    container: byId("pm-anchor-client"),
    options: [
      { value: "antigravity", label: "Antigravity.app" },
      { value: "antigravity-ide", label: "Antigravity IDE.app" },
    ],
    onChange: (val) => {
      activeAnchorClient = val as "antigravity" | "antigravity-ide";
      syncFormFromConfig();
    },
  });

  selAnchorPreset = new CustomSelect({
    container: byId("pm-anchor-preset"),
    options: [
      { value: "bottom-center", label: "底部居中（推荐 Antigravity）" },
      { value: "bottom-right", label: "底部右侧（推荐 IDE 侧边栏）" },
      { value: "bottom-left", label: "底部左侧" },
    ],
    onChange: (val) => {
      if (!config) return;
      config.promptMascot.anchors[activeAnchorClient].preset = val as HostAnchorOffset["preset"];
      void persistConfig();
    },
  });

  selMetricsSec = new CustomSelect({
    container: byId("mc-metrics-sec"),
    options: [
      { value: "1", label: "每 1 秒" },
      { value: "2", label: "每 2 秒（推荐）" },
      { value: "5", label: "每 5 秒" },
      { value: "10", label: "每 10 秒" },
    ],
    customNumber: {
      unit: "秒",
      min: 1,
      max: 300,
      placeholder: "自定义秒数",
      formatLabel: (v) => `自定义每 ${v} 秒`,
    },
    onChange: (val) => {
      if (!config) return;
      config.metrics.metricsRefreshSeconds = Number(val);
      void persistConfig();
    },
  });

  selCallsLimit = new CustomSelect({
    container: byId("mc-calls-limit"),
    options: [
      { value: "20", label: "最近 20 次" },
      { value: "50", label: "最近 50 次（推荐）" },
      { value: "100", label: "最近 100 次" },
      { value: "200", label: "最近 200 次" },
    ],
    customNumber: {
      unit: "次",
      min: 5,
      max: 500,
      placeholder: "自定义条数",
      formatLabel: (v) => `最近 ${v} 次`,
    },
    onChange: (val) => {
      if (!config) return;
      config.metrics.recentCallsLimit = Number(val);
      void persistConfig();
    },
  });

  selPollMin = new CustomSelect({
    container: byId("mc-poll-min"),
    options: [
      { value: "2", label: "每 2 分钟" },
      { value: "5", label: "每 5 分钟（推荐）" },
      { value: "10", label: "每 10 分钟" },
      { value: "30", label: "每 30 分钟" },
    ],
    customNumber: {
      unit: "分钟",
      min: 1,
      max: 180,
      placeholder: "自定义分钟",
      formatLabel: (v) => `自定义每 ${v} 分钟`,
    },
    onChange: (val) => {
      if (!config) return;
      config.metrics.pollIntervalMinutes = Number(val);
      void persistConfig();
    },
  });

  selStatsSec = new CustomSelect({
    container: byId("mc-stats-sec"),
    options: [
      { value: "0", label: "仅手动刷新" },
      { value: "30", label: "每 30 秒" },
      { value: "60", label: "每 60 秒（推荐）" },
      { value: "300", label: "每 5 分钟" },
    ],
    customNumber: {
      unit: "秒",
      min: 5,
      max: 3600,
      placeholder: "自定义秒数",
      formatLabel: (v) => (v === 0 ? "仅手动刷新" : `每 ${v} 秒`),
    },
    onChange: (val) => {
      if (!config) return;
      config.metrics.statsRefreshSeconds = Number(val);
      void persistConfig();
    },
  });

  selApprovalTimeout = new CustomSelect({
    container: byId("ap-timeout"),
    options: [
      { value: "30", label: "30 秒" },
      { value: "60", label: "60 秒（推荐）" },
      { value: "120", label: "120 秒" },
    ],
    customNumber: {
      unit: "秒",
      min: 10,
      max: 240,
      placeholder: "自定义秒数",
      formatLabel: (v) => `自定义 ${v} 秒`,
    },
    onChange: (val) => {
      if (!config) return;
      config.approval.timeoutSeconds = Number(val);
      void persistConfig();
    },
  });

  selWellnessMode = new CustomSelect({
    container: byId("wl-mode"),
    options: [
      { value: "focus", label: "智能连续专注感知（推荐）" },
      { value: "interval", label: "固定间隔定时提醒" },
    ],
    onChange: (val) => {
      if (!config) return;
      const nextMode = val as WellnessReminderMode;
      config.wellness.mode = nextMode;
      syncWellnessIntervalCopy(nextMode);
      void persistConfig();
    },
  });

  selWellnessInterval = new CustomSelect({
    container: byId("wl-interval"),
    options: [
      { value: "30", label: "30 分钟" },
      { value: "45", label: "45 分钟（推荐）" },
      { value: "60", label: "60 分钟" },
      { value: "90", label: "90 分钟" },
    ],
    customNumber: {
      unit: "分钟",
      min: 5,
      max: 360,
      placeholder: "自定义分钟",
      formatLabel: (v) => `自定义 ${v} 分钟`,
    },
    onChange: (val) => {
      if (!config) return;
      config.wellness.intervalMinutes = Number(val);
      void persistConfig();
    },
  });

  selReminderRepeat = new CustomSelect({
    container: byId("rem-input-repeat"),
    options: [
      { value: "none", label: "仅一次" },
      { value: "daily", label: "每天" },
      { value: "weekdays", label: "工作日" },
      { value: "weekly", label: "每周" },
    ],
    onChange: (val) => {
      reminderRepeatValue =
        val === "daily" || val === "weekdays" || val === "weekly" ? val : "none";
    },
  });
  selReminderRepeat.setValue("none");

  selTsHomeMode = new CustomSelect({
    container: byId("ts-home-mode"),
    options: [
      { value: "follow", label: "跟随当前皮肤与自定义壁纸（默认皮肤=纯净光晕）" },
      { value: "starlight", label: "固定使用联名像素天际（浅色晴空暖阳 / 深色新月星河）" },
      { value: "none", label: "首页无壁纸（纯色底面 + 仅同步配色与语法高亮）" },
    ],
    onChange: (val) => {
      if (!config) return;
      const mode: HostHomeWallpaperMode =
        val === "starlight" || val === "none" ? val : "follow";
      config.themeSync = {
        ...config.themeSync,
        homeWallpaperMode: mode,
      };
      void persistConfig().then(() => {
        if (config?.themeSync.enabled) {
          window.setTimeout(() => void refreshThemeSyncStatus(), 520);
        }
      });
    },
  });
  selTsHomeMode.setValue("follow");

  selTsComposerStyle = new CustomSelect({
    container: byId("ts-composer-style"),
    options: [
      { value: "tinted", label: "柔和主题染色（淡主题色调底面 + 协调边框，推荐）" },
      { value: "classic", label: "纯净经典（清晰不透明底面 + 柔和淡线）" },
      { value: "frosted", label: "轻透玻璃（微透卡片底色，隐约透出背景与壁纸）" },
    ],
    onChange: (val) => {
      if (!config) return;
      const style: HostComposerStyle =
        val === "classic" || val === "frosted" ? val : "tinted";
      config.themeSync = {
        ...config.themeSync,
        composerStyle: style,
      };
      void persistConfig().then(() => {
        if (config?.themeSync.enabled) {
          window.setTimeout(() => void refreshThemeSyncStatus(), 520);
        }
      });
    },
  });
  selTsComposerStyle.setValue("tinted");

  const initDt = formatDateAndTimeInputs(new Date(Date.now() + 30 * 60_000));
  remDatePicker = new PixelDatePicker({
    container: byId("rem-input-date"),
    value: initDt.dateStr,
    onChange: () => {
      byId<HTMLSpanElement>("rem-form-error").textContent = "";
    },
  });
  remTimePicker = new PixelTimePicker({
    container: byId("rem-input-time"),
    value: initDt.timeStr,
    onChange: () => {
      byId<HTMLSpanElement>("rem-form-error").textContent = "";
    },
  });
}

const REMINDER_REPEAT_LABELS: Record<ReminderRepeat, string> = {
  none: "仅一次",
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
};

/**
 * 将 Date 格式化为 HTML input[type="date"] 与 input[type="time"] 的本地值。
 * @param d 目标日期对象
 * @returns { dateStr, timeStr }
 */
function formatDateAndTimeInputs(d: Date): { dateStr: string; timeStr: string } {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return { dateStr: `${yyyy}-${mm}-${dd}`, timeStr: `${hh}:${min}` };
}

/**
 * 将日期时间输入框设置为默认目标时间（默认当前时间 +30 分钟）。
 * @param targetDate 目标日期对象
 * @returns 无返回值
 */
function setReminderFormDateTime(targetDate: Date): void {
  const { dateStr, timeStr } = formatDateAndTimeInputs(targetDate);
  remDatePicker.setValue(dateStr);
  remTimePicker.setValue(timeStr);
}

/**
 * 重置定时事件新建/编辑表单。
 * @returns 无返回值
 */
function resetReminderForm(): void {
  editingReminderId = null;
  reminderRepeatValue = "none";
  byId<HTMLInputElement>("rem-input-title").value = "";
  byId<HTMLInputElement>("rem-input-note").value = "";
  byId<HTMLSpanElement>("rem-form-error").textContent = "";
  byId<HTMLButtonElement>("btn-rem-cancel-edit").hidden = true;
  byId<HTMLButtonElement>("btn-rem-save").textContent = "+ 添加提醒";
  selReminderRepeat.setValue("none");
  setReminderFormDateTime(new Date(Date.now() + 30 * 60_000));
}

/**
 * 格式化定时提醒的展示时间与相对倒计时文案。
 * @param ts 目标时间戳（ms）
 * @returns { absText, relText, isPast }
 */
function formatReminderTimeDisplay(ts: number): {
  absText: string;
  relText: string;
  isPast: boolean;
} {
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();

  const absText = sameDay
    ? `今天 ${hh}:${min}`
    : isTomorrow
      ? `明天 ${hh}:${min}`
      : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${min}`;

  const diffMs = ts - now.getTime();
  if (diffMs <= 0) {
    return { absText, relText: "已过期", isPast: true };
  }
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) {
    return { absText, relText: `${mins} 分钟后`, isPast: false };
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return {
      absText,
      relText: remMins > 0 ? `${hours} 小时 ${remMins} 分后` : `${hours} 小时后`,
      isPast: false,
    };
  }
  const days = Math.floor(hours / 24);
  return { absText, relText: `${days} 天后`, isPast: false };
}

/**
 * 渲染定时提醒列表（区分「待提醒」与「已完成 / 过期」）。
 * @param items 全量提醒数组
 * @returns 无返回值
 */
function renderRemindersList(items: ScheduledReminder[]): void {
  scheduledReminders = Array.isArray(items) ? items : [];
  const upcoming = scheduledReminders.filter((r) => r.enabled && !r.completed);
  const history = scheduledReminders.filter((r) => !r.enabled || r.completed);

  byId<HTMLSpanElement>("rem-count-upcoming").textContent = String(upcoming.length);
  byId<HTMLSpanElement>("rem-count-history").textContent = String(history.length);
  byId<HTMLButtonElement>("btn-rem-clear-history").hidden =
    activeReminderFilter !== "history" || history.length === 0;

  const listEl = byId<HTMLDivElement>("rem-list");
  listEl.innerHTML = "";
  const visible = activeReminderFilter === "upcoming" ? upcoming : history;

  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "rem-empty";
    empty.textContent =
      activeReminderFilter === "upcoming"
        ? "暂无待提醒事件，在上方输入内容并选择时间即可创建"
        : "暂无已完成或过期的历史提醒";
    listEl.appendChild(empty);
    return;
  }

  for (const item of visible) {
    const isHistory = !item.enabled || item.completed;
    const effectiveTs = item.snoozeAt ?? item.triggerAt;
    const { absText, relText, isPast } = formatReminderTimeDisplay(effectiveTs);

    const row = document.createElement("div");
    row.className = `rem-item${item.completed ? " done" : ""}`;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "rem-item-cb";
    cb.checked = item.completed;
    cb.title = item.completed ? "取消完成并重新启用" : "标记为已完成";
    cb.addEventListener("change", async () => {
      const next = await bridge.updateReminder(item.id, { completed: cb.checked });
      renderRemindersList(next);
    });

    const body = document.createElement("div");
    body.className = "rem-item-body";

    const titleEl = document.createElement("div");
    titleEl.className = "rem-item-title";
    titleEl.textContent = item.title;
    body.appendChild(titleEl);

    if (item.note) {
      const noteEl = document.createElement("div");
      noteEl.className = "rem-item-note";
      noteEl.textContent = item.note;
      body.appendChild(noteEl);
    }

    const meta = document.createElement("div");
    meta.className = "rem-item-meta";
    const timeSpan = document.createElement("span");
    timeSpan.textContent = absText;
    meta.appendChild(timeSpan);

    if (item.snoozeAt && !isHistory) {
      const snoozeBadge = document.createElement("span");
      snoozeBadge.className = "rem-badge snoozed";
      snoozeBadge.textContent = `已暂缓 · ${relText}`;
      meta.appendChild(snoozeBadge);
    } else if (!isHistory) {
      const relBadge = document.createElement("span");
      relBadge.className = `rem-badge${isPast ? " expired" : ""}`;
      relBadge.textContent = relText;
      meta.appendChild(relBadge);
    } else {
      const statusBadge = document.createElement("span");
      statusBadge.className = `rem-badge${item.completed ? "" : " expired"}`;
      statusBadge.textContent = item.completed ? "已完成" : "已过期";
      meta.appendChild(statusBadge);
    }

    if (item.repeat !== "none") {
      const repBadge = document.createElement("span");
      repBadge.className = "rem-badge repeat";
      repBadge.textContent = REMINDER_REPEAT_LABELS[item.repeat];
      meta.appendChild(repBadge);
    }
    body.appendChild(meta);

    const ops = document.createElement("div");
    ops.className = "rem-item-ops";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "rem-op-btn";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => {
      editingReminderId = item.id;
      reminderRepeatValue = item.repeat;
      byId<HTMLInputElement>("rem-input-title").value = item.title;
      byId<HTMLInputElement>("rem-input-note").value = item.note || "";
      setReminderFormDateTime(new Date(item.triggerAt));
      selReminderRepeat.setValue(item.repeat);
      byId<HTMLButtonElement>("btn-rem-cancel-edit").hidden = false;
      byId<HTMLButtonElement>("btn-rem-save").textContent = "保存修改";
      byId<HTMLSpanElement>("rem-form-error").textContent = "";
      byId<HTMLInputElement>("rem-input-title").focus();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "rem-op-btn danger";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async () => {
      if (editingReminderId === item.id) {
        resetReminderForm();
      }
      const next = await bridge.deleteReminder(item.id);
      renderRemindersList(next);
    });

    ops.appendChild(editBtn);
    ops.appendChild(delBtn);

    row.appendChild(cb);
    row.appendChild(body);
    row.appendChild(ops);
    listEl.appendChild(row);
  }
}

/**
 * 提交定时提醒表单（新建或保存编辑）。
 * @returns Promise<void>
 */
async function submitReminderForm(): Promise<void> {
  const titleEl = byId<HTMLInputElement>("rem-input-title");
  const noteEl = byId<HTMLInputElement>("rem-input-note");
  const errEl = byId<HTMLSpanElement>("rem-form-error");

  const title = titleEl.value.trim();
  if (!title) {
    errEl.textContent = "请先填写要提醒的事项内容";
    titleEl.focus();
    return;
  }
  const dateVal = remDatePicker.getValue();
  const timeVal = remTimePicker.getValue();
  if (!dateVal || !timeVal) {
    errEl.textContent = "请选择完整的日期和时间";
    return;
  }
  const parsed = new Date(`${dateVal}T${timeVal}:00`);
  if (!Number.isFinite(parsed.getTime())) {
    errEl.textContent = "日期或时间格式无效";
    return;
  }
  if (parsed.getTime() <= Date.now() - 30_000 && reminderRepeatValue === "none") {
    errEl.textContent = "单次提醒时间需晚于当前时刻";
    return;
  }

  errEl.textContent = "";
  const note = noteEl.value.trim();
  let updated: ScheduledReminder[];
  if (editingReminderId) {
    updated = await bridge.updateReminder(editingReminderId, {
      title,
      note,
      triggerAt: parsed.getTime(),
      repeat: reminderRepeatValue,
    });
  } else {
    updated = await bridge.addReminder({
      title,
      note,
      triggerAt: parsed.getTime(),
      repeat: reminderRepeatValue,
    });
  }
  activeReminderFilter = "upcoming";
  document.querySelectorAll<HTMLButtonElement>("#rem-filter-bar .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.filter === "upcoming");
  });
  renderRemindersList(updated);
  resetReminderForm();
}

/**
 * 绑定主界面全部表单与按钮交互。
 * @returns 无返回值
 */
function bindEvents(): void {
  initCustomSelects();
  initBrandEasterEgg();

  // 全局滑块实时进度条同步（所有页面的 range 滑块统一生效）
  document.addEventListener("input", (e) => {
    const target = e.target as HTMLInputElement | null;
    if (target && target.tagName === "INPUT" && target.type === "range") {
      updateRangeTrackFill(target);
    }
  });

  // 侧边栏切换
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab) switchTab(btn.dataset.tab);
    });
  });

  byId("sidebar-activate-host").addEventListener("click", () => {
    void bridge.activateHost();
  });

  byId("btn-refresh-account").addEventListener("click", async (e) => {
    e.stopPropagation();
    const btn = byId<HTMLButtonElement>("btn-refresh-account");
    btn.classList.add("spinning");
    btn.disabled = true;
    try {
      const [account, snap] = await Promise.all([
        bridge.getAccountProfile(),
        bridge.refreshQuota(),
      ]);
      renderAccountProfile(account);
      latestMetrics = snap;
      if (activeTab === "metrics") renderMetrics(snap);
    } finally {
      window.setTimeout(() => {
        btn.classList.remove("spinning");
        btn.disabled = false;
      }, 360);
    }
  });

  // 点击左下角账号卡片打开悬浮微调弹窗（按当前邮箱独立记忆）
  const qaEditor = byId<HTMLDivElement>("qa-editor");
  const accCard = byId<HTMLDivElement>("sidebar-account");
  const qaEditName = byId<HTMLInputElement>("qa-edit-name");

  const saveAccountOverride = async (resetToAuto = false): Promise<void> => {
    if (!config || !latestAccount?.email) return;
    const emailKey = latestAccount.email.trim().toLowerCase();
    const nextMap = { ...(config.accountOverrides ?? {}) };
    if (resetToAuto) {
      delete nextMap[emailKey];
    } else {
      const cleanName = qaEditName.value.trim();
      if (!cleanName && selectedEditTier === "auto") {
        delete nextMap[emailKey];
      } else {
        nextMap[emailKey] = {
          ...(cleanName ? { displayName: cleanName } : {}),
          ...(selectedEditTier !== "auto" ? { planTier: selectedEditTier } : {}),
        };
      }
    }
    config.accountOverrides = nextMap;
    await persistConfig();
    const updatedAcc = await bridge.getAccountProfile();
    renderAccountProfile(updatedAcc);
    closeAccountEditor();
  };

  const toggleAccountPopover = (): void => {
    if (!latestAccount?.email) return;
    if (!qaEditor.hidden) {
      closeAccountEditor();
      return;
    }
    const emailKey = latestAccount.email.trim().toLowerCase();
    const existing = config?.accountOverrides?.[emailKey];
    qaEditName.value = existing?.displayName ?? (latestAccount.isRealName ? latestAccount.displayName : "");
    syncAccountEditorTier(existing?.planTier ?? "auto");
    qaEditor.hidden = false;
    accCard.classList.add("editing");
    qaEditName.focus();
  };

  accCard.addEventListener("click", () => toggleAccountPopover());
  accCard.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleAccountPopover();
    }
  });
  document.addEventListener("click", (e) => {
    if (qaEditor.hidden) return;
    const target = e.target as Node | null;
    if (target && !qaEditor.contains(target) && !accCard.contains(target)) {
      closeAccountEditor();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !qaEditor.hidden) {
      closeAccountEditor();
    }
  });

  document.querySelectorAll<HTMLButtonElement>(".qa-tier-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tier = btn.dataset.tier;
      if (tier === "auto" || tier === "pro" || tier === "ultra" || tier === "free") {
        syncAccountEditorTier(tier);
      }
    });
  });

  byId("qa-edit-cancel").addEventListener("click", () => closeAccountEditor());
  byId("qa-edit-save").addEventListener("click", () => void saveAccountOverride(false));
  byId("qa-edit-reset").addEventListener("click", () => void saveAccountOverride(true));
  qaEditName.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void saveAccountOverride(false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeAccountEditor();
    }
  });

  // ── 桌面宠物控件 ──
  byId<HTMLInputElement>("dp-visible").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.visible = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-top").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.alwaysOnTop = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-all-spaces").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.visibleOnAllWorkspaces = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-bubble").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.bubbleEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-tool-detail").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.showToolDetail = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-hover-card").addEventListener("change", (e) => {
    if (!config) return;
    config.desktopPet.hoverCardEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-growth-enabled").addEventListener("change", (e) => {
    if (!config) return;
    config.growth.enabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("dp-persona-bubbles").addEventListener("change", (e) => {
    if (!config) return;
    config.growth.personaBubblesEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  let previewFxResetTimer: number | null = null;
  const triggerGrowthFxPreview = (target: "dp" | "pm"): void => {
    if (previewFxResetTimer !== null) {
      window.clearTimeout(previewFxResetTimer);
      previewFxResetTimer = null;
    }
    if (target === "dp") {
      dpAnimator?.triggerLevelUpCelebration();
      byId<HTMLSpanElement>("dp-pb-dot").style.background = STATE_COLORS.happy;
      byId<HTMLSpanElement>("dp-pb-text").textContent = `升到 Lv.${latestGrowth?.level ?? 1} 啦 ♪`;
      previewFxResetTimer = window.setTimeout(() => {
        previewFxResetTimer = null;
        byId<HTMLSpanElement>("dp-pb-dot").style.background = STATE_COLORS[simulatedState];
        byId<HTMLSpanElement>("dp-pb-text").textContent = STATE_LABELS[simulatedState];
        dpAnimator?.setState(simulatedState, false);
      }, 2200);
    } else {
      pmAnimator?.triggerLevelUpCelebration();
      previewFxResetTimer = window.setTimeout(() => {
        previewFxResetTimer = null;
        pmAnimator?.setState(simulatedState, false);
      }, 2200);
    }
    void bridge.previewGrowthEffect("levelup");
  };
  byId("btn-dp-preview-fx").addEventListener("click", () => triggerGrowthFxPreview("dp"));
  byId("btn-pm-preview-fx").addEventListener("click", () => triggerGrowthFxPreview("pm"));

  // ── 定时事件提醒控件 ──
  byId<HTMLInputElement>("rem-sound-enabled").addEventListener("change", (e) => {
    if (!config) return;
    config.reminders = {
      ...(config.reminders ?? { soundEnabled: true }),
      soundEnabled: (e.target as HTMLInputElement).checked,
    };
    void persistConfig();
  });
  byId("btn-rem-preview").addEventListener("click", () => {
    void bridge.previewReminderAlert();
  });
  document.querySelectorAll<HTMLButtonElement>(".rem-preset-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.preset;
      const d = new Date();
      if (preset === "15m") {
        d.setMinutes(d.getMinutes() + 15);
      } else if (preset === "30m") {
        d.setMinutes(d.getMinutes() + 30);
      } else if (preset === "60m") {
        d.setMinutes(d.getMinutes() + 60);
      } else if (preset === "tomorrow") {
        d.setDate(d.getDate() + 1);
        d.setHours(9, 30, 0, 0);
      }
      setReminderFormDateTime(d);
      byId<HTMLSpanElement>("rem-form-error").textContent = "";
    });
  });
  byId("btn-rem-save").addEventListener("click", () => void submitReminderForm());
  byId("btn-rem-cancel-edit").addEventListener("click", () => resetReminderForm());
  byId<HTMLInputElement>("rem-input-title").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void submitReminderForm();
    }
  });
  document.querySelectorAll<HTMLButtonElement>("#rem-filter-bar .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextFilter = btn.dataset.filter === "history" ? "history" : "upcoming";
      activeReminderFilter = nextFilter;
      document.querySelectorAll<HTMLButtonElement>("#rem-filter-bar .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.filter === nextFilter);
      });
      renderRemindersList(scheduledReminders);
    });
  });
  byId("btn-rem-clear-history").addEventListener("click", async () => {
    const next = await bridge.clearCompletedReminders();
    renderRemindersList(next);
  });

  // ── 健康关怀与久坐提醒控件 ──
  byId<HTMLInputElement>("wl-enabled").addEventListener("change", (e) => {
    if (!config) return;
    config.wellness.enabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  document.querySelectorAll<HTMLInputElement>(".wl-topic-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (!config) return;
      const checked: WellnessTopic[] = [];
      document.querySelectorAll<HTMLInputElement>(".wl-topic-cb").forEach((el) => {
        if (el.checked) checked.push(el.value as WellnessTopic);
      });
      config.wellness.topics = checked;
      void persistConfig();
    });
  });
  byId<HTMLInputElement>("wl-sys-idle").addEventListener("change", (e) => {
    if (!config) return;
    config.wellness.systemIdleTracking = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("wl-low-batt").addEventListener("change", (e) => {
    if (!config) return;
    config.wellness.lowBatteryAlertEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("wl-thermal").addEventListener("change", (e) => {
    if (!config) return;
    config.wellness.thermalAlertEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("wl-quiet-enabled").addEventListener("change", (e) => {
    if (!config) return;
    config.wellness.quietHoursEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLButtonElement>("btn-wl-add-quiet").addEventListener("click", () => {
    if (!config) return;
    const ranges = Array.isArray(config.wellness.quietRanges)
      ? [...config.wellness.quietRanges]
      : [];
    if (ranges.length >= 6) return;
    // 智能推荐默认时段：若尚无日间午休时段则默认补充 12:00 ~ 14:00，否则补充 22:00 ~ 08:30
    const hasNoon = ranges.some((r) => r.start.startsWith("12:") || r.start.startsWith("13:"));
    const hasNight = ranges.some((r) => Number(r.start.slice(0, 2)) >= 20);
    const nextRange = !hasNight
      ? { start: "22:00", end: "08:30" }
      : !hasNoon
        ? { start: "12:00", end: "14:00" }
        : { start: "18:00", end: "19:30" };
    ranges.push(nextRange);
    config.wellness.quietRanges = ranges;
    renderQuietRangesList(ranges);
    void persistConfig();
  });
  byId<HTMLInputElement>("wl-custom-msg").addEventListener("input", (e) => {
    if (!config) return;
    config.wellness.customMessages = (e.target as HTMLInputElement).value;
    schedulePersistConfig();
  });
  const wellnessPreviewColors: Record<string, string> = {
    water: "#38bdf8",
    stretch: "#f59e0b",
    eyes: "#10b981",
    restroom: "#8b5cf6",
    battery: "#f97316",
    thermal: "#ef4444",
  };
  byId("btn-wl-preview").addEventListener("click", async () => {
    const res = await bridge.previewWellnessReminder();
    if (previewFxResetTimer !== null) {
      window.clearTimeout(previewFxResetTimer);
      previewFxResetTimer = null;
    }
    dpAnimator?.triggerWellnessReminder(res.scene);
    byId<HTMLSpanElement>("dp-pb-dot").style.background =
      wellnessPreviewColors[res.scene] || "#38bdf8";
    byId<HTMLSpanElement>("dp-pb-text").textContent = res.shortText;
    previewFxResetTimer = window.setTimeout(() => {
      previewFxResetTimer = null;
      byId<HTMLSpanElement>("dp-pb-dot").style.background = STATE_COLORS[simulatedState];
      byId<HTMLSpanElement>("dp-pb-text").textContent = STATE_LABELS[simulatedState];
    }, 2600);
  });
  byId<HTMLInputElement>("dp-scale").addEventListener("input", (e) => {
    if (!config) return;
    config.desktopPet.scale = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId<HTMLInputElement>("dp-opacity").addEventListener("input", (e) => {
    if (!config) return;
    config.desktopPet.opacity = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId<HTMLInputElement>("dp-sleep-opacity").addEventListener("input", (e) => {
    if (!config) return;
    config.desktopPet.sleepOpacity = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId("btn-reset-desktop-pos").addEventListener("click", async () => {
    config = await bridge.resetDesktopPetPosition();
    syncFormFromConfig();
  });

  // ── 输入框吉祥物控件 ──
  byId<HTMLInputElement>("pm-visible").addEventListener("change", (e) => {
    if (!config) return;
    config.promptMascot.visible = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("pm-force-top").addEventListener("change", (e) => {
    if (!config) return;
    config.promptMascot.forceAlwaysOnTop = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("pm-bubble").addEventListener("change", (e) => {
    if (!config) return;
    config.promptMascot.bubbleEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("pm-tool-detail").addEventListener("change", (e) => {
    if (!config) return;
    config.promptMascot.showToolDetail = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("pm-hover-card").addEventListener("change", (e) => {
    if (!config) return;
    config.promptMascot.hoverCardEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("pm-offset-x").addEventListener("input", (e) => {
    if (!config) return;
    config.promptMascot.anchors[activeAnchorClient].offsetX = Number(
      (e.target as HTMLInputElement).value,
    );
    schedulePersistConfig();
  });
  byId<HTMLInputElement>("pm-offset-y").addEventListener("input", (e) => {
    if (!config) return;
    config.promptMascot.anchors[activeAnchorClient].offsetY = Number(
      (e.target as HTMLInputElement).value,
    );
    schedulePersistConfig();
  });
  byId<HTMLInputElement>("pm-scale").addEventListener("input", (e) => {
    if (!config) return;
    config.promptMascot.scale = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId<HTMLInputElement>("pm-opacity").addEventListener("input", (e) => {
    if (!config) return;
    config.promptMascot.opacity = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId("btn-reset-mascot-anchor").addEventListener("click", async () => {
    config = await bridge.resetMascotAnchor(activeAnchorClient);
    syncFormFromConfig();
  });

  // ── 指标配置与刷新 ──
  const bindMetricToggle = (id: string, key: keyof AppConfig["metrics"]) => {
    byId<HTMLInputElement>(id).addEventListener("change", (e) => {
      if (!config) return;
      (config.metrics[key] as boolean) = (e.target as HTMLInputElement).checked;
      void persistConfig();
    });
  };
  bindMetricToggle("mc-quota", "showQuotaInHover");
  bindMetricToggle("mc-context", "showContextInHover");
  bindMetricToggle("mc-tokens", "showTokensInHover");
  bindMetricToggle("mc-speed", "showSpeedInHover");
  bindMetricToggle("mc-latency", "showLatencyInHover");
  bindMetricToggle("mc-model", "showModelInHover");
  byId<HTMLInputElement>("mc-growth-hover").addEventListener("change", (e) => {
    if (!config) return;
    config.growth.showInHoverCard = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  bindMetricToggle("mc-tray", "showMetricsInTray");

  byId<HTMLInputElement>("mc-low-threshold").addEventListener("input", (e) => {
    if (!config) return;
    config.metrics.lowQuotaThreshold = Number((e.target as HTMLInputElement).value);
    schedulePersistConfig();
  });
  byId("btn-refresh-quota").addEventListener("click", async () => {
    const snap = await bridge.refreshQuota();
    renderMetrics(snap);
  });
  byId("btn-refresh-calls").addEventListener("click", async () => {
    const list = await bridge.refreshRecentCalls();
    renderRecentCalls(list);
  });

  // ── 调用明细角色筛选（全部 / 主 / 子 / 蜂） ──
  document.querySelectorAll<HTMLButtonElement>("#calls-role-seg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const role = btn.dataset.role as "all" | AgentRoleType | undefined;
      if (!role) return;
      activeCallsRoleFilter = role;
      document.querySelectorAll<HTMLButtonElement>("#calls-role-seg .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.role === role);
      });
      renderRecentCalls(latestCalls);
    });
  });

  // ── 用量统计页交互 ──
  document.querySelectorAll<HTMLButtonElement>("#stats-window-seg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const win = btn.dataset.win as StatsWindowKey | undefined;
      if (!win) return;
      activeStatsWindow = win;
      document.querySelectorAll<HTMLButtonElement>("#stats-window-seg .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.win === win);
      });
      void loadUsageStats(false);
    });
  });
  byId("btn-stats-rescan").addEventListener("click", () => {
    void loadUsageStats(true);
  });

  document.querySelectorAll<HTMLButtonElement>("#stats-rank-tab .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rk = btn.dataset.rk as "models" | "projects" | "sessions" | undefined;
      if (!rk) return;
      activeRankTab = rk;
      document.querySelectorAll<HTMLButtonElement>("#stats-rank-tab .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.rk === rk);
      });
      if (latestStats) renderStatsRankList(latestStats);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#stats-rank-sort .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sort = btn.dataset.sort as "tokens" | "cost" | "speed" | "calls" | undefined;
      if (!sort) return;
      activeRankSort = sort;
      document.querySelectorAll<HTMLButtonElement>("#stats-rank-sort .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.sort === sort);
      });
      if (latestStats) renderStatsRankList(latestStats);
    });
  });

  // 平滑面积趋势图悬停 Tooltip 与高亮节点
  const trendCanvas = byId<HTMLCanvasElement>("stats-trend-canvas");
  const tooltipEl = byId<HTMLDivElement>("stats-chart-tooltip");
  trendCanvas.addEventListener("mousemove", (e) => {
    if (!latestStats || trendPointCoords.length === 0) return;
    const rect = trendCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    let nearestIdx = 0;
    let minDist = Infinity;
    trendPointCoords.forEach((c, idx) => {
      const d = Math.abs(mx - c.x);
      if (d < minDist) {
        minDist = d;
        nearestIdx = idx;
      }
    });
    if (nearestIdx !== hoveredTrendIdx) {
      hoveredTrendIdx = nearestIdx;
      renderStatsTrendChart(latestStats, hoveredTrendIdx);
    }
    const pt = trendPointCoords[nearestIdx].point;
    tooltipEl.innerHTML = [
      `<strong>${pt.fullLabel}</strong>`,
      `总计：${fmtTokens(pt.totalTokens)}（${pt.calls} 次）`,
      `输入 ${fmtTokens(pt.inputTokens)} · 缓存 ${fmtTokens(pt.cacheReadTokens)} · 输出 ${fmtTokens(pt.outputTokens)}`,
      `预估费用：${fmtUsd(pt.costUsd)}`,
    ].join("<br/>");
    tooltipEl.style.display = "block";
    const left = Math.min(rect.width - 210, Math.max(8, trendPointCoords[nearestIdx].x + 12));
    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = "10px";
  });
  trendCanvas.addEventListener("mouseleave", () => {
    tooltipEl.style.display = "none";
    if (hoveredTrendIdx !== -1 && latestStats) {
      hoveredTrendIdx = -1;
      renderStatsTrendChart(latestStats, -1);
    }
  });
  // 窗口双击缩放/拖拽缩放优化：缩放期间短暂挂起离屏模糊与过渡动画，并用 rAF 合并图表重绘，避免卡顿掉帧
  let resizeSettleTimer: number | null = null;
  let resizeChartRaf: number | null = null;
  window.addEventListener("resize", () => {
    document.documentElement.classList.add("is-resizing");
    if (resizeSettleTimer !== null) {
      window.clearTimeout(resizeSettleTimer);
    }
    resizeSettleTimer = window.setTimeout(() => {
      resizeSettleTimer = null;
      document.documentElement.classList.remove("is-resizing");
      if (activeTab === "stats" && latestStats) {
        renderStatsTrendChart(latestStats, hoveredTrendIdx);
      }
    }, 160);
    if (activeTab === "stats" && latestStats && resizeChartRaf === null) {
      resizeChartRaf = window.requestAnimationFrame(() => {
        resizeChartRaf = null;
        if (activeTab === "stats" && latestStats) {
          renderStatsTrendChart(latestStats, hoveredTrendIdx);
        }
      });
    }
  });

  // ── 会话与接入说明页按钮 ──
  byId("btn-dispatch-from-tab").addEventListener("click", () => {
    void bridge.openDispatchWindow();
  });
  byId("btn-clear-sleeping-sessions").addEventListener("click", async () => {
    const next = await bridge.clearSleepingSessions();
    lastSessionsRenderSig = null;
    renderSessions(next);
  });
  document.querySelectorAll<HTMLButtonElement>("#sessions-scope-seg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const scope = btn.dataset.scope as "active" | "all" | undefined;
      if (!scope) return;
      activeSessionsScope = scope;
      document.querySelectorAll<HTMLButtonElement>("#sessions-scope-seg .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.scope === scope);
      });
      renderSessions(latestSessions);
    });
  });
  byId("btn-recheck-env").addEventListener("click", async () => {
    const btn = byId<HTMLButtonElement>("btn-recheck-env");
    btn.disabled = true;
    btn.textContent = "检测中…";
    await refreshEnvStatus();
    btn.textContent = "✓ 已刷新";
    window.setTimeout(() => {
      btn.textContent = "刷新检测状态";
      btn.disabled = false;
    }, 900);
  });
  byId("btn-install-hooks").addEventListener("click", async () => {
    await bridge.installHooks();
    await refreshEnvStatus();
  });
  byId("btn-uninstall-hooks").addEventListener("click", async () => {
    await bridge.uninstallHooks();
    await refreshEnvStatus();
  });
  byId<HTMLInputElement>("ap-question-popup").addEventListener("change", (e) => {
    if (!config) return;
    config.approval.questionPopupEnabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  byId<HTMLInputElement>("ap-enabled").addEventListener("change", (e) => {
    if (!config) return;
    config.approval.enabled = (e.target as HTMLInputElement).checked;
    void persistConfig();
  });
  document.querySelectorAll<HTMLInputElement>(".ap-tool-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (!config) return;
      const checkedTools: string[] = [];
      document.querySelectorAll<HTMLInputElement>(".ap-tool-cb").forEach((el) => {
        if (el.checked) checkedTools.push(el.value);
      });
      config.approval.tools = checkedTools;
      void persistConfig();
    });
  });
  byId("btn-preview-question").addEventListener("click", () => {
    void bridge.previewAttention("question");
  });
  byId("btn-preview-approval").addEventListener("click", () => {
    void bridge.previewAttention("approval");
  });
  byId("btn-req-ax").addEventListener("click", async () => {
    await bridge.requestAccessibility();
    window.setTimeout(() => void refreshEnvStatus(), 1200);
  });
  byId("btn-open-ax").addEventListener("click", () => void bridge.openAccessibilitySettings());
  byId("btn-open-user-pets").addEventListener("click", () => void bridge.openPetsDir("user"));
  byId("btn-open-codex-pets").addEventListener("click", () => void bridge.openPetsDir("codex"));

  const handleRescan = async () => {
    library = await bridge.rescanPets();
    syncFormFromConfig();
    void refreshPreviews();
  };
  byId("btn-rescan-dp").addEventListener("click", () => void handleRescan());
  byId("btn-rescan-setup").addEventListener("click", () => void handleRescan());

  // ── 左下角主界面设置页（外观、智能取色、背景壁纸与透明度） ──
  byId<HTMLButtonElement>("btn-sidebar-settings").addEventListener("click", () => {
    switchTab("settings");
  });
  const diagBackdrop = byId<HTMLDivElement>("diag-backdrop");
  const closeDiagModal = (): void => {
    diagBackdrop.hidden = true;
  };
  byId("btn-open-diag-modal").addEventListener("click", () => {
    diagBackdrop.hidden = false;
    void refreshDiagnosticsPanel();
  });
  byId("btn-diag-close").addEventListener("click", () => closeDiagModal());
  diagBackdrop.addEventListener("click", (e) => {
    if (e.target === diagBackdrop) closeDiagModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !diagBackdrop.hidden) {
      closeDiagModal();
    }
  });
  byId("btn-diag-refresh").addEventListener("click", () => {
    void refreshDiagnosticsPanel();
  });
  byId("btn-diag-open").addEventListener("click", () => {
    void bridge.openDiagnosticsLog();
  });
  byId("btn-diag-reveal").addEventListener("click", () => {
    void bridge.revealDiagnosticsLog();
  });
  byId("btn-diag-clear").addEventListener("click", async () => {
    const next = await bridge.clearDiagnosticsLog();
    renderDiagnosticsSummary(next);
  });
  byId("btn-diag-recover").addEventListener("click", async () => {
    const btn = byId<HTMLButtonElement>("btn-diag-recover");
    btn.disabled = true;
    btn.textContent = "已重置 ✓";
    const next = await bridge.recoverFloatingWindows();
    renderDiagnosticsSummary(next);
    window.setTimeout(() => {
      btn.textContent = "重置浮窗状态";
      btn.disabled = false;
    }, 1200);
  });

  byId("btn-reset-ui-theme").addEventListener("click", () => {
    if (!config) return;
    config.ui = {
      theme: "system",
      uiStyle: "glass",
      windowOpacity: 1.0,
      panelOpacity: 0.84,
      accentColor: "#5b7cfa",
      autoAccentFromBg: true,
      bgPreset: "default",
      customBg: config.ui.customBg,
      bgPosX: 50,
      bgPosY: 50,
      bgBlur: 0,
    };
    applyDashboardAppearance(config.ui);
    void refreshExtractedPalette(config.ui, false);
    void persistConfig();
  });

  document.querySelectorAll<HTMLButtonElement>("#theme-mode-group .theme-mode-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.theme as ThemeMode | undefined;
      if (!config || !mode) return;
      config.ui = { ...config.ui, theme: mode };
      applyDashboardAppearance(config.ui);
      void persistConfig();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#ui-style-group .ui-style-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      const style = btn.dataset.uiStyle as UiStyleMode | undefined;
      if (!config || !style) return;
      config.ui = { ...config.ui, uiStyle: style };
      applyDashboardAppearance(config.ui);
      void persistConfig();
    });
  });

  byId<HTMLInputElement>("ui-auto-accent").addEventListener("change", (e) => {
    if (!config) return;
    config.ui.autoAccentFromBg = (e.target as HTMLInputElement).checked;
    if (config.ui.autoAccentFromBg) {
      void refreshExtractedPalette(config.ui, true);
    } else {
      void persistConfig();
    }
  });

  const handleSwatchClick = (e: Event) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".accent-swatch");
    const hex = target?.dataset.hex;
    if (!config || !hex) return;
    config.ui.accentColor = hex;
    applyDashboardAppearance(config.ui);
    void persistConfig();
  };
  byId("ui-curated-swatches").addEventListener("click", handleSwatchClick);
  byId("ui-extracted-swatches").addEventListener("click", handleSwatchClick);

  byId<HTMLInputElement>("ui-accent-picker").addEventListener("input", (e) => {
    if (!config) return;
    config.ui.accentColor = (e.target as HTMLInputElement).value;
    applyDashboardAppearance(config.ui);
    schedulePersistConfig();
  });

  // 原生 Chromium EyeDropper 屏幕/壁纸吸管取色（不支持时回退到自定义取色器）
  byId("btn-eyedropper-accent").addEventListener("click", async () => {
    if (!config) return;
    const EyeDropperCtor = (
      window as unknown as {
        EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> };
      }
    ).EyeDropper;
    if (EyeDropperCtor) {
      try {
        const dropper = new EyeDropperCtor();
        const picked = await dropper.open();
        if (picked?.sRGBHex) {
          config.ui.accentColor = picked.sRGBHex;
          applyDashboardAppearance(config.ui);
          void persistConfig();
        }
      } catch {
        // 用户按 Esc 取消吸管取色，无需提示
      }
    } else {
      byId<HTMLInputElement>("ui-accent-picker").click();
    }
  });

  byId("btn-reextract-accent").addEventListener("click", () => {
    if (!config) return;
    lastExtractedBgKey = "";
    void refreshExtractedPalette(config.ui, true);
  });

  document.querySelectorAll<HTMLDivElement>("#ui-bg-grid .bg-card").forEach((card) => {
    card.addEventListener("click", () => {
      const preset = card.dataset.bg as BackgroundPresetId | undefined;
      if (!config || !preset) return;
      if (preset === "custom" && !config.ui.customBg) return;
      config.ui.bgPreset = preset;
      applyDashboardAppearance(config.ui);
      if (config.ui.autoAccentFromBg) {
        void refreshExtractedPalette(config.ui, true);
      } else {
        void refreshExtractedPalette(config.ui, false);
        void persistConfig();
      }
    });
  });

  byId("btn-import-bg").addEventListener("click", async () => {
    if (!config) return;
    const hintEl = byId<HTMLSpanElement>("ui-bg-hint");
    const res = await bridge.pickBackgroundImage();
    if (!res.ok) {
      if (res.error) hintEl.textContent = res.error;
      return;
    }
    if (res.data) {
      hintEl.textContent = `已导入：${res.data.name}`;
      config.ui.customBg = res.data;
      config.ui.bgPreset = "custom";
      lastExtractedBgKey = "";
      applyDashboardAppearance(config.ui);
      if (config.ui.autoAccentFromBg) {
        await refreshExtractedPalette(config.ui, true);
      } else {
        await refreshExtractedPalette(config.ui, false);
        await persistConfig();
      }
    }
  });

  byId("btn-remove-bg").addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!config) return;
    config = await bridge.removeBackgroundImage();
    lastExtractedBgKey = "";
    applyDashboardAppearance(config.ui);
    void refreshExtractedPalette(config.ui, config.ui.autoAccentFromBg);
  });

  const bindUiSlider = (
    id: string,
    key: "bgPosX" | "bgPosY" | "panelOpacity" | "windowOpacity" | "bgBlur",
  ) => {
    byId<HTMLInputElement>(id).addEventListener("input", (e) => {
      if (!config) return;
      const val = Number((e.target as HTMLInputElement).value);
      config.ui[key] = val;
      if (key === "windowOpacity") {
        void bridge.setMainWindowOpacity(val);
      }
      applyDashboardAppearance(config.ui);
      schedulePersistConfig();
    });
  };
  bindUiSlider("ui-bg-x", "bgPosX");
  bindUiSlider("ui-bg-y", "bgPosY");
  bindUiSlider("ui-panel-opacity", "panelOpacity");
  bindUiSlider("ui-win-opacity", "windowOpacity");
  bindUiSlider("ui-bg-blur", "bgBlur");

  // ── 联名主题同步至 Antigravity 客户端控件 ──
  byId<HTMLInputElement>("ts-enabled").addEventListener("change", async (e) => {
    if (!config) return;
    const enabled = (e.target as HTMLInputElement).checked;
    config.themeSync = {
      ...config.themeSync,
      enabled,
    };
    await persistConfig();
    if (enabled) {
      const status = await bridge.syncHostThemeNow();
      renderThemeSyncStatus(status);
    } else {
      await refreshThemeSyncStatus();
    }
  });

  byId<HTMLInputElement>("ts-sync-accent").addEventListener("change", (e) => {
    if (!config) return;
    config.themeSync = {
      ...config.themeSync,
      syncAccent: (e.target as HTMLInputElement).checked,
    };
    void persistConfig().then(() => {
      if (config?.themeSync.enabled) {
        window.setTimeout(() => void refreshThemeSyncStatus(), 520);
      }
    });
  });

  byId<HTMLInputElement>("ts-sync-chat").addEventListener("change", (e) => {
    if (!config) return;
    config.themeSync = {
      ...config.themeSync,
      syncChatWallpaper: (e.target as HTMLInputElement).checked,
    };
    void persistConfig().then(() => {
      if (config?.themeSync.enabled) {
        window.setTimeout(() => void refreshThemeSyncStatus(), 520);
      }
    });
  });

  byId<HTMLInputElement>("ts-chat-opacity").addEventListener("input", (e) => {
    if (!config) return;
    const val = Number((e.target as HTMLInputElement).value);
    config.themeSync = {
      ...config.themeSync,
      chatWallpaperOpacity: val,
    };
    byId<HTMLSpanElement>("ts-chat-opacity-val").textContent = `${Math.round(val * 100)}%`;
    schedulePersistConfig();
  });

  byId("btn-ts-sync").addEventListener("click", async () => {
    const btn = byId<HTMLButtonElement>("btn-ts-sync");
    btn.disabled = true;
    btn.textContent = "同步中…";
    try {
      const status = await bridge.syncHostThemeNow();
      renderThemeSyncStatus(status);
      btn.textContent = status.error ? "同步失败" : "已同步 ✓";
    } finally {
      window.setTimeout(() => {
        btn.textContent = "重新同步";
        btn.disabled = !(config?.themeSync?.enabled ?? false);
      }, 1000);
    }
  });

  byId("btn-ts-open").addEventListener("click", () => {
    void bridge.openHostThemeDir();
  });

  darkMediaQuery.addEventListener("change", () => {
    if (config && (config.ui?.theme ?? "system") === "system") {
      applyDashboardAppearance(config.ui);
    }
  });

  // 主界面隐藏到后台时彻底暂停 Canvas 动画与自动刷新定时器，恢复可见时按需补刷脏数据
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      closeAllCustomSelects();
      closeAllPixelPickers();
      dpAnimator?.pause();
      pmAnimator?.pause();
      stopStatsAutoRefresh();
      return;
    }
    if (pendingConfigSync) {
      pendingConfigSync = false;
      syncFormFromConfig();
    }
    if (activeTab === "desktop-pet") {
      void refreshPreviews().then(() => dpAnimator?.resume());
    } else if (activeTab === "prompt-mascot") {
      void refreshPreviews().then(() => pmAnimator?.resume());
    }
    if (pendingMetricsRender && activeTab === "metrics" && latestMetrics) {
      pendingMetricsRender = false;
      renderMetrics(latestMetrics);
    }
    if (pendingGrowthRender && latestGrowth) {
      pendingGrowthRender = false;
      renderGrowth(latestGrowth);
    }
    if (pendingCallsRender && activeTab === "calls") {
      pendingCallsRender = false;
      renderRecentCalls(latestCalls);
    }
    if (pendingSessionsRender && activeTab === "sessions") {
      pendingSessionsRender = false;
      renderSessions(latestSessions);
    }
    if (pendingStateRender && latestPetState) {
      pendingStateRender = false;
      renderSidebarState(latestPetState);
    }
    restartStatsAutoRefresh();
  });
}

/**
 * 格式化运行秒数为紧凑中文时长（如 2天 3小时 / 18分钟）。
 * @param seconds 秒数
 * @returns 人类可读时长
 */
function fmtUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  if (m > 0) return `${m} 分钟`;
  return `${s} 秒`;
}

/**
 * 渲染「应用设置 → 运行监测与诊断日志」面板内容。
 * @param summary 诊断摘要对象
 * @returns 无返回值
 */
function renderDiagnosticsSummary(summary: DiagnosticsSummary): void {
  const pill = byId<HTMLSpanElement>("diag-status-pill");
  const entryDot = document.getElementById("diag-entry-dot");
  if (summary.errorCount > 0) {
    pill.textContent = `异常 ${summary.errorCount}`;
    pill.className = "version-pill diag-err";
    if (entryDot) entryDot.className = "diag-entry-dot err";
  } else if (summary.stallCount > 0) {
    pill.textContent = `偶发卡顿 ${summary.stallCount}`;
    pill.className = "version-pill diag-warn";
    if (entryDot) entryDot.className = "diag-entry-dot warn";
  } else {
    pill.textContent = "运行正常";
    pill.className = "version-pill diag-ok";
    if (entryDot) entryDot.className = "diag-entry-dot ok";
  }

  byId<HTMLElement>("diag-uptime").textContent = fmtUptime(summary.uptimeSeconds);
  byId<HTMLElement>("diag-rss").textContent = `${summary.rssMb.toFixed(1)} MB`;
  byId<HTMLElement>("diag-lag").textContent = `${summary.stallCount} 次 · ${summary.maxLagMs}ms`;
  byId<HTMLElement>("diag-errors").textContent = `${summary.warnCount} / ${summary.errorCount}`;

  const kb = summary.logSizeBytes >= 1024
    ? `${(summary.logSizeBytes / 1024).toFixed(1)} KB`
    : `${summary.logSizeBytes} B`;
  byId<HTMLSpanElement>("diag-log-path").textContent = `${summary.logDisplayPath}（${kb}）`;

  const pre = byId<HTMLPreElement>("diag-log-preview");
  pre.textContent =
    summary.recentLines.length > 0
      ? summary.recentLines.join("\n")
      : "暂无异常或事件记录，运行正常。";
  pre.scrollTop = pre.scrollHeight;
}

/**
 * 拉取最新运行监测摘要并刷新设置页诊断卡片。
 * @returns Promise<void>
 */
async function refreshDiagnosticsPanel(): Promise<void> {
  try {
    const summary = await bridge.getDiagnosticsSummary();
    renderDiagnosticsSummary(summary);
  } catch {
    // 忽略异常
  }
}

/**
 * 将内存中的 themeSync 配置同步到「应用设置」联名主题同步面板控件。
 * @returns 无返回值
 */
function syncThemeSyncForm(): void {
  if (!config) return;
  const ts = config.themeSync ?? {
    enabled: false,
    syncAccent: true,
    homeWallpaperMode: "follow" as HostHomeWallpaperMode,
    composerStyle: "tinted" as HostComposerStyle,
    syncChatWallpaper: false,
    chatWallpaperOpacity: 0.1,
  };
  const enabledEl = byId<HTMLInputElement>("ts-enabled");
  const accentEl = byId<HTMLInputElement>("ts-sync-accent");
  const chatEl = byId<HTMLInputElement>("ts-sync-chat");
  const opacityEl = byId<HTMLInputElement>("ts-chat-opacity");
  const subPanel = byId<HTMLDivElement>("ts-sub-panel");
  const opacityRow = byId<HTMLDivElement>("ts-chat-opacity-row");
  const syncBtn = byId<HTMLButtonElement>("btn-ts-sync");

  enabledEl.checked = ts.enabled;
  accentEl.checked = ts.syncAccent;
  accentEl.disabled = !ts.enabled;
  selTsHomeMode.setValue(ts.homeWallpaperMode);
  selTsComposerStyle.setValue(ts.composerStyle ?? "tinted");
  chatEl.checked = ts.syncChatWallpaper;
  chatEl.disabled = !ts.enabled;
  opacityEl.value = String(ts.chatWallpaperOpacity);
  opacityEl.disabled = !ts.enabled || !ts.syncChatWallpaper;
  byId<HTMLSpanElement>("ts-chat-opacity-val").textContent = `${Math.round(ts.chatWallpaperOpacity * 100)}%`;
  updateRangeTrackFill(opacityEl);

  subPanel.classList.toggle("disabled", !ts.enabled);
  opacityRow.classList.toggle("disabled", !ts.enabled || !ts.syncChatWallpaper);
  syncBtn.disabled = !ts.enabled;
}

/**
 * 渲染联名主题插件磁盘状态胶囊与底部状态文案。
 * @param status 联名主题同步状态快照
 * @returns 无返回值
 */
function renderThemeSyncStatus(status: HostThemeSyncStatus): void {
  const pill = byId<HTMLSpanElement>("ts-status-pill");
  const textEl = byId<HTMLSpanElement>("ts-status-text");
  const apBox = byId<HTMLDivElement>("ts-accent-preview");
  const enabled = config?.themeSync?.enabled ?? false;

  if (status.installed && status.syncedLightAccent && status.syncedDarkAccent) {
    apBox.hidden = false;
    byId<HTMLSpanElement>("ts-ap-light-dot").style.background = status.syncedLightAccent;
    byId<HTMLElement>("ts-ap-light-hex").textContent = status.syncedLightAccent;
    byId<HTMLSpanElement>("ts-ap-dark-dot").style.background = status.syncedDarkAccent;
    byId<HTMLElement>("ts-ap-dark-hex").textContent = status.syncedDarkAccent;
  } else {
    apBox.hidden = true;
  }

  if (status.error) {
    pill.textContent = "同步异常";
    pill.className = "version-pill diag-err";
    textEl.textContent = `同步失败：${status.error}`;
    return;
  }

  if (status.installed) {
    const timeStr = status.lastSyncedAt
      ? new Date(status.lastSyncedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      : "";
    if (enabled) {
      pill.textContent = "已开启同步";
      pill.className = "version-pill diag-ok";
      textEl.textContent = `壁纸：${status.activeHomeWallpaper}${timeStr ? ` · 同步于 ${timeStr}` : ""}`;
    } else {
      pill.textContent = "未启用";
      pill.className = "version-pill ts-pill-off";
      textEl.textContent = "关闭总开关即可自动清理联名插件";
    }
    return;
  }

  pill.textContent = "未启用";
  pill.className = "version-pill ts-pill-off";
  textEl.textContent = "未启用（已自动清理插件，基础配色可在宿主切回 Default）";
}

/**
 * 异步刷新联名主题插件磁盘状态。
 * @returns Promise<void>
 */
async function refreshThemeSyncStatus(): Promise<void> {
  try {
    const status = await bridge.getThemeSyncStatus();
    renderThemeSyncStatus(status);
  } catch {
    // 忽略异常
  }
}

/**
 * 主界面初始化入口。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  bindEvents();
  updateUi = initUpdateUi({
    onAutoCheckChange: (autoCheck) => {
      if (!config) return;
      config.update = {
        ...(config.update ?? { autoCheck: true, ignoredVersion: "" }),
        autoCheck,
      };
      void persistConfig();
    },
  });
  renderSimBar();

  const [cfg, pets, metrics, sessions, petState, calls, account, growth, reminders] =
    await Promise.all([
      bridge.getConfig(),
      bridge.listPets(),
      bridge.getMetrics(),
      bridge.listSessions(),
      bridge.getPetState(),
      bridge.getRecentCalls(),
      bridge.getAccountProfile(),
      bridge.getGrowth(),
      bridge.listReminders(),
    ]);

  config = cfg;
  library = pets;
  syncFormFromConfig();
  resetReminderForm();
  renderRemindersList(reminders);
  renderAccountProfile(account);
  renderMetrics(metrics);
  renderGrowth(growth);
  renderSessions(sessions);
  renderSidebarState(petState);
  renderRecentCalls(calls);
  await refreshPreviews();
  await refreshEnvStatus();

  bridge.onConfigUpdate((next) => {
    config = next;
    if (document.hidden) {
      pendingConfigSync = true;
      return;
    }
    syncFormFromConfig();
    if (activeTab === "desktop-pet" || activeTab === "prompt-mascot") {
      void refreshPreviews();
    }
  });
  let lastQuotaAccountSyncAt = metrics.quota.updatedAt;
  bridge.onMetricsUpdate((next) => {
    latestMetrics = next;
    if (document.hidden) {
      pendingMetricsRender = true;
    } else if (activeTab === "metrics") {
      renderMetrics(next);
    }
    if (next.quota.updatedAt && next.quota.updatedAt !== lastQuotaAccountSyncAt) {
      lastQuotaAccountSyncAt = next.quota.updatedAt;
      void bridge.getAccountProfile().then((nextAcc) => renderAccountProfile(nextAcc));
    }
  });
  bridge.onGrowthUpdate((next) => {
    latestGrowth = next;
    if (document.hidden) {
      pendingGrowthRender = true;
      return;
    }
    renderGrowth(next);
  });
  bridge.onSessionsUpdate((next) => {
    latestSessions = next;
    if (document.hidden) {
      pendingSessionsRender = true;
      return;
    }
    if (activeTab === "sessions") renderSessions(next);
  });
  bridge.onCallsUpdate((next) => {
    latestCalls = next;
    if (document.hidden) {
      pendingCallsRender = true;
      return;
    }
    if (activeTab === "calls") renderRecentCalls(next);
  });
  bridge.onStateUpdate((next) => {
    latestPetState = next;
    if (document.hidden) {
      pendingStateRender = true;
      return;
    }
    renderSidebarState(next);
  });
  bridge.onRemindersUpdate((next) => {
    renderRemindersList(next);
  });
  bridge.onSwitchTab((tab) => switchTab(tab));
}

void bootstrap();
