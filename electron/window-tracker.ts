/**
 * 原生 Swift 窗口追踪助手进程管理与宿主窗口激活服务
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import type {
  HostAnchorOffset,
  HostClientType,
  HostScope,
  HostWindowFrame,
  TrackerSnapshot,
} from "../src/shared/protocol";

/** 客户端类型到 macOS Bundle ID 的映射 */
export const CLIENT_TO_BUNDLE_ID: Record<"antigravity" | "antigravity-ide", string> = {
  antigravity: "com.google.antigravity",
  "antigravity-ide": "com.google.antigravity-ide",
};

/**
 * 按宿主范围筛选出当前最适合贴合显示输入框吉祥物的宿主窗口。
 * @param snapshot 窗口追踪器快照
 * @param scope 用户配置的宿主兼容范围
 * @returns 命中的宿主窗口帧，无可见目标时返回 null
 */
export function selectTrackedHostWindow(
  snapshot: TrackerSnapshot,
  scope: HostScope,
): HostWindowFrame | null {
  const candidates = snapshot.windows.filter((w) => {
    if (!w.visible || w.minimized || w.width < 200 || w.height < 180) return false;
    if (scope === "both") return true;
    return w.client === scope;
  });
  if (candidates.length === 0) return null;
  // 优先返回处于前台的宿主窗口
  const front = candidates.find((w) => w.frontmost);
  return front ?? candidates[0];
}

/**
 * 根据宿主窗口边界与用户保存的锚点偏移，计算输入框吉祥物窗口的屏幕左上角坐标。
 * @param host 宿主窗口边界
 * @param anchor 锚点预设与微调偏移
 * @param mascotWidth 吉祥物窗口宽度
 * @param mascotHeight 吉祥物窗口高度
 * @returns 计算出的屏幕坐标
 */
export function computeMascotPosition(
  host: HostWindowFrame,
  anchor: HostAnchorOffset,
  mascotWidth: number,
  mascotHeight: number,
): { x: number; y: number } {
  let baseX: number;
  if (anchor.preset === "bottom-left") {
    baseX = host.x + 24;
  } else if (anchor.preset === "bottom-right") {
    baseX = host.x + host.width - mascotWidth;
  } else {
    baseX = host.x + host.width / 2 - mascotWidth / 2;
  }
  const baseY = host.y + host.height - mascotHeight;
  return {
    x: Math.round(baseX + anchor.offsetX),
    y: Math.round(baseY + anchor.offsetY),
  };
}

/**
 * 根据拖拽后的吉祥物绝对屏幕坐标，反推并保存为相对当前宿主窗口的偏移量。
 * @param host 宿主窗口边界
 * @param preset 当前锚点预设
 * @param screenX 拖拽结束后的窗口 X
 * @param screenY 拖拽结束后的窗口 Y
 * @param mascotWidth 吉祥物窗口宽度
 * @param mascotHeight 吉祥物窗口高度
 * @returns 新的偏移量
 */
export function computeAnchorOffsetFromScreen(
  host: HostWindowFrame,
  preset: HostAnchorOffset["preset"],
  screenX: number,
  screenY: number,
  mascotWidth: number,
  mascotHeight: number,
): HostAnchorOffset {
  let baseX: number;
  if (preset === "bottom-left") {
    baseX = host.x + 24;
  } else if (preset === "bottom-right") {
    baseX = host.x + host.width - mascotWidth;
  } else {
    baseX = host.x + host.width / 2 - mascotWidth / 2;
  }
  const baseY = host.y + host.height - mascotHeight;
  return {
    preset,
    offsetX: Math.round(screenX - baseX),
    offsetY: Math.round(screenY - baseY),
  };
}

/** 原生 Swift 窗口追踪助手包装器 */
export class NativeWindowTracker {
  private binPath: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private latest: TrackerSnapshot = {
    accessibilityGranted: false,
    frontmostBundleId: "",
    windows: [],
  };
  /** 记录桌宠自身短暂抢焦前的上一个非本应用前台 Bundle ID，用于双击智能判定 */
  private lastNonPetFrontmostBundleId = "";
  private onSnapshot: (snapshot: TrackerSnapshot) => void;

  /**
   * 构造原生窗口追踪助手。
   * @param binPath window-tracker 可执行文件绝对路径
   * @param onSnapshot 窗口坐标/前台变更回调
   */
  constructor(binPath: string, onSnapshot: (snapshot: TrackerSnapshot) => void) {
    this.binPath = binPath;
    this.onSnapshot = onSnapshot;
  }

  /**
   * 启动 Swift 窗口追踪子进程。
   * @returns 是否成功启动
   */
  start(): boolean {
    if (!fs.existsSync(this.binPath)) {
      console.error("[antigravity-pet] 未找到窗口追踪二进制:", this.binPath);
      return false;
    }
    this.stop();
    const proc = spawn(this.binPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;

    let buf = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          try {
            const snap = JSON.parse(line) as TrackerSnapshot;
            this.latest = snap;
            if (
              snap.frontmostBundleId &&
              snap.frontmostBundleId !== "com.antigravity.pet" &&
              snap.frontmostBundleId !== "com.github.Electron"
            ) {
              this.lastNonPetFrontmostBundleId = snap.frontmostBundleId;
            }
            this.onSnapshot(snap);
          } catch {
            // 忽略解析异常行
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    proc.on("exit", () => {
      if (this.proc === proc) {
        this.proc = null;
      }
    });
    return true;
  }

  /**
   * 停止追踪子进程。
   * @returns 无返回值
   */
  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // 忽略关闭异常
      }
      this.proc = null;
    }
  }

  /**
   * 查询追踪子进程是否在运行中。
   * @returns 是否存活
   */
  isRunning(): boolean {
    return this.proc !== null && !this.proc.killed;
  }

  /**
   * 获取最近一次窗口追踪快照。
   * @returns TrackerSnapshot
   */
  getSnapshot(): TrackerSnapshot {
    return this.latest;
  }

  /**
   * 激活并前置指定宿主应用窗口（若未运行则拉起）。
   * @param client 目标宿主客户端类型
   * @returns 无返回值
   */
  activateHost(client: HostClientType): void {
    const target: "antigravity" | "antigravity-ide" =
      client === "antigravity-ide" ? "antigravity-ide" : "antigravity";
    const bundleId = CLIENT_TO_BUNDLE_ID[target];
    this.sendCommand({ cmd: "activate", bundleId, reopen: true });
  }

  /**
   * 按指定 Bundle ID 恢复先前的前台应用焦点（用于关闭独立弹窗后平滑归还焦点，不误弹主界面）。
   * @param bundleId 目标应用 Bundle ID
   * @returns 无返回值
   */
  activateByBundleId(bundleId: string): void {
    if (!bundleId || bundleId === "com.antigravity.pet") return;
    this.sendCommand({ cmd: "activate", bundleId, reopen: false });
  }

  /**
   * 主动向 Swift 助手发送 ping，强制刷新当前窗口与辅助功能权限快照。
   * @returns 无返回值
   */
  ping(): void {
    this.sendCommand({ cmd: "ping" });
  }

  /**
   * 触发 macOS 原生辅助功能权限授权提示框。
   * @returns 无返回值
   */
  requestAccessibilityPrompt(): void {
    this.sendCommand({ cmd: "prompt_accessibility" });
  }

  /**
   * 判断任一目标宿主客户端当前是否位于前台。
   * @returns 是否在前台
   */
  isAnyHostFrontmost(): boolean {
    return (
      this.latest.frontmostBundleId === CLIENT_TO_BUNDLE_ID.antigravity ||
      this.latest.frontmostBundleId === CLIENT_TO_BUNDLE_ID["antigravity-ide"]
    );
  }

  /**
   * 判断目标范围的宿主窗口当前是否正处于用户前台视野中（未最小化且非主界面抢焦）。
   * 兼容双击桌宠第 1 下导致焦点短暂落到桌宠面板时的竞态判定。
   * @param scope 桌面宠物监听的宿主范围
   * @param isMainDashboardFocused 桌宠应用主界面当前是否获得焦点
   * @returns 当前是否正停留在宿主界面
   */
  isHostFrontmost(scope: HostScope, isMainDashboardFocused: boolean): boolean {
    if (isMainDashboardFocused) return false;
    const rawFront = this.latest.frontmostBundleId;
    const effectiveFront =
      rawFront === "com.antigravity.pet" || rawFront === "com.github.Electron"
        ? this.lastNonPetFrontmostBundleId
        : rawFront;
    if (!effectiveFront) return false;

    const matchAntigravity = effectiveFront === CLIENT_TO_BUNDLE_ID.antigravity;
    const matchIde = effectiveFront === CLIENT_TO_BUNDLE_ID["antigravity-ide"];
    const inScope =
      scope === "antigravity"
        ? matchAntigravity
        : scope === "antigravity-ide"
          ? matchIde
          : matchAntigravity || matchIde;
    if (!inScope) return false;

    // 若窗口追踪器已明确捕获到该宿主窗口被最小化或隐藏，仍视为不在宿主界面（需唤起还原）
    const win = this.latest.windows.find((w) => w.bundleId === effectiveFront);
    if (win && (win.minimized || !win.visible)) {
      return false;
    }
    return true;
  }

  /**
   * 向 Swift 助手标准输入发送 JSON 指令。
   * @param payload 指令对象
   * @returns 无返回值
   */
  private sendCommand(payload: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // 忽略管道写入异常
    }
  }
}
