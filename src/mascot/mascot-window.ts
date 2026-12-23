/**
 * 客户端输入框上方轻量像素吉祥物控制器（mascot.html）
 *
 * 与桌面宠物完全独立配置：
 * - 支持独立选角（默认内置紧凑 atom-bot）、独立缩放与透明度
 * - 自动跟随 Antigravity / Antigravity IDE 窗口底部贴合
 * - 支持直接拖拽微调位置，自动按宿主 Bundle ID 持久化相对偏移
 */

import { SpriteAnimator } from "../shared/animator";
import { getBridge, installRendererErrorReporter } from "../shared/bridge";
import type {
  AppConfig,
  PersonaBubblePayload,
  PetLibraryItem,
  PetStateName,
  PetStatePayload,
} from "../shared/protocol";
import { STATE_COLORS, STATE_LABELS } from "../shared/tool-labels";

const DRAG_THRESHOLD = 4;
const bridge = getBridge();
installRendererErrorReporter("mascot");
const canvas = document.getElementById("mascot-canvas") as HTMLCanvasElement;
const bubbleEl = document.getElementById("mini-bubble") as HTMLDivElement;
const dotEl = document.getElementById("mini-dot") as HTMLSpanElement;
const textEl = document.getElementById("mini-text") as HTMLSpanElement;

let animator: SpriteAnimator | null = null;
let config: AppConfig | null = null;
let library: PetLibraryItem[] = [];
let loadedPetId = "";
let latestState: PetStatePayload = {
  state: "idle",
  detailText: "空闲",
  client: "antigravity",
  hostFrontmost: false,
  lowQuota: false,
  updatedAt: Date.now(),
};
let hideTimer: number | null = null;
let mouseEventsIgnored = true;
let isHovering = false;
let isDragging = false;

/**
 * 同步输入框吉祥物浮窗的鼠标穿透状态（去重避免重复 IPC）。
 * @param ignore 是否开启穿透
 * @returns 无返回值
 */
function setMouseIgnore(ignore: boolean): void {
  if (mouseEventsIgnored === ignore) return;
  mouseEventsIgnored = ignore;
  void bridge.setIgnoreMouseEvents("mascot", ignore);
}

/**
 * 调整紧凑气泡位置紧贴精灵右侧。
 * @returns 无返回值
 */
function positionBubble(): void {
  const rect = canvas.getBoundingClientRect();
  bubbleEl.style.left = `${Math.round(rect.width + 6)}px`;
}

/**
 * 按当前状态与交互态应用吉祥物不透明度（休眠时按 sleepOpacity 衰减；鼠标悬停或拖拽期间恢复为活动透明度）。
 * @param state 当前有效状态
 * @returns 无返回值
 */
function applyOpacity(state: PetStateName): void {
  if (!config) return;
  const base = config.promptMascot.opacity;
  const shouldDim = state === "sleep" && !isHovering && !isDragging;
  const eff = shouldDim ? base * config.promptMascot.sleepOpacity : base;
  canvas.style.opacity = String(Math.max(0.05, Math.min(1, eff)));
}

/**
 * 加载或更新吉祥物精灵资源。
 * @param petId 选中的宠物 ID
 * @returns Promise<void>
 */
async function ensureMascotLoaded(petId: string): Promise<void> {
  if (!config) return;
  if (library.length === 0) {
    library = await bridge.listPets();
  }
  const item = library.find((p) => p.id === petId) ?? library[0];
  if (!item) return;

  if (!animator) {
    animator = new SpriteAnimator(canvas, config.promptMascot.scale);
  }
  if (loadedPetId !== item.id) {
    loadedPetId = item.id;
    await animator.load(item.manifest, item.sheetUrl);
  } else {
    animator.applyScale(config.promptMascot.scale);
  }
  positionBubble();
  animator.setState(latestState.state, false);
  applyOpacity(latestState.state);
}

/**
 * 刷新紧凑气泡状态。
 * @param payload 状态载荷
 * @param force 是否强制短时展示
 * @returns 无返回值
 */
function renderBubble(payload: PetStatePayload, force = false): void {
  if (!config || !config.promptMascot.bubbleEnabled) {
    bubbleEl.classList.remove("visible");
    return;
  }
  const label =
    config.promptMascot.showToolDetail && payload.detailText
      ? payload.detailText
      : STATE_LABELS[payload.state] || payload.state;

  textEl.textContent = label;
  dotEl.style.background = STATE_COLORS[payload.state] || "#8e8e93";
  positionBubble();

  const shouldAlwaysShow = payload.state !== "idle" && payload.state !== "sleep";
  if (force || shouldAlwaysShow) {
    bubbleEl.classList.add("visible");
    if (hideTimer) window.clearTimeout(hideTimer);
    if (!shouldAlwaysShow) {
      hideTimer = window.setTimeout(() => {
        bubbleEl.classList.remove("visible");
      }, 2400);
    }
  } else {
    bubbleEl.classList.remove("visible");
  }
}

/**
 * 绑定吉祥物拖拽微调与互动手势。
 * @returns 无返回值
 */
function bindInteractions(): void {
  let pointerDown = false;
  let posReady = false;
  let startScreenX = 0;
  let startScreenY = 0;
  let winStartX = 0;
  let winStartY = 0;
  let lastTargetX = 0;
  let lastTargetY = 0;
  let lastPlainClickAt = 0;
  const DOUBLE_CLICK_WINDOW_MS = 300;

  /** 重置拖拽状态，避免跨窗失焦导致后续点击无响应，并同步悬停透明度 */
  const resetPointerState = (): void => {
    const wasDragging = isDragging;
    pointerDown = false;
    posReady = false;
    isDragging = false;
    lastPlainClickAt = 0;
    if (wasDragging) {
      void bridge.movePetWindow("mascot", lastTargetX, lastTargetY, true);
      if (!canvas.matches(":hover")) {
        isHovering = false;
        setMouseIgnore(true);
      }
    } else if (!canvas.matches(":hover")) {
      isHovering = false;
    }
    applyOpacity(latestState.state);
  };

  canvas.addEventListener("mousedown", async (e) => {
    if (e.button === 2) return;
    pointerDown = true;
    posReady = false;
    isDragging = false;
    startScreenX = e.screenX;
    startScreenY = e.screenY;
    const pos = await bridge.getWindowPosition("mascot");
    if (!pointerDown) return;
    if (pos) {
      winStartX = pos.x;
      winStartY = pos.y;
      lastTargetX = pos.x;
      lastTargetY = pos.y;
      posReady = true;
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (pointerDown && e.buttons === 0) {
      resetPointerState();
      return;
    }
    if (!pointerDown || !posReady) return;
    const dx = e.screenX - startScreenX;
    const dy = e.screenY - startScreenY;
    if (!isDragging && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
      isDragging = true;
      applyOpacity(latestState.state);
      void bridge.setHoverCardVisible("mascot", false);
    }
    if (isDragging) {
      lastTargetX = winStartX + dx;
      lastTargetY = winStartY + dy;
      void bridge.movePetWindow("mascot", lastTargetX, lastTargetY, false);
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!pointerDown) return;
    pointerDown = false;
    posReady = false;
    if (isDragging) {
      isDragging = false;
      lastPlainClickAt = 0;
      void bridge.movePetWindow("mascot", lastTargetX, lastTargetY, true);
      isHovering = e.target === canvas || canvas.matches(":hover");
      if (!isHovering) {
        setMouseIgnore(true);
      }
      applyOpacity(latestState.state);
      return;
    }
    if (e.button !== 0) return;

    if (e.altKey) {
      lastPlainClickAt = 0;
      animator?.setState("happy", false);
      renderBubble({ ...latestState, state: "happy", detailText: "开心 ♪" }, true);
      return;
    }
    if (e.shiftKey) {
      lastPlainClickAt = 0;
      void bridge.cyclePetSkin("mascot");
      return;
    }

    // 开启「单击弹出指标浮卡」时保持零延迟直接开关浮卡
    if (config?.promptMascot.hoverCardEnabled) {
      lastPlainClickAt = 0;
      animator?.triggerBounce();
      void bridge.toggleInfoCard("mascot");
      return;
    }

    // 未开启指标浮卡时：首击立即轻跳，300ms 内二次点击无缝升级为「摸头开心互动」彩蛋（零等待延迟）
    const now = Date.now();
    if (now - lastPlainClickAt <= DOUBLE_CLICK_WINDOW_MS) {
      lastPlainClickAt = 0;
      animator?.setState("happy", false);
      animator?.spawnBurst("heart", 5);
      animator?.triggerBounce();
      renderBubble({ ...latestState, state: "happy", detailText: "摸摸头 ♪" }, true);
      return;
    }
    lastPlainClickAt = now;
    animator?.triggerBounce();
  });

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void bridge.setHoverCardVisible("mascot", false);
    void bridge.showPetContextMenu("mascot");
  });

  canvas.addEventListener("mouseenter", () => {
    isHovering = true;
    setMouseIgnore(false);
    applyOpacity(latestState.state);
    renderBubble(latestState, true);
  });

  canvas.addEventListener("mousemove", () => {
    if (!isHovering) {
      isHovering = true;
      applyOpacity(latestState.state);
    }
    if (mouseEventsIgnored) {
      setMouseIgnore(false);
    }
  });

  canvas.addEventListener("mouseleave", () => {
    isHovering = false;
    if (!isDragging) {
      setMouseIgnore(true);
      applyOpacity(latestState.state);
    }
  });

  window.addEventListener("blur", resetPointerState);
}

/**
 * 启动初始化吉祥物窗口。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  bindInteractions();
  config = await bridge.getConfig();
  library = await bridge.listPets();
  latestState = await bridge.getPetState();
  await ensureMascotLoaded(config.promptMascot.pet);
  renderBubble(latestState, false);

  bridge.onStateUpdate((payload) => {
    latestState = payload;
    animator?.setState(payload.state, false);
    applyOpacity(payload.state);
    renderBubble(payload, false);
  });

  // 仅当用户关闭了桌面宠物、只启用输入框吉祥物时，才在吉祥物侧展示极短情境提示，避免遮挡输入框
  bridge.onPersonaBubble((payload: PersonaBubblePayload) => {
    if (!config || config.desktopPet.visible) return;
    if (!payload.isPreview) {
      if (!config.promptMascot.bubbleEnabled) return;
      if (payload.kind === "wellness") {
        if (payload.wellnessScene !== "alarm" && !config.wellness?.enabled) return;
      } else {
        if (!config.growth?.personaBubblesEnabled) return;
        if ((payload.kind === "levelup" || payload.kind === "title_change") && !config.growth.enabled) {
          return;
        }
      }
    }
    if (payload.animation === "levelup") {
      animator?.triggerLevelUpCelebration();
    } else if (payload.animation === "title") {
      animator?.triggerTitleUnlockCelebration();
    } else if (payload.animation === "wellness") {
      animator?.triggerWellnessReminder(payload.wellnessScene ?? "water");
    } else if (payload.animation === "happy") {
      animator?.setState("happy", false);
    }
    const wellnessSceneColors: Record<string, string> = {
      water: "#38bdf8",
      stretch: "#f59e0b",
      eyes: "#10b981",
      restroom: "#8b5cf6",
      battery: "#f97316",
      thermal: "#ef4444",
      alarm: "#f59e0b",
    };
    textEl.textContent = payload.shortText;
    dotEl.style.background =
      payload.kind === "wellness"
        ? wellnessSceneColors[payload.wellnessScene ?? "water"] || "#38bdf8"
        : payload.kind === "levelup" || payload.kind === "title_change"
          ? STATE_COLORS.happy
          : payload.kind === "low_quota"
            ? STATE_COLORS.blocked
            : STATE_COLORS.needs_input;
    positionBubble();
    bubbleEl.classList.add("visible");
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      bubbleEl.classList.remove("visible");
      if (payload.animation === "happy" || payload.animation === "levelup") {
        animator?.setState(latestState.state, false);
      }
    }, Math.min(payload.durationMs ?? 3600, 5000));
  });

  bridge.onConfigUpdate(async (nextCfg) => {
    config = nextCfg;
    if (!library.some((p) => p.id === config!.promptMascot.pet)) {
      library = await bridge.listPets();
    }
    await ensureMascotLoaded(config.promptMascot.pet);
    renderBubble(latestState, false);
  });
}

void bootstrap();
