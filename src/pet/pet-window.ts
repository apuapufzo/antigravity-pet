/**
 * 桌面宠物浮窗控制器（pet.html）
 * 特性：
 * - 实时同步 Antigravity 12 种细分状态与工具明细气泡
 * - 单击唤起宿主窗口、双击执行可配置动作（派发任务/打开主界面/摸头）、拖拽记忆位置
 * - Option+点击摸头爱心互动、Shift+点击快速换肤、右键原生菜单、悬停展开指标浮卡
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
const DOUBLE_CLICK_DELAY_MS = 280;
const TASK_STATES = new Set<PetStateName>([
  "thinking",
  "reading",
  "coding",
  "command",
  "searching",
  "subagent",
  "running",
  "needs_input",
  "ready",
  "blocked",
]);

const bridge = getBridge();
installRendererErrorReporter("pet");
const canvas = document.getElementById("pet-canvas") as HTMLCanvasElement;
const bubbleEl = document.getElementById("state-bubble") as HTMLDivElement;
const bubbleDot = document.getElementById("bubble-dot") as HTMLSpanElement;
const bubbleText = document.getElementById("bubble-text") as HTMLSpanElement;
const quotaBadge = document.getElementById("quota-badge") as HTMLDivElement;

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
let bubbleHideTimer: number | null = null;
let lastBubbleKey = "";
let activeWellnessInteractive = false;
let mouseEventsIgnored = true;
let isHovering = false;
let isDragging = false;

/**
 * 同步桌面宠物浮窗的鼠标穿透状态（去重避免重复 IPC）。
 * @param ignore 是否开启穿透
 * @returns 无返回值
 */
function setMouseIgnore(ignore: boolean): void {
  if (mouseEventsIgnored === ignore) return;
  mouseEventsIgnored = ignore;
  void bridge.setIgnoreMouseEvents("desktop", ignore);
}

/**
 * 计算并更新气泡的水平锚点（紧贴宠物像素右侧）。
 * @returns 无返回值
 */
function positionBubble(): void {
  const rect = canvas.getBoundingClientRect();
  bubbleEl.style.left = `${Math.round(rect.width + 8)}px`;
}

/**
 * 按当前状态与交互态更新画布透明度（休眠时按 sleepOpacity 衰减；鼠标悬停或拖拽期间恢复为活动透明度）。
 * @param state 当前有效状态
 * @returns 无返回值
 */
function applyOpacity(state: PetStateName): void {
  if (!config) return;
  const base = config.desktopPet.opacity;
  const shouldDim = state === "sleep" && !isHovering && !isDragging;
  const eff = shouldDim ? base * config.desktopPet.sleepOpacity : base;
  canvas.style.opacity = String(Math.max(0.05, Math.min(1, eff)));
}

/**
 * 渲染指定宠物精灵并应用当前缩放与状态。
 * @param petId 宠物 ID
 * @returns Promise<void>
 */
async function ensurePetLoaded(petId: string): Promise<void> {
  if (!config) return;
  if (library.length === 0) {
    library = await bridge.listPets();
  }
  const item = library.find((p) => p.id === petId) ?? library[0];
  if (!item) return;

  if (!animator) {
    animator = new SpriteAnimator(canvas, config.desktopPet.scale);
  }
  if (loadedPetId !== item.id) {
    loadedPetId = item.id;
    await animator.load(item.manifest, item.sheetUrl);
  } else {
    animator.applyScale(config.desktopPet.scale);
  }
  positionBubble();
  animator.setState(latestState.state, latestState.state === "ready");
  applyOpacity(latestState.state);
}

/**
 * 清除气泡的交互态与多行样式（确保普通状态气泡始终保持透明穿透）。
 * @returns 无返回值
 */
function clearBubbleInteractiveMode(): void {
  const wasInteractive = activeWellnessInteractive;
  activeWellnessInteractive = false;
  bubbleEl.classList.remove("interactive", "multiline");
  bubbleEl.title = "";
  if (wasInteractive) {
    setMouseIgnore(true);
  }
}

/**
 * 展示像素风状态气泡，按配置时长自动隐藏。
 * @param payload 最新状态载荷
 * @param force 是否忽略去重强制展示（例如鼠标移入时）
 * @returns 无返回值
 */
function showBubble(payload: PetStatePayload, force = false): void {
  if (!config || !config.desktopPet.bubbleEnabled) {
    clearBubbleInteractiveMode();
    bubbleEl.classList.remove("visible");
    return;
  }
  clearBubbleInteractiveMode();
  const text =
    config.desktopPet.showToolDetail && payload.detailText
      ? payload.detailText
      : STATE_LABELS[payload.state] || payload.state;
  const key = `${payload.state}:${text}`;

  bubbleText.textContent = text;
  bubbleDot.style.background = STATE_COLORS[payload.state] || "#8e8e93";
  positionBubble();

  if (!force && key === lastBubbleKey) return;
  lastBubbleKey = key;
  bubbleEl.classList.add("visible");

  if (bubbleHideTimer) {
    window.clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
  }

  const seconds = config.desktopPet.bubbleSeconds;
  if (seconds > 0) {
    bubbleHideTimer = window.setTimeout(() => {
      bubbleEl.classList.remove("visible");
      animator?.endHold();
    }, seconds * 1000);
  } else if (!TASK_STATES.has(payload.state)) {
    // 「永不消失」模式下仅任务态常驻，空闲/休眠短显 3 秒
    bubbleHideTimer = window.setTimeout(() => {
      bubbleEl.classList.remove("visible");
    }, 3000);
  } else if (payload.state === "ready" && payload.hostFrontmost) {
    bubbleHideTimer = window.setTimeout(() => {
      bubbleEl.classList.remove("visible");
      animator?.endHold();
    }, 3200);
  }
}

/**
 * 响应单次拟人化情境气泡（升级庆祝 / 低配额 / 高上下文），不覆盖真实工作状态。
 * @param payload PersonaBubblePayload
 * @returns 无返回值
 */
function handlePersonaBubble(payload: PersonaBubblePayload): void {
  if (!config) return;
  if (!payload.isPreview) {
    if (!config.desktopPet.bubbleEnabled) return;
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
  const bubbleColor =
    payload.kind === "wellness"
      ? wellnessSceneColors[payload.wellnessScene ?? "water"] || "#38bdf8"
      : payload.kind === "levelup" || payload.kind === "title_change"
        ? STATE_COLORS.happy
        : payload.kind === "low_quota"
          ? STATE_COLORS.blocked
          : STATE_COLORS.needs_input;

  clearBubbleInteractiveMode();
  bubbleText.textContent = payload.text;
  bubbleDot.style.background = bubbleColor || "#5b7cfa";
  bubbleEl.classList.add("multiline");
  if (payload.interactive) {
    activeWellnessInteractive = true;
    bubbleEl.classList.add("interactive");
    bubbleEl.title = "点击表示收到，不点也会自动淡出";
  }
  positionBubble();
  lastBubbleKey = `persona:${payload.kind}:${payload.ts}`;
  bubbleEl.classList.add("visible");

  if (bubbleHideTimer) {
    window.clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
  }
  const duration = payload.durationMs ?? (payload.kind === "wellness" ? 7500 : 4500);
  bubbleHideTimer = window.setTimeout(() => {
    clearBubbleInteractiveMode();
    bubbleEl.classList.remove("visible");
    if (payload.animation === "happy" || payload.animation === "levelup") {
      animator?.setState(latestState.state, false);
    }
  }, duration);
}

/**
 * 响应用户轻点健康关怀气泡或摸头确认，给出开心反馈并重置下一轮计时。
 * @returns 无返回值
 */
function acknowledgeWellnessBubble(): void {
  if (!activeWellnessInteractive) return;
  clearBubbleInteractiveMode();
  void bridge.acknowledgeWellness();
  animator?.setState("happy", false);
  bubbleText.textContent = "乖！等你回来 ♪";
  bubbleDot.style.background = STATE_COLORS.happy;
  positionBubble();
  bubbleEl.classList.add("visible");
  if (bubbleHideTimer) {
    window.clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
  }
  bubbleHideTimer = window.setTimeout(() => {
    bubbleEl.classList.remove("visible");
    animator?.setState(latestState.state, false);
  }, 2600);
}

/**
 * 响应主进程推送的状态更新。
 * @param payload PetStatePayload
 * @returns 无返回值
 */
function handleStateUpdate(payload: PetStatePayload): void {
  latestState = payload;
  quotaBadge.classList.toggle("visible", Boolean(payload.lowQuota));
  animator?.setState(payload.state, payload.state === "ready");
  applyOpacity(payload.state);
  showBubble(payload, false);
}

/**
 * 绑定拖拽、单击唤起宿主、双击派发任务、Alt 摸头、Shift 换肤、右键菜单与悬停浮卡交互。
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
  let clickTimer: number | null = null;

  /** 重置拖拽/点击状态，避免跨窗失焦导致后续点击无响应，并同步悬停透明度 */
  const resetPointerState = (): void => {
    const wasDragging = isDragging;
    pointerDown = false;
    posReady = false;
    isDragging = false;
    if (clickTimer) {
      window.clearTimeout(clickTimer);
      clickTimer = null;
    }
    if (wasDragging) {
      void bridge.movePetWindow("desktop", lastTargetX, lastTargetY, true);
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
    const pos = await bridge.getWindowPosition("desktop");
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
    // 若鼠标按键已在窗口外释放却漏掉 mouseup，及时自愈清理拖拽状态，避免后续点击卡死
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
      void bridge.setHoverCardVisible("desktop", false);
    }
    if (isDragging) {
      lastTargetX = winStartX + dx;
      lastTargetY = winStartY + dy;
      void bridge.movePetWindow("desktop", lastTargetX, lastTargetY, false);
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!pointerDown) return;
    pointerDown = false;
    posReady = false;
    if (isDragging) {
      isDragging = false;
      void bridge.movePetWindow("desktop", lastTargetX, lastTargetY, true);
      isHovering = e.target === canvas || canvas.matches(":hover");
      if (!isHovering) {
        setMouseIgnore(true);
      }
      applyOpacity(latestState.state);
      return;
    }
    if (e.button !== 0) return;

    // Alt/Option + 点击：摸头互动（若正在展示健康关怀提醒，顺便确认收到）
    if (e.altKey) {
      if (activeWellnessInteractive) {
        acknowledgeWellnessBubble();
        return;
      }
      animator?.setState("happy", false);
      showBubble({ ...latestState, state: "happy", detailText: "好开心 ♪" }, true);
      return;
    }

    // Shift + 点击：快速切换宠物角色
    if (e.shiftKey) {
      void bridge.cyclePetSkin("desktop");
      return;
    }

    // 区分单击（弹出/收起指标浮卡）与双击（执行配置动作）
    if (clickTimer) {
      window.clearTimeout(clickTimer);
      clickTimer = null;
      void bridge.setHoverCardVisible("desktop", false);
      const action = config?.desktopPet.doubleClickAction ?? "dispatch";
      if (action === "dispatch") {
        void bridge.openDispatchWindow();
      } else if (action === "host") {
        const scope = config?.desktopPet.hostScope ?? "both";
        const targetClient =
          scope === "antigravity" || scope === "antigravity-ide"
            ? scope
            : latestState.client;
        void bridge.activateHost(targetClient, { petIfFrontmost: true }).then((result) => {
          if (result === "pet") {
            animator?.setState("happy", false);
            showBubble({ ...latestState, state: "happy", detailText: "摸摸头 ♪" }, true);
          }
        });
      } else {
        animator?.setState("happy", false);
        showBubble({ ...latestState, state: "happy", detailText: "摸摸头 ♪" }, true);
      }
      return;
    }

    clickTimer = window.setTimeout(() => {
      clickTimer = null;
      animator?.triggerBounce();
      void bridge.toggleInfoCard("desktop");
    }, DOUBLE_CLICK_DELAY_MS);
  });

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void bridge.setHoverCardVisible("desktop", false);
    void bridge.showPetContextMenu("desktop");
  });

  canvas.addEventListener("mouseenter", () => {
    isHovering = true;
    setMouseIgnore(false);
    applyOpacity(latestState.state);
    showBubble(latestState, true);
  });

  // 兜底：若 macOS 睡眠唤醒后丢了首次 mouseenter，mousemove 命中画布时立刻恢复可点击态与活动透明度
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

  // 健康关怀可回应气泡：仅在 interactive 态下允许轻点回应，离开后立刻恢复桌面穿透
  bubbleEl.addEventListener("mouseenter", () => {
    if (activeWellnessInteractive) {
      setMouseIgnore(false);
    }
  });
  bubbleEl.addEventListener("mouseleave", () => {
    if (!isDragging) {
      setMouseIgnore(true);
    }
  });
  bubbleEl.addEventListener("click", (e) => {
    if (!activeWellnessInteractive) return;
    e.stopPropagation();
    acknowledgeWellnessBubble();
  });

  window.addEventListener("blur", resetPointerState);
}

/**
 * 启动初始化：拉取配置、宠物库、最新状态并注册推送监听。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  bindInteractions();
  config = await bridge.getConfig();
  library = await bridge.listPets();
  latestState = await bridge.getPetState();
  await ensurePetLoaded(config.desktopPet.pet);
  handleStateUpdate(latestState);

  bridge.onStateUpdate((payload) => {
    handleStateUpdate(payload);
  });

  bridge.onPersonaBubble((payload) => {
    handlePersonaBubble(payload);
  });

  bridge.onConfigUpdate(async (nextCfg) => {
    config = nextCfg;
    if (!library.some((p) => p.id === config!.desktopPet.pet)) {
      library = await bridge.listPets();
    }
    await ensurePetLoaded(config.desktopPet.pet);
    showBubble(latestState, false);
  });
}

void bootstrap();
