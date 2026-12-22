/**
 * 多窗口生命周期与精准定位编排中心
 *
 * 管理的 6 类窗口：
 * 1. main          应用主界面（液态玻璃风格，关闭隐藏到托盘）
 * 2. desktopPet    桌面宠物浮窗（始终置顶、跨桌面/全屏可见、透明无边框）
 * 3. promptMascot  输入框上方轻量像素吉祥物（随 Swift 追踪器实时贴合宿主窗口）
 * 4. hoverCard     悬停指标浮卡（展示配额/用量/速率/耗时，不挡平时视线）
 * 5. dispatch      双击桌面宠弹出的快捷任务派发弹窗
 * 6. request       等待确认提醒弹窗（一键跳回 Antigravity 处理）
 */

import { app, BrowserWindow, screen } from "electron";
import path from "node:path";
import type {
  ActiveReminderAlert,
  AppConfig,
  CallHistoryEntry,
  CompanionGrowthSnapshot,
  DiagnosticLevel,
  HostWindowFrame,
  MetricsSnapshot,
  PendingAttentionPayload,
  PersonaBubblePayload,
  PetLibraryItem,
  PetStatePayload,
  ScheduledReminder,
  SessionSnapshot,
  TrackerSnapshot,
  UpdateStatusSnapshot,
} from "../src/shared/protocol";
import { computeMascotPosition, selectTrackedHostWindow } from "./window-tracker";

/** 窗口编排配置选项 */
export interface WindowManagerOptions {
  preloadPath: string;
  distDir: string;
  iconPath: string;
  getConfig: () => AppConfig;
  getLibrary: () => PetLibraryItem[];
  onDiagnostic?: (level: DiagnosticLevel, scope: string, message: string, detail?: string) => void;
}

/** 窗口管理器 */
export class WindowManager {
  private opts: WindowManagerOptions;
  private mainWin: BrowserWindow | null = null;
  private desktopPetWin: BrowserWindow | null = null;
  private promptMascotWin: BrowserWindow | null = null;
  private hoverCardWin: BrowserWindow | null = null;
  private dispatchWin: BrowserWindow | null = null;
  private requestWin: BrowserWindow | null = null;
  private reminderWin: BrowserWindow | null = null;

  private isQuitting = false;
  private hoverCardHeight = 292;
  private activeHoverKind: "desktop" | "mascot" = "desktop";
  private hoverCardBlurredAt = 0;
  private hoverCardOpenedAt = 0;
  private lastTrackedHost: HostWindowFrame | null = null;
  private isDraggingMascot = false;
  private lastMascotBoundsSig = "";
  private lastMascotFullScreen = false;
  private dispatchDialogOpen = false;
  private dispatchReturnBundleId = "";
  private dispatchOpenedAt = 0;
  private requestWinHeight = 230;
  private reminderWinHeight = 168;

  /**
   * 构造窗口管理器。
   * @param opts 窗口管理器初始化依赖
   */
  constructor(opts: WindowManagerOptions) {
    this.opts = opts;
  }

  /**
   * 写入窗口层诊断事件（若未注入诊断器则静默忽略）。
   * @param level 日志级别
   * @param message 日志消息
   * @param detail 可选明细
   * @returns 无返回值
   */
  private diag(level: DiagnosticLevel, message: string, detail?: string): void {
    this.opts.onDiagnostic?.(level, "window", message, detail);
  }

  /**
   * 为指定窗口挂载渲染进程崩溃、界面无响应与恢复监测，异常时自动记录诊断日志。
   * @param name 窗口名称标识
   * @param win 目标 BrowserWindow
   * @returns 无返回值
   */
  private attachWindowDiagnostics(name: string, win: BrowserWindow): void {
    win.on("unresponsive", () => {
      this.diag("WARN", `${name} 窗口无响应 (unresponsive)`);
    });
    win.on("responsive", () => {
      this.diag("INFO", `${name} 窗口已恢复响应 (responsive)`);
    });
    win.webContents.on("render-process-gone", (_e, details) => {
      this.diag(
        "ERROR",
        `${name} 渲染进程异常退出`,
        `reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });
    win.webContents.on("did-fail-load", (_e, code, desc) => {
      this.diag("ERROR", `${name} 页面加载失败`, `code=${code} desc=${desc}`);
    });
  }

  /**
   * 获取各窗口当前可见/聚焦状态摘要（供定期健康心跳与诊断面板排查）。
   * @returns 紧凑状态字符串
   */
  getWindowHealthSummary(): string {
    const fmt = (label: string, w: BrowserWindow | null): string => {
      if (!w || w.isDestroyed()) return `${label}:none`;
      const vis = w.isVisible() ? "vis" : "hid";
      const foc = w.isFocused() ? "/foc" : "";
      return `${label}:${vis}${foc}`;
    };
    return [
      fmt("main", this.mainWin),
      fmt("pet", this.desktopPetWin),
      fmt("mascot", this.promptMascotWin),
      fmt("hover", this.hoverCardWin),
      fmt("rem", this.reminderWin),
    ].join(" ");
  }

  /**
   * 休眠唤醒、显示器变更或用户手动触发时重置全部浮窗置顶层级与鼠标穿透，防止 macOS 跟踪区域失效导致点击无反应。
   * @param reason 触发原因标识
   * @returns 无返回值
   */
  recoverFloatingWindows(reason: string): void {
    this.diag("INFO", `执行浮窗状态自愈恢复`, `reason=${reason}`);
    this.hideHoverCard();

    const cfg = this.opts.getConfig();
    if (this.desktopPetWin && !this.desktopPetWin.isDestroyed() && cfg.desktopPet.visible) {
      const b = this.desktopPetWin.getBounds();
      const display = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
      const wa = display.workArea;
      const clampedX = Math.max(wa.x, Math.min(b.x, wa.x + wa.width - 48));
      const clampedY = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - 48));
      if (clampedX !== b.x || clampedY !== b.y) {
        this.desktopPetWin.setPosition(Math.round(clampedX), Math.round(clampedY), false);
      }
      this.applyDesktopPetTopmost(
        this.desktopPetWin,
        cfg.desktopPet.alwaysOnTop,
        cfg.desktopPet.visibleOnAllWorkspaces,
      );
      this.desktopPetWin.setIgnoreMouseEvents(true, { forward: true });
      if (!this.desktopPetWin.isVisible()) {
        this.desktopPetWin.showInactive();
      }
    }

    if (this.promptMascotWin && !this.promptMascotWin.isDestroyed() && this.promptMascotWin.isVisible()) {
      this.applyMascotTopmost(this.promptMascotWin);
      this.promptMascotWin.setIgnoreMouseEvents(true, { forward: true });
    }

    if (this.mainWin && !this.mainWin.isDestroyed() && this.mainWin.isVisible()) {
      if (process.platform === "darwin") {
        app.focus({ steal: true });
      }
      this.mainWin.focus();
    }
  }

  /**
   * 标记应用正在真正退出（防止 main 窗口拦截关闭）。
   * @returns 无返回值
   */
  markQuitting(): void {
    this.isQuitting = true;
  }

  /**
   * 获取当前追踪到的目标宿主窗口（供拖拽保存相对偏移使用）。
   * @returns 当前命中的宿主窗口帧
   */
  getLastTrackedHost(): HostWindowFrame | null {
    return this.lastTrackedHost;
  }

  /**
   * 设置输入框吉祥物是否正处于拖拽状态（拖拽期间暂停自动覆写坐标）。
   * @param dragging 是否拖拽中
   * @returns 无返回值
   */
  setMascotDragging(dragging: boolean): void {
    this.isDraggingMascot = dragging;
  }

  /**
   * 加载指定 HTML 页面到目标 BrowserWindow。
   * @param win 目标窗口
   * @param htmlFile HTML 文件名
   * @returns 无返回值
   */
  private loadPage(win: BrowserWindow, htmlFile: string): void {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) {
      void win.loadURL(`${devUrl}/${htmlFile}`);
    } else {
      void win.loadFile(path.join(this.opts.distDir, htmlFile));
    }
  }

  /**
   * 计算给定宠物与缩放倍率对应的浮窗尺寸（右侧留出像素气泡展示区）。
   * @param petId 宠物 ID
   * @param scale 缩放倍率
   * @param compact 是否紧凑模式（输入框吉祥物气泡更短）
   * @returns 窗口宽高
   */
  computePetWindowSize(
    petId: string,
    scale: number,
    compact: boolean,
  ): { width: number; height: number; petW: number; petH: number } {
    const lib = this.opts.getLibrary();
    const item = lib.find((p) => p.id === petId) ?? lib[0];
    const fw = item?.manifest.frame[0] ?? 192;
    const fh = item?.manifest.frame[1] ?? 208;
    const petW = Math.max(40, Math.round(fw * scale));
    const petH = Math.max(40, Math.round(fh * scale));
    const bubbleAllowance = compact ? 150 : 210;
    const width = petW + bubbleAllowance;
    const height = Math.max(petH + 10, compact ? 64 : 84);
    return { width, height, petW, petH };
  }

  /**
   * 创建或显示应用主控界面（Dashboard）。
   * @param tab 可选初始跳转 Tab 名称
   * @returns 主界面窗口实例
   */
  showMainWindow(tab?: string): BrowserWindow {
    this.hideHoverCard();
    if (this.mainWin && !this.mainWin.isDestroyed()) {
      if (this.mainWin.isMinimized()) this.mainWin.restore();
      if (process.platform === "darwin") {
        // 从非激活态 panel 浮窗或托盘唤起主界面时必须显式激活 NSApp，否则 macOS 可能停留在非 Key 状态导致 hover 与控件交互异常
        app.focus({ steal: true });
      }
      this.mainWin.show();
      this.mainWin.moveTop();
      this.mainWin.focus();
      this.diag("INFO", "显示并聚焦主界面", `tab=${tab || "current"} focused=${this.mainWin.isFocused()}`);
      if (tab) {
        this.mainWin.webContents.send("main:switch-tab", tab);
      }
      return this.mainWin;
    }

    const win = new BrowserWindow({
      width: 1020,
      height: 680,
      minWidth: 860,
      minHeight: 560,
      title: "Antigravity Pet",
      titleBarStyle: "hiddenInset",
      vibrancy: "hud",
      visualEffectState: "active",
      backgroundColor: "#00000000",
      icon: this.opts.iconPath,
      show: false,
      webPreferences: {
        preload: this.opts.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: false,
      },
    });

    this.mainWin = win;
    this.attachWindowDiagnostics("main", win);
    win.on("close", (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on("closed", () => {
      this.mainWin = null;
    });
    win.once("ready-to-show", () => {
      // 采用原生 macOS under-window 磨砂玻璃（NSVisualEffectView），保持窗口自身 100% 不透明以确保文字按钮锐利清晰
      win.setOpacity(1);
      if (process.platform === "darwin") {
        app.focus({ steal: true });
      }
      win.show();
      win.moveTop();
      win.focus();
      if (tab) {
        win.webContents.send("main:switch-tab", tab);
      }
    });

    this.loadPage(win, "index.html");
    return win;
  }

  /**
   * 检查主界面窗口当前是否可见并获得输入焦点。
   * @returns 主界面是否聚焦
   */
  isMainWindowFocused(): boolean {
    return Boolean(
      this.mainWin &&
        !this.mainWin.isDestroyed() &&
        this.mainWin.isVisible() &&
        this.mainWin.isFocused(),
    );
  }

  /**
   * 同步主界面底层原生磨砂材质（保持透明底色使 macOS under-window 液态玻璃生效，且不淡化文字）。
   * @returns 无返回值
   */
  syncMainWindowTheme(): void {
    if (this.mainWin && !this.mainWin.isDestroyed()) {
      this.mainWin.setBackgroundColor("#00000000");
      this.mainWin.setVibrancy("hud");
      this.mainWin.setOpacity(1);
    }
  }

  /**
   * 兼容保留接口（磨砂玻璃通透度现由渲染层背景材质透明通道控制，不整体淡化文字与按钮）。
   * @param _opacity 保留参数
   * @returns 无返回值
   */
  setMainWindowOpacity(_opacity: number): void {
    if (this.mainWin && !this.mainWin.isDestroyed()) {
      this.mainWin.setOpacity(1);
    }
  }

  /**
   * 同步桌面宠物窗口的存在性、置顶策略、尺寸与位置。
   * @returns 无返回值
   */
  syncDesktopPetWindow(): void {
    const cfg = this.opts.getConfig().desktopPet;
    if (!cfg.visible) {
      if (this.desktopPetWin && !this.desktopPetWin.isDestroyed()) {
        this.desktopPetWin.hide();
      }
      this.hideHoverCard();
      return;
    }

    const { width, height, petW } = this.computePetWindowSize(cfg.pet, cfg.scale, false);
    const display = screen.getPrimaryDisplay();
    const wa = display.workArea;
    const defaultX = Math.round(wa.x + wa.width - petW - 48);
    const defaultY = Math.round(wa.y + wa.height - height - 24);
    const pos = cfg.position ?? { x: defaultX, y: defaultY };

    if (!this.desktopPetWin || this.desktopPetWin.isDestroyed()) {
      const win = new BrowserWindow({
        width,
        height,
        x: pos.x,
        y: pos.y,
        type: process.platform === "darwin" ? "panel" : undefined,
        frame: false,
        transparent: true,
        hasShadow: false,
        resizable: false,
        movable: false,
        skipTaskbar: true,
        focusable: false,
        show: false,
        webPreferences: {
          preload: this.opts.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false,
        },
      });
      this.desktopPetWin = win;
      this.attachWindowDiagnostics("desktopPet", win);
      win.on("closed", () => {
        this.desktopPetWin = null;
      });
      win.once("ready-to-show", () => {
        this.applyDesktopPetTopmost(win, cfg.alwaysOnTop, cfg.visibleOnAllWorkspaces);
        win.setIgnoreMouseEvents(true, { forward: true });
        win.showInactive();
      });
      this.loadPage(win, "pet.html");
    } else {
      this.desktopPetWin.setContentSize(width, height);
      if (cfg.position) {
        this.desktopPetWin.setPosition(cfg.position.x, cfg.position.y, false);
      }
      this.applyDesktopPetTopmost(
        this.desktopPetWin,
        cfg.alwaysOnTop,
        cfg.visibleOnAllWorkspaces,
      );
      if (!this.desktopPetWin.isVisible()) {
        this.desktopPetWin.showInactive();
      }
    }
  }

  /**
   * 应用桌面宠物的 macOS 置顶层级与全屏/跨桌面可见性。
   * @param win 桌面宠窗口
   * @param alwaysOnTop 是否始终置顶
   * @param allWorkspaces 是否跨桌面空间及全屏上方可见
   * @returns 无返回值
   */
  private applyDesktopPetTopmost(
    win: BrowserWindow,
    alwaysOnTop: boolean,
    allWorkspaces: boolean,
  ): void {
    if (alwaysOnTop) {
      win.setAlwaysOnTop(true, allWorkspaces ? "screen-saver" : "floating", 1);
    } else {
      win.setAlwaysOnTop(false);
    }
    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(allWorkspaces, {
        visibleOnFullScreen: allWorkspaces,
        skipTransformProcessType: true,
      });
    }
  }

  /**
   * 为输入框吉祥物应用跨全屏空间置顶属性（不破坏「宿主切后台自动隐藏」语义，同时彻底解决 IDE 进入原生全屏后消失或被空间裁切的问题）。
   * @param win 吉祥物窗口
   * @returns 无返回值
   */
  private applyMascotTopmost(win: BrowserWindow): void {
    win.setAlwaysOnTop(true, "screen-saver", 1);
    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
  }

  /**
   * 同步输入框上方轻量像素吉祥物的创建、贴合坐标与显隐联动。
   * @param trackerSnap 最新的原生窗口追踪快照
   * @returns 无返回值
   */
  syncPromptMascotWindow(trackerSnap?: TrackerSnapshot): void {
    const cfg = this.opts.getConfig().promptMascot;
    if (!cfg.visible) {
      if (this.promptMascotWin && !this.promptMascotWin.isDestroyed()) {
        this.promptMascotWin.hide();
      }
      return;
    }

    const { width, height, petW } = this.computePetWindowSize(cfg.pet, cfg.scale, true);
    const host = trackerSnap
      ? selectTrackedHostWindow(trackerSnap, cfg.hostScope)
      : this.lastTrackedHost;
    if (trackerSnap) {
      this.lastTrackedHost = host;
    }

    if (!host) {
      if (this.promptMascotWin && !this.promptMascotWin.isDestroyed() && !cfg.forceAlwaysOnTop) {
        this.promptMascotWin.hide();
      }
      return;
    }

    const hostKey = host.client === "antigravity-ide" ? "antigravity-ide" : "antigravity";
    const anchor = cfg.anchors[hostKey];
    const rawPos = computeMascotPosition(host, anchor, width, height);
    const hostDisplay = screen.getDisplayNearestPoint({
      x: Math.round(host.x + host.width / 2),
      y: Math.round(host.y + host.height / 2),
    });
    const db = hostDisplay.bounds;
    const isHostFullScreen =
      host.width >= db.width - 8 && host.height >= db.height - 48;
    // 确保精灵本体始终落在当前屏幕可见边界内，不因全屏尺寸切换或右侧气泡留白被裁切
    const targetPos = {
      x: Math.round(Math.max(db.x, Math.min(rawPos.x, db.x + db.width - petW))),
      y: Math.round(Math.max(db.y, Math.min(rawPos.y, db.y + db.height - height))),
    };

    if (!this.promptMascotWin || this.promptMascotWin.isDestroyed()) {
      const win = new BrowserWindow({
        width,
        height,
        x: targetPos.x,
        y: targetPos.y,
        type: process.platform === "darwin" ? "panel" : undefined,
        frame: false,
        transparent: true,
        hasShadow: false,
        resizable: false,
        movable: false,
        skipTaskbar: true,
        focusable: false,
        show: false,
        webPreferences: {
          preload: this.opts.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false,
        },
      });
      this.promptMascotWin = win;
      this.attachWindowDiagnostics("promptMascot", win);
      this.lastMascotBoundsSig = `${targetPos.x},${targetPos.y},${width},${height}`;
      this.lastMascotFullScreen = isHostFullScreen;
      win.on("closed", () => {
        this.promptMascotWin = null;
        this.lastMascotBoundsSig = "";
      });
      win.once("ready-to-show", () => {
        this.applyMascotTopmost(win);
        win.setIgnoreMouseEvents(true, { forward: true });
        if (host.frontmost || cfg.forceAlwaysOnTop) {
          win.showInactive();
        }
      });
      this.loadPage(win, "mascot.html");
      return;
    }

    // 仅在坐标或尺寸确实变化时原子更新 bounds，避免每帧重复 setContentSize/setPosition 引发全屏动画期裁切
    const boundsSig = `${targetPos.x},${targetPos.y},${width},${height}`;
    if (!this.isDraggingMascot && boundsSig !== this.lastMascotBoundsSig) {
      this.lastMascotBoundsSig = boundsSig;
      this.promptMascotWin.setBounds(
        { x: targetPos.x, y: targetPos.y, width, height },
        false,
      );
    }

    // 当宿主窗口处于前台、开启强制置顶，或刚点击/拖拽吉祥物使本应用临时置前（且未切到主界面）时保持显示
    const frontBid = trackerSnap?.frontmostBundleId ?? "";
    const isOwnFloatingFrontmost =
      (frontBid === "" ||
        frontBid === "com.antigravity.pet" ||
        frontBid === "com.github.Electron") &&
      !this.isMainWindowFocused();
    const selfFocused =
      this.isDraggingMascot ||
      this.promptMascotWin.isFocused() ||
      (this.hoverCardWin?.isVisible() && this.activeHoverKind === "mascot") ||
      (isOwnFloatingFrontmost && this.promptMascotWin.isVisible());
    const shouldShow = host.visible && (host.frontmost || cfg.forceAlwaysOnTop || selfFocused);
    const fullScreenToggled = isHostFullScreen !== this.lastMascotFullScreen;
    this.lastMascotFullScreen = isHostFullScreen;

    if (shouldShow) {
      if (!this.promptMascotWin.isVisible() || fullScreenToggled) {
        this.applyMascotTopmost(this.promptMascotWin);
        this.promptMascotWin.showInactive();
        this.promptMascotWin.moveTop();
        if (fullScreenToggled) {
          this.diag(
            "INFO",
            `宿主切换${isHostFullScreen ? "全屏" : "窗口"}空间，已同步迁移输入框吉祥物`,
            `bounds=${boundsSig}`,
          );
        }
      }
    } else if (this.promptMascotWin.isVisible()) {
      this.promptMascotWin.hide();
    }
  }

  /**
   * 控制指定宠物浮窗透明区域是否穿透鼠标事件，避免空白气泡区遮挡下层应用点击。
   * @param kind 浮窗类型（desktop / mascot）
   * @param ignore 是否开启鼠标穿透
   * @returns 无返回值
   */
  setPetIgnoreMouseEvents(kind: "desktop" | "mascot", ignore: boolean): void {
    const win = kind === "desktop" ? this.desktopPetWin : this.promptMascotWin;
    if (!win || win.isDestroyed()) return;
    if (ignore) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  }

  /**
   * 移动指定宠物窗口的位置。
   * @param kind 窗口类型（desktop / mascot）
   * @param x 目标屏幕 X
   * @param y 目标屏幕 Y
   * @returns 无返回值
   */
  movePetWindow(kind: "desktop" | "mascot", x: number, y: number): void {
    const win = kind === "desktop" ? this.desktopPetWin : this.promptMascotWin;
    if (!win || win.isDestroyed()) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    win.setPosition(rx, ry, false);
    if (kind === "mascot") {
      const b = win.getBounds();
      this.lastMascotBoundsSig = `${rx},${ry},${b.width},${b.height}`;
    }
  }

  /**
   * 获取指定宠物窗口当前屏幕位置与尺寸。
   * @param kind 窗口类型
   * @returns 位置与尺寸对象
   */
  getPetWindowBounds(kind: "desktop" | "mascot"): Electron.Rectangle | null {
    const win = kind === "desktop" ? this.desktopPetWin : this.promptMascotWin;
    if (!win || win.isDestroyed()) return null;
    return win.getBounds();
  }

  /**
   * 单击宠物时切换显示/隐藏指标信息浮卡；再次单击或点击浮卡外部会自动收起。
   * @param kind 触发点击的宠物类型
   * @returns 无返回值
   */
  toggleInfoCardByClick(kind: "desktop" | "mascot"): void {
    const cfg = this.opts.getConfig();
    const enabled =
      kind === "desktop" ? cfg.desktopPet.hoverCardEnabled : cfg.promptMascot.hoverCardEnabled;
    if (!enabled) {
      this.hideHoverCard();
      return;
    }

    // 浮卡当前已显示，或刚刚因本次点击宠物触发 blur 收起（420ms 内，覆盖 280ms 双击判定窗），则执行收起防抖，不重复弹出
    const recentlyClosedByBlur =
      Date.now() - this.hoverCardBlurredAt < 420 && this.activeHoverKind === kind;
    if (
      (this.hoverCardWin && !this.hoverCardWin.isDestroyed() && this.hoverCardWin.isVisible() && this.activeHoverKind === kind) ||
      recentlyClosedByBlur
    ) {
      this.diag("INFO", "单击宠物收起指标浮卡", `kind=${kind} byBlur=${recentlyClosedByBlur}`);
      this.hideHoverCard();
      return;
    }

    this.activeHoverKind = kind;
    this.showHoverCardNear(kind);
  }

  /**
   * 兼容旧接口：隐藏浮卡（悬停不再自动触发弹出）。
   * @param _kind 宠物类型
   * @param visible 是否显示
   * @returns 无返回值
   */
  toggleHoverCard(_kind: "desktop" | "mascot", visible: boolean): void {
    if (!visible) {
      this.hideHoverCard();
    }
  }

  /**
   * 兼容旧接口（单击模式下点击外部失焦收起，无需悬停保持状态）。
   * @param _holding 忽略
   * @returns 无返回值
   */
  setHoverCardHeld(_holding: boolean): void {
    // 单击模式下由 blur 事件管理关闭
  }

  /**
   * 计算指标浮卡相对目标宠物的贴边坐标（补偿精灵画布顶部透明留白，防止弹窗与宠物间距过大）。
   * @param kind 参照宠物窗口类型
   * @param cardW 浮卡宽度
   * @param cardH 浮卡高度
   * @returns 计算出的屏幕坐标，若目标宠物不可见返回 null
   */
  private computeHoverCardRect(
    kind: "desktop" | "mascot",
    cardW: number,
    cardH: number,
  ): { x: number; y: number; width: number; height: number } | null {
    const anchorWin = kind === "desktop" ? this.desktopPetWin : this.promptMascotWin;
    if (!anchorWin || anchorWin.isDestroyed() || !anchorWin.isVisible()) return null;
    const anchorBounds = anchorWin.getBounds();
    const display = screen.getDisplayNearestPoint({ x: anchorBounds.x, y: anchorBounds.y });
    const wa = display.workArea;

    // 精灵表画布顶部预留约 24% 透明区用于弹跳与粒子，放上方时扣除此留白使间距稳定贴合
    const topVisualInset = kind === "desktop" ? Math.round(anchorBounds.height * 0.24) : 4;
    let x = anchorBounds.x;
    let y = anchorBounds.y + topVisualInset - cardH - 8;
    if (y < wa.y + 8) {
      y = anchorBounds.y + anchorBounds.height + 6;
    }
    if (x + cardW > wa.x + wa.width - 8) {
      x = wa.x + wa.width - cardW - 8;
    }
    if (x < wa.x + 8) {
      x = wa.x + 8;
    }
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: cardW,
      height: cardH,
    };
  }

  /**
   * 按浮卡内容实际高度动态调整悬停指标浮卡窗口尺寸并重新贴边定位，避免内容截断或下方留白拉大间距。
   * @param contentHeight 渲染页测得的内容总高度（px）
   * @returns 无返回值
   */
  resizeHoverCard(contentHeight: number): void {
    const nextH = Math.max(124, Math.min(460, Math.ceil(contentHeight)));
    const changed = Math.abs(nextH - this.hoverCardHeight) >= 2;
    this.hoverCardHeight = nextH;
    if (!this.hoverCardWin || this.hoverCardWin.isDestroyed()) return;

    const rect = this.computeHoverCardRect(this.activeHoverKind, 318, nextH);
    if (rect) {
      this.hoverCardWin.setBounds(rect, false);
    } else if (changed) {
      const b = this.hoverCardWin.getBounds();
      this.hoverCardWin.setBounds({ ...b, width: 318, height: nextH }, false);
    }
  }

  /**
   * 在目标宠物旁定位并显示悬停指标浮卡。
   * @param kind 参照宠物窗口类型
   * @returns 无返回值
   */
  private showHoverCardNear(kind: "desktop" | "mascot"): void {
    const rect = this.computeHoverCardRect(kind, 318, this.hoverCardHeight);
    if (!rect) {
      this.diag("WARN", "尝试弹出指标浮卡但锚点宠物不可见", `kind=${kind}`);
      return;
    }

    this.hoverCardOpenedAt = Date.now();

    if (!this.hoverCardWin || this.hoverCardWin.isDestroyed()) {
      const win = new BrowserWindow({
        width: rect.width,
        height: rect.height,
        x: rect.x,
        y: rect.y,
        type: process.platform === "darwin" ? "panel" : undefined,
        frame: false,
        transparent: true,
        hasShadow: true,
        resizable: false,
        skipTaskbar: true,
        focusable: true,
        show: false,
        webPreferences: {
          preload: this.opts.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false,
        },
      });
      this.hoverCardWin = win;
      this.attachWindowDiagnostics("hoverCard", win);
      win.on("closed", () => {
        this.hoverCardWin = null;
      });
      win.on("blur", () => {
        // 刚弹出 350ms 内的 macOS panel 焦点过渡抖动不自动隐藏，防止单击宠物后浮卡闪现即消失
        const elapsed = Date.now() - this.hoverCardOpenedAt;
        if (elapsed < 350) {
          this.diag("INFO", "忽略指标浮卡弹出初期焦点抖动 blur", `elapsed=${elapsed}ms`);
          return;
        }
        if (!win.isDestroyed() && win.isVisible()) {
          this.hoverCardBlurredAt = Date.now();
          win.hide();
        }
      });
      win.once("ready-to-show", () => {
        this.hoverCardOpenedAt = Date.now();
        const latestRect = this.computeHoverCardRect(this.activeHoverKind, 318, this.hoverCardHeight);
        if (latestRect) {
          win.setBounds(latestRect, false);
        }
        win.setAlwaysOnTop(true, "screen-saver", 2);
        if (process.platform === "darwin") {
          win.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
        }
        win.show();
        win.moveTop();
        win.focus();
        this.diag("INFO", "首次弹出指标浮卡", `kind=${kind} rect=${rect.x},${rect.y},${rect.width}x${rect.height}`);
      });
      this.loadPage(win, "hover-card.html");
    } else {
      this.hoverCardWin.setBounds(rect, false);
      this.hoverCardWin.setAlwaysOnTop(true, "screen-saver", 2);
      if (process.platform === "darwin") {
        this.hoverCardWin.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      }
      if (!this.hoverCardWin.isVisible()) {
        this.hoverCardWin.show();
      }
      this.hoverCardWin.moveTop();
      this.hoverCardWin.focus();
      this.diag("INFO", "重新弹出指标浮卡", `kind=${kind} rect=${rect.x},${rect.y},${rect.width}x${rect.height}`);
    }
  }

  /**
   * 获取当前指标浮卡归属的宠物来源（desktop / mascot）。
   * @returns 当前激活浮卡的来源类型
   */
  getActiveHoverKind(): "desktop" | "mascot" {
    return this.activeHoverKind;
  }

  /**
   * 判断指定窗口是否为指标浮卡窗口。
   * @param win 目标 BrowserWindow
   * @returns 是否为 hoverCardWin
   */
  isHoverCardWindow(win: BrowserWindow | null): boolean {
    return Boolean(win && this.hoverCardWin && win.id === this.hoverCardWin.id);
  }

  /**
   * 隐藏悬停指标浮卡。
   * @returns 无返回值
   */
  hideHoverCard(): void {
    if (this.hoverCardWin && !this.hoverCardWin.isDestroyed() && this.hoverCardWin.isVisible()) {
      this.hoverCardWin.hide();
    }
  }

  /**
   * 标记快捷派发弹窗是否正打开原生目录选择器（防止失焦自动关闭）。
   * @param open 是否打开系统目录选择器
   * @returns 无返回值
   */
  setDispatchDialogOpen(open: boolean): void {
    this.dispatchDialogOpen = open;
  }

  /**
   * 同步判断当前鼠标是否位于任意宠物/浮卡/快捷弹窗区域内（用于消除 macOS activate 异步竞态）。
   * @returns 鼠标是否在浮窗内
   */
  isCursorOverFloatingWindow(): boolean {
    const pt = screen.getCursorScreenPoint();
    const floatingWins = [
      this.desktopPetWin,
      this.promptMascotWin,
      this.hoverCardWin,
      this.dispatchWin,
      this.requestWin,
      this.reminderWin,
    ];
    for (const win of floatingWins) {
      if (!win || win.isDestroyed() || !win.isVisible()) continue;
      const b = win.getBounds();
      if (pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height) {
        return true;
      }
    }
    return false;
  }

  /**
   * 获取关闭快捷派发弹窗后应归还焦点的前一个应用 Bundle ID。
   * @returns Bundle ID（若是从主界面打开的则为空串）
   */
  consumeDispatchReturnBundleId(): string {
    const bid = this.dispatchReturnBundleId;
    this.dispatchReturnBundleId = "";
    return bid;
  }

  /**
   * 判断某个窗口是否是快捷派发弹窗。
   * @param win 目标 BrowserWindow
   * @returns 是否为 dispatchWin
   */
  isDispatchWindow(win: BrowserWindow | null): boolean {
    return Boolean(win && this.dispatchWin && win.id === this.dispatchWin.id);
  }

  /**
   * 打开双击桌面宠触发的「快捷派发任务」悬浮弹窗。
   * @param returnBundleId 弹窗打开前的前台应用 Bundle ID（用于关闭时平滑归还焦点）
   * @returns 无返回值
   */
  openDispatchWindow(returnBundleId = ""): void {
    this.dispatchOpenedAt = Date.now();
    this.dispatchReturnBundleId =
      returnBundleId && returnBundleId !== "com.antigravity.pet" ? returnBundleId : "";

    // 关闭可能展开的指标浮卡，避免两张浮窗争夺焦点
    this.hideHoverCard();

    const winW = 560;
    const winH = 412;
    const petBounds = this.desktopPetWin && !this.desktopPetWin.isDestroyed()
      ? this.desktopPetWin.getBounds()
      : null;
    const display = petBounds
      ? screen.getDisplayNearestPoint({ x: petBounds.x, y: petBounds.y })
      : screen.getPrimaryDisplay();
    const wa = display.workArea;

    let x = Math.round(wa.x + (wa.width - winW) / 2);
    let y = Math.round(wa.y + (wa.height - winH) / 2);
    if (petBounds) {
      x = Math.max(wa.x + 16, Math.min(petBounds.x - 100, wa.x + wa.width - winW - 16));
      y = Math.max(wa.y + 16, Math.min(petBounds.y - winH - 12, wa.y + wa.height - winH - 16));
    }

    if (this.dispatchWin && !this.dispatchWin.isDestroyed()) {
      this.dispatchWin.setPosition(x, y, false);
      this.dispatchWin.setAlwaysOnTop(true, "screen-saver", 2);
      if (process.platform === "darwin") {
        this.dispatchWin.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      }
      this.dispatchWin.show();
      this.dispatchWin.focus();
      return;
    }

    const win = new BrowserWindow({
      width: winW,
      height: winH,
      x,
      y,
      type: process.platform === "darwin" ? "panel" : undefined,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
      show: false,
      webPreferences: {
        preload: this.opts.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: false,
      },
    });
    this.dispatchWin = win;
    win.on("closed", () => {
      this.dispatchWin = null;
    });
    win.on("blur", () => {
      // 刚弹出 500ms 内的焦点过渡抖动不自动关闭，防止闪现后立刻消失
      if (Date.now() - this.dispatchOpenedAt < 500) return;
      if (!this.dispatchDialogOpen && !win.isDestroyed()) win.hide();
    });
    win.once("ready-to-show", () => {
      this.dispatchOpenedAt = Date.now();
      win.setAlwaysOnTop(true, "screen-saver", 2);
      if (process.platform === "darwin") {
        win.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      }
      win.show();
      win.focus();
    });
    this.loadPage(win, "dispatch.html");
  }

  /**
   * 按内容实际高度动态调整待确认提醒弹窗尺寸，防止多选项或长命令被裁切。
   * @param height 目标高度（px）
   * @returns 无返回值
   */
  resizeAttentionWindow(height: number): void {
    const clamped = Math.max(170, Math.min(440, Math.ceil(height)));
    this.requestWinHeight = clamped;
    if (!this.requestWin || this.requestWin.isDestroyed()) return;
    const petBounds =
      this.desktopPetWin && !this.desktopPetWin.isDestroyed()
        ? this.desktopPetWin.getBounds()
        : null;
    const display = petBounds
      ? screen.getDisplayNearestPoint({ x: petBounds.x, y: petBounds.y })
      : screen.getPrimaryDisplay();
    const wa = display.workArea;
    const winW = 376;
    let x = Math.round(wa.x + wa.width - winW - 24);
    let y = Math.round(wa.y + wa.height - clamped - 190);
    if (petBounds) {
      x = Math.max(wa.x + 12, Math.min(petBounds.x - 40, wa.x + wa.width - winW - 12));
      y = petBounds.y - clamped - 10;
      if (y < wa.y + 12) {
        y = Math.min(wa.y + wa.height - clamped - 12, petBounds.y + petBounds.height + 10);
      }
    }
    this.requestWin.setBounds(
      { x: Math.round(x), y: Math.round(y), width: winW, height: clamped },
      false,
    );
  }

  /**
   * 显示或隐藏「等待确认 / 工具审批」提醒弹窗（不抢焦点，支持选项预览与工具一键审批）。
   * @param payload 待确认载荷，传 null 表示关闭弹窗
   * @returns 无返回值
   */
  syncAttentionWindow(payload: PendingAttentionPayload | null): void {
    if (!payload) {
      if (this.requestWin && !this.requestWin.isDestroyed()) {
        this.requestWin.hide();
      }
      return;
    }

    const winW = 376;
    const winH = this.requestWinHeight;
    const petBounds = this.desktopPetWin && !this.desktopPetWin.isDestroyed()
      ? this.desktopPetWin.getBounds()
      : null;
    const display = petBounds
      ? screen.getDisplayNearestPoint({ x: petBounds.x, y: petBounds.y })
      : screen.getPrimaryDisplay();
    const wa = display.workArea;

    let x = Math.round(wa.x + wa.width - winW - 24);
    let y = Math.round(wa.y + wa.height - winH - 190);
    if (petBounds) {
      x = Math.max(wa.x + 12, Math.min(petBounds.x - 40, wa.x + wa.width - winW - 12));
      y = petBounds.y - winH - 10;
      if (y < wa.y + 12) {
        y = Math.min(wa.y + wa.height - winH - 12, petBounds.y + petBounds.height + 10);
      }
    }

    if (!this.requestWin || this.requestWin.isDestroyed()) {
      const win = new BrowserWindow({
        width: winW,
        height: winH,
        x: Math.round(x),
        y: Math.round(y),
        type: process.platform === "darwin" ? "panel" : undefined,
        frame: false,
        transparent: true,
        resizable: false,
        skipTaskbar: true,
        focusable: true,
        show: false,
        webPreferences: {
          preload: this.opts.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false,
        },
      });
      this.requestWin = win;
      win.on("closed", () => {
        this.requestWin = null;
      });
      win.once("ready-to-show", () => {
        win.setAlwaysOnTop(true, "screen-saver", 3);
        if (process.platform === "darwin") {
          win.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
        }
        win.showInactive();
      });
      this.loadPage(win, "request.html");
    } else {
      this.requestWin.setBounds(
        { x: Math.round(x), y: Math.round(y), width: winW, height: winH },
        false,
      );
      this.requestWin.webContents.send("attention:updated", payload);
      this.requestWin.setAlwaysOnTop(true, "screen-saver", 3);
      if (process.platform === "darwin") {
        this.requestWin.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      }
      if (!this.requestWin.isVisible()) {
        this.requestWin.showInactive();
      }
    }
  }

  /**
   * 按定时提醒卡片实际高度动态调整浮窗尺寸并贴合在桌宠正上方。
   * @param height 目标高度（px）
   * @returns 无返回值
   */
  resizeReminderWindow(height: number): void {
    const clamped = Math.max(136, Math.min(320, Math.ceil(height)));
    this.reminderWinHeight = clamped;
    if (!this.reminderWin || this.reminderWin.isDestroyed()) return;
    const bounds = this.computeFloatingAlertBounds(348, clamped);
    this.reminderWin.setBounds(bounds, false);
  }

  /**
   * 计算贴合在桌面宠物正上方的通知卡片坐标（若桌宠隐藏则自动落在屏幕右上角安全区）。
   * @param winW 卡片宽度
   * @param winH 卡片高度
   * @returns 屏幕坐标与尺寸
   */
  private computeFloatingAlertBounds(winW: number, winH: number): Electron.Rectangle {
    const petBounds =
      this.desktopPetWin && !this.desktopPetWin.isDestroyed() && this.desktopPetWin.isVisible()
        ? this.desktopPetWin.getBounds()
        : null;
    const display = petBounds
      ? screen.getDisplayNearestPoint({ x: petBounds.x, y: petBounds.y })
      : screen.getPrimaryDisplay();
    const wa = display.workArea;

    let x = Math.round(wa.x + wa.width - winW - 20);
    let y = Math.round(wa.y + 20);
    if (petBounds) {
      x = Math.max(wa.x + 12, Math.min(petBounds.x - 32, wa.x + wa.width - winW - 12));
      y = petBounds.y - winH - 12;
      if (y < wa.y + 12) {
        y = Math.min(wa.y + wa.height - winH - 12, petBounds.y + petBounds.height + 10);
      }
    }
    return { x: Math.round(x), y: Math.round(y), width: winW, height: winH };
  }

  /**
   * 显示或隐藏「定时事件到点」专属浮窗（常驻直至用户点选「知道了」或「5 分钟后」）。
   * @param alerts 当前活跃待确认提醒列表，为空时自动隐藏窗口
   * @returns 无返回值
   */
  syncReminderWindow(alerts: ActiveReminderAlert[]): void {
    if (!alerts || alerts.length === 0) {
      if (this.reminderWin && !this.reminderWin.isDestroyed()) {
        this.reminderWin.hide();
      }
      return;
    }

    const bounds = this.computeFloatingAlertBounds(348, this.reminderWinHeight);
    if (!this.reminderWin || this.reminderWin.isDestroyed()) {
      const win = new BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        type: process.platform === "darwin" ? "panel" : undefined,
        frame: false,
        transparent: true,
        resizable: false,
        skipTaskbar: true,
        focusable: true,
        show: false,
        webPreferences: {
          preload: this.opts.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false,
        },
      });
      this.reminderWin = win;
      win.on("closed", () => {
        this.reminderWin = null;
      });
      win.once("ready-to-show", () => {
        win.setAlwaysOnTop(true, "screen-saver", 4);
        if (process.platform === "darwin") {
          win.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
        }
        win.showInactive();
      });
      this.loadPage(win, "reminder.html");
    } else {
      this.reminderWin.setBounds(bounds, false);
      this.reminderWin.webContents.send("reminders:alerts-updated", alerts);
      this.reminderWin.setAlwaysOnTop(true, "screen-saver", 4);
      if (process.platform === "darwin") {
        this.reminderWin.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      }
      if (!this.reminderWin.isVisible()) {
        this.reminderWin.showInactive();
      }
    }
  }

  /**
   * 向全部已存活渲染窗口广播状态、配置、指标或会话更新。
   * @param channel IPC 事件通道名
   * @param payload 推送数据
   * @returns 无返回值
   */
  broadcast(
    channel:
      | "pet:state"
      | "pet:persona-bubble"
      | "config:updated"
      | "metrics:updated"
      | "growth:updated"
      | "sessions:updated"
      | "attention:updated"
      | "reminders:updated"
      | "reminders:alerts-updated"
      | "calls:updated"
      | "update:status",
    payload:
      | PetStatePayload
      | PersonaBubblePayload
      | AppConfig
      | MetricsSnapshot
      | CompanionGrowthSnapshot
      | SessionSnapshot[]
      | PendingAttentionPayload
      | ScheduledReminder[]
      | ActiveReminderAlert[]
      | CallHistoryEntry[]
      | UpdateStatusSnapshot
      | null,
  ): void {
    const all = [
      this.mainWin,
      this.desktopPetWin,
      this.promptMascotWin,
      this.hoverCardWin,
      this.dispatchWin,
      this.requestWin,
      this.reminderWin,
    ];
    for (const win of all) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  }

  /**
   * 应用退出前关闭全部子窗口。
   * @returns 无返回值
   */
  destroyAll(): void {
    this.isQuitting = true;
    const all = [
      this.hoverCardWin,
      this.dispatchWin,
      this.requestWin,
      this.reminderWin,
      this.promptMascotWin,
      this.desktopPetWin,
      this.mainWin,
    ];
    for (const win of all) {
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    }
  }
}

/**
 * 解析打包态与开发态下的资源根路径。
 * @returns 静态资源、Hook 脚本、Swift 工具与渲染构建产物目录
 */
export function resolveAppPaths(): {
  assetsDir: string;
  builtinPetsDir: string;
  iconPath: string;
  hookScriptPath: string;
  trackerBinPath: string;
  distDir: string;
  preloadPath: string;
} {
  const isPackaged = app.isPackaged;
  const projectRoot = path.resolve(__dirname, "..", "..");
  const root = isPackaged ? process.resourcesPath : projectRoot;
  const distDir = isPackaged
    ? path.join(app.getAppPath(), "dist")
    : path.join(projectRoot, "dist");

  return {
    assetsDir: path.join(root, "assets"),
    builtinPetsDir: path.join(root, "assets", "pets"),
    iconPath: path.join(root, "assets", "icon.png"),
    hookScriptPath: path.join(root, "hook", "hook-bridge.mjs"),
    trackerBinPath: isPackaged
      ? path.join(root, "native", "window-tracker")
      : path.join(root, "native", "bin", "window-tracker"),
    distDir,
    preloadPath: path.join(__dirname, "preload.js"),
  };
}
