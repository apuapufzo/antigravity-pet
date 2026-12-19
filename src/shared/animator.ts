/**
 * Canvas 2D 像素精灵表帧动画播放器（支持 alt 交替行、once 一次性回落、摸头/休眠像素粒子）
 */

import type { PetManifest, PetStateName, StateSpec, WellnessScene } from "./protocol";

/** 像素粒子与道具类型 */
type PixelParticleKind =
  | "heart"
  | "zzz"
  | "spark"
  | "confetti"
  | "star"
  | "droplet"
  | "prop_cup"
  | "prop_arrow_up"
  | "prop_leaf"
  | "prop_note"
  | "puff"
  | "prop_battery"
  | "steam"
  | "prop_alarm";

/** 像素粒子（用于摸头爱心、休眠 Zzz、升级烟花、称号星光与 4 场景健康关怀像素道具） */
interface PixelParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity?: number;
  swayAmp?: number;
  swayFreq?: number;
  color?: string;
  size?: number;
  life: number;
  maxLife: number;
  kind: PixelParticleKind;
}

/** 升级像素烟花与彩纸配色表 */
const CONFETTI_PALETTE = ["#ff5c8a", "#fbbf24", "#38bdf8", "#a855f7", "#34d399", "#fb923c"];

/**
 * 按已播放时长选出当前生效的动画规格（含 alt 交替切换）。
 * @param base 状态主规格
 * @param elapsedMs 该状态已播放的毫秒数
 * @returns 生效规格与所处相位（0 = 主行，1 = 备选行）
 */
export function pickFrameSpec(
  base: StateSpec,
  elapsedMs: number,
): { spec: StateSpec; phase: number } {
  const alt = base.alt;
  if (!alt) return { spec: base, phase: 0 };
  const periodMs = Math.max(0.1, base.altEverySeconds ?? 3) * 1000;
  const phase = Math.floor(Math.max(0, elapsedMs) / periodMs) % 2;
  if (phase === 0) return { spec: base, phase };
  return {
    spec: {
      row: alt.row,
      frames: alt.frames,
      fps: alt.fps ?? base.fps,
      once: base.once,
      then: base.then,
    },
    phase,
  };
}

/** Canvas 像素精灵表动画引擎 */
export class SpriteAnimator {
  private ctx: CanvasRenderingContext2D;
  private sheet: HTMLImageElement | null = null;
  private manifest: PetManifest | null = null;
  private state: PetStateName = "idle";
  private frame = 0;
  private lastFrameTime = 0;
  private lastTickTime = 0;
  private timerId: number | null = null;
  private scale: number;
  private stateStartedAt = 0;
  private altPhase = 0;
  private finished = false;
  private holding = false;
  private particles: PixelParticle[] = [];
  private sleepParticleCooldown = 0;
  private bounceOffset = 0;
  private bounceVelocity = 0;
  private secondHopTimer: number | null = null;
  private tempPoseTimer: number | null = null;
  private tempPoseRestoreState: PetStateName | null = null;
  private paused = false;
  private dirty = true;
  private lastDrawnRow = -1;
  private lastDrawnFrame = -1;

  /**
   * 构造精灵动画播放器。
   * @param canvas 目标 Canvas 元素
   * @param scale 显示缩放倍率
   */
  constructor(canvas: HTMLCanvasElement, scale = 1) {
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("无法获取 Canvas 2D 渲染上下文");
    }
    this.ctx = context;
    this.ctx.imageSmoothingEnabled = false;
    this.scale = scale;
  }

  /**
   * 加载宠物清单与精灵表图片并启动渲染循环。
   * @param manifest 规范化后的宠物清单
   * @param sheetUrl 精灵表资源路径或 data URL
   * @returns 图片加载完成后的 Promise
   */
  async load(manifest: PetManifest, sheetUrl: string): Promise<void> {
    this.manifest = manifest;
    const [fw, fh] = manifest.frame;
    this.ctx.canvas.width = fw;
    this.ctx.canvas.height = fh;
    this.applyScale(this.scale);
    this.sheet = await this.loadImage(sheetUrl);
    this.frame = 0;
    this.finished = false;
    this.dirty = true;
    this.stateStartedAt = performance.now();
    this.start();
  }

  /**
   * 更新缩放倍率并调整 Canvas CSS 尺寸。
   * @param scale 新的缩放倍率
   * @returns 无返回值
   */
  applyScale(scale: number): void {
    this.scale = scale;
    if (!this.manifest) return;
    const [fw, fh] = this.manifest.frame;
    this.ctx.canvas.style.width = `${Math.round(fw * this.scale)}px`;
    this.ctx.canvas.style.height = `${Math.round(fh * this.scale)}px`;
  }

  /**
   * 切换当前动画状态。
   * @param state 目标宠物状态
   * @param holding 是否循环保持一次性动画直至外部调用 endHold
   * @returns 无返回值
   */
  setState(state: PetStateName, holding = false): void {
    // 外部真实状态更新优先，立即取消任何临时关怀姿态回落定时
    if (this.tempPoseTimer !== null) {
      window.clearTimeout(this.tempPoseTimer);
      this.tempPoseTimer = null;
    }
    this.tempPoseRestoreState = null;

    if (this.state !== state) {
      this.state = state;
      this.frame = 0;
      this.altPhase = 0;
      this.finished = false;
      this.dirty = true;
      this.stateStartedAt = performance.now();
      if (state === "happy") {
        this.spawnBurst("heart", 5);
        this.triggerBounce();
      } else if (state === "ready") {
        this.spawnBurst("spark", 4);
      }
      this.rescheduleImmediate();
    }
    this.holding = holding;
  }

  /**
   * 解除一次性动画的保持状态，使其播完当前周期后自然回落。
   * @returns 无返回值
   */
  endHold(): void {
    this.holding = false;
    this.rescheduleImmediate();
  }

  /**
   * 触发单击轻快小跳反馈（不改变当前业务状态）。
   * @returns 无返回值
   */
  triggerBounce(): void {
    this.bounceVelocity = -5.5;
    this.dirty = true;
    this.rescheduleImmediate();
  }

  /**
   * 触发升级专属像素烟花彩纸庆祝（欢呼动作 + 双连轻跳 + 多彩抛物线礼花与星光）。
   * @returns 无返回值
   */
  triggerLevelUpCelebration(): void {
    if (!this.manifest) return;
    if (this.secondHopTimer !== null) {
      window.clearTimeout(this.secondHopTimer);
      this.secondHopTimer = null;
    }
    this.state = "happy";
    this.frame = 0;
    this.altPhase = 0;
    this.finished = false;
    this.holding = false;
    this.stateStartedAt = performance.now();
    this.bounceVelocity = -6.2;

    const [fw, fh] = this.manifest.frame;
    const cx = fw * 0.5;
    const cy = fh * 0.34;
    // 18 颗彩色像素礼花向四周呈抛物线炸开并自然飘落
    for (let i = 0; i < 18; i++) {
      const angle = (Math.PI * 2 * i) / 18 + (Math.random() - 0.5) * 0.35;
      const speed = 1.15 + Math.random() * 1.45;
      this.particles.push({
        x: cx + (Math.random() - 0.5) * fw * 0.14,
        y: cy + (Math.random() - 0.5) * fh * 0.08,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.45,
        gravity: 0.075,
        color: CONFETTI_PALETTE[i % CONFETTI_PALETTE.length],
        size: i % 3 === 0 ? 1.5 : 1,
        life: 0,
        maxLife: 1350 + Math.random() * 450,
        kind: "confetti",
      });
    }
    // 6 颗金色像素星光在头顶闪烁升起
    for (let i = 0; i < 6; i++) {
      this.particles.push({
        x: fw * (0.2 + Math.random() * 0.6),
        y: fh * (0.14 + Math.random() * 0.24),
        vx: (Math.random() - 0.5) * 0.45,
        vy: -0.45 - Math.random() * 0.45,
        color: i % 2 === 0 ? "#fbbf24" : "#fde047",
        life: 0,
        maxLife: 1200 + Math.random() * 400,
        kind: "star",
      });
    }
    this.dirty = true;
    this.rescheduleImmediate();

    // 320ms 后追加一次轻快二次小跳增强升级仪式感
    this.secondHopTimer = window.setTimeout(() => {
      this.secondHopTimer = null;
      if (!this.paused) {
        this.bounceVelocity = -4.6;
        this.dirty = true;
        this.rescheduleImmediate();
      }
    }, 320);
  }

  /**
   * 触发周度新称号解锁轻庆祝（轻跳 + 金/青像素星光环绕，不破坏原状态节奏）。
   * @returns 无返回值
   */
  triggerTitleUnlockCelebration(): void {
    if (!this.manifest) return;
    const [fw, fh] = this.manifest.frame;
    for (let i = 0; i < 10; i++) {
      this.particles.push({
        x: fw * (0.18 + Math.random() * 0.64),
        y: fh * (0.16 + Math.random() * 0.34),
        vx: (Math.random() - 0.5) * 0.55,
        vy: -0.5 - Math.random() * 0.55,
        color: i % 3 === 0 ? "#38bdf8" : "#fbbf24",
        life: 0,
        maxLife: 1200 + Math.random() * 450,
        kind: "star",
      });
    }
    this.bounceVelocity = -5.4;
    this.dirty = true;
    this.rescheduleImmediate();
  }

  /**
   * 临时切换到关怀动作姿态并在指定时长后自动回落原状态（被外部 setState 打断时自动失效）。
   * @param pose 目标临时姿态
   * @param holdMs 维持毫秒数
   * @returns 无返回值
   */
  private applyTemporaryPose(pose: PetStateName, holdMs: number): void {
    if (!this.manifest) return;
    if (!this.manifest.states[pose]) return;
    if (this.tempPoseRestoreState === null) {
      this.tempPoseRestoreState = this.state;
    }
    if (this.tempPoseTimer !== null) {
      window.clearTimeout(this.tempPoseTimer);
      this.tempPoseTimer = null;
    }
    this.state = pose;
    this.frame = 0;
    this.altPhase = 0;
    this.finished = false;
    this.holding = false;
    this.stateStartedAt = performance.now();
    this.tempPoseTimer = window.setTimeout(() => {
      this.tempPoseTimer = null;
      const restore = this.tempPoseRestoreState;
      this.tempPoseRestoreState = null;
      if (restore && !this.paused) {
        this.state = restore;
        this.frame = 0;
        this.altPhase = 0;
        this.finished = false;
        this.stateStartedAt = performance.now();
        this.dirty = true;
        this.rescheduleImmediate();
      }
    }, holdMs);
  }

  /**
   * 按不同关怀场景触发专属动作编排与像素道具/粒子特效（兼容全部内置与自定义宠物）。
   * @param scene 关怀场景（water / stretch / eyes / restroom / battery / thermal）
   * @returns 无返回值
   */
  triggerWellnessReminder(scene: WellnessScene = "water"): void {
    if (!this.manifest) return;
    if (this.secondHopTimer !== null) {
      window.clearTimeout(this.secondHopTimer);
      this.secondHopTimer = null;
    }
    const [fw, fh] = this.manifest.frame;

    if (scene === "water") {
      // 喝水：招手动作 + 像素玻璃水杯 + 浅蓝水滴上飘
      this.applyTemporaryPose("ready", 2400);
      this.bounceVelocity = -4.6;
      this.particles.push({
        x: fw * 0.68,
        y: fh * 0.24,
        vx: 0,
        vy: -0.06,
        swayAmp: 0.22,
        swayFreq: 0.005,
        life: 0,
        maxLife: 2400,
        kind: "prop_cup",
      });
      for (let i = 0; i < 6; i++) {
        this.particles.push({
          x: fw * (0.2 + Math.random() * 0.52),
          y: fh * (0.16 + Math.random() * 0.28),
          vx: (Math.random() - 0.5) * 0.35,
          vy: -0.45 - Math.random() * 0.42,
          color: i % 2 === 0 ? "#38bdf8" : "#60a5fa",
          life: 0,
          maxLife: 1350 + Math.random() * 450,
          kind: "droplet",
        });
      }
    } else if (scene === "stretch") {
      // 起身活动：欢呼双连跳伸展 + 像素向上拉伸箭头 + 活力橙金星光
      this.applyTemporaryPose("happy", 2400);
      this.bounceVelocity = -6.0;
      const arrowXs = [fw * 0.14, fw * 0.74];
      for (const ax of arrowXs) {
        this.particles.push({
          x: ax,
          y: fh * 0.46,
          vx: 0,
          vy: -0.42,
          color: "#f59e0b",
          life: 0,
          maxLife: 1850,
          kind: "prop_arrow_up",
        });
      }
      for (let i = 0; i < 6; i++) {
        this.particles.push({
          x: fw * (0.2 + Math.random() * 0.6),
          y: fh * (0.2 + Math.random() * 0.26),
          vx: (Math.random() - 0.5) * 0.5,
          vy: -0.52 - Math.random() * 0.45,
          color: i % 2 === 0 ? "#fb923c" : "#fbbf24",
          life: 0,
          maxLife: 1300 + Math.random() * 450,
          kind: "star",
        });
      }
      this.secondHopTimer = window.setTimeout(() => {
        this.secondHopTimer = null;
        if (!this.paused) {
          this.bounceVelocity = -5.2;
          this.dirty = true;
          this.rescheduleImmediate();
        }
      }, 350);
    } else if (scene === "eyes") {
      // 远眺护眼：思考远望姿态 + 飘曳像素嫩绿树叶 + 清新翠绿星光
      this.applyTemporaryPose("thinking", 2500);
      this.bounceVelocity = -3.4;
      for (let i = 0; i < 3; i++) {
        this.particles.push({
          x: fw * (0.18 + i * 0.28),
          y: fh * (0.12 + (i % 2) * 0.1),
          vx: (i % 2 === 0 ? 1 : -1) * 0.12,
          vy: 0.16 + Math.random() * 0.12,
          swayAmp: 0.42,
          swayFreq: 0.006,
          color: i % 2 === 0 ? "#10b981" : "#34d399",
          life: 0,
          maxLife: 2200 + i * 200,
          kind: "prop_leaf",
        });
      }
      for (let i = 0; i < 5; i++) {
        this.particles.push({
          x: fw * (0.2 + Math.random() * 0.6),
          y: fh * (0.16 + Math.random() * 0.24),
          vx: (Math.random() - 0.5) * 0.3,
          vy: -0.35 - Math.random() * 0.3,
          color: i % 2 === 0 ? "#34d399" : "#6ee7b7",
          life: 0,
          maxLife: 1400 + Math.random() * 400,
          kind: "star",
        });
      }
    } else if (scene === "restroom") {
      // 去趟洗手间：欢快小跑踏步 + 脚边像素烟尘 + 头顶轻快音符
      this.applyTemporaryPose("running", 2400);
      this.bounceVelocity = -4.2;
      for (let i = 0; i < 3; i++) {
        this.particles.push({
          x: fw * (0.22 + i * 0.24),
          y: fh * (0.14 + (i % 2) * 0.1),
          vx: (i - 1) * 0.18,
          vy: -0.35 - Math.random() * 0.2,
          swayAmp: 0.25,
          swayFreq: 0.006,
          color: i % 2 === 0 ? "#8b5cf6" : "#38bdf8",
          life: 0,
          maxLife: 1950 + i * 180,
          kind: "prop_note",
        });
      }
      for (let i = 0; i < 5; i++) {
        this.particles.push({
          x: fw * (0.18 + Math.random() * 0.35),
          y: fh * (0.72 + Math.random() * 0.12),
          vx: -0.45 - Math.random() * 0.35,
          vy: -0.18 - Math.random() * 0.16,
          color: "#cbd5e1",
          life: 0,
          maxLife: 900 + Math.random() * 350,
          kind: "puff",
        });
      }
      this.secondHopTimer = window.setTimeout(() => {
        this.secondHopTimer = null;
        if (!this.paused) {
          this.bounceVelocity = -3.6;
          this.dirty = true;
          this.rescheduleImmediate();
        }
      }, 420);
    } else if (scene === "battery") {
      // 低电量提醒：翘首提醒姿态 + 闪烁像素低电电池 + 警示橙光
      this.applyTemporaryPose("needs_input", 2500);
      this.bounceVelocity = -4.2;
      this.particles.push({
        x: fw * 0.64,
        y: fh * 0.2,
        vx: 0,
        vy: -0.05,
        swayAmp: 0.15,
        swayFreq: 0.005,
        life: 0,
        maxLife: 2500,
        kind: "prop_battery",
      });
      for (let i = 0; i < 4; i++) {
        this.particles.push({
          x: fw * (0.24 + Math.random() * 0.45),
          y: fh * (0.18 + Math.random() * 0.22),
          vx: (Math.random() - 0.5) * 0.4,
          vy: -0.42 - Math.random() * 0.3,
          color: i % 2 === 0 ? "#f97316" : "#ef4444",
          life: 0,
          maxLife: 1300 + Math.random() * 350,
          kind: "star",
        });
      }
    } else if (scene === "alarm") {
      // 定时事件到点提醒：热情招手 + 双连高跳 + 左右晃动像素双铃小闹钟 + 金色响铃声波星光
      this.applyTemporaryPose("ready", 2800);
      this.bounceVelocity = -5.8;
      this.particles.push({
        x: fw * 0.64,
        y: fh * 0.16,
        vx: 0,
        vy: -0.04,
        swayAmp: 1.05,
        swayFreq: 0.042,
        life: 0,
        maxLife: 2800,
        kind: "prop_alarm",
      });
      for (let i = 0; i < 6; i++) {
        this.particles.push({
          x: fw * (0.2 + Math.random() * 0.6),
          y: fh * (0.14 + Math.random() * 0.24),
          vx: (Math.random() - 0.5) * 0.55,
          vy: -0.48 - Math.random() * 0.42,
          color: i % 2 === 0 ? "#fbbf24" : "#f59e0b",
          life: 0,
          maxLife: 1500 + Math.random() * 450,
          kind: "star",
        });
      }
      this.secondHopTimer = window.setTimeout(() => {
        this.secondHopTimer = null;
        if (!this.paused) {
          this.bounceVelocity = -5.0;
          this.dirty = true;
          this.rescheduleImmediate();
        }
      }, 340);
    } else {
      // 设备过热提醒：翘首提醒姿态 + 像素蜿蜒热浪蒸汽
      this.applyTemporaryPose("needs_input", 2500);
      this.bounceVelocity = -4.0;
      for (let i = 0; i < 5; i++) {
        this.particles.push({
          x: fw * (0.24 + i * 0.13),
          y: fh * (0.24 + (i % 2) * 0.08),
          vx: 0,
          vy: -0.32 - Math.random() * 0.18,
          swayAmp: 0.38,
          swayFreq: 0.008,
          color: i % 2 === 0 ? "#f97316" : "#fb7185",
          life: 0,
          maxLife: 1850 + Math.random() * 400,
          kind: "steam",
        });
      }
    }

    this.dirty = true;
    this.rescheduleImmediate();
  }

  /**
   * 暂停渲染循环（页面不可见或切换至其他 Tab 时调用以释放 GPU）。
   * @returns 无返回值
   */
  pause(): void {
    this.paused = true;
    if (this.secondHopTimer !== null) {
      window.clearTimeout(this.secondHopTimer);
      this.secondHopTimer = null;
    }
    if (this.tempPoseTimer !== null) {
      window.clearTimeout(this.tempPoseTimer);
      this.tempPoseTimer = null;
    }
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  /**
   * 恢复渲染循环并立即重绘一帧。
   * @returns 无返回值
   */
  resume(): void {
    if (!this.paused && this.timerId !== null) return;
    this.paused = false;
    this.dirty = true;
    this.start();
  }

  /**
   * 生成一组像素粒子特效（如摸头爱心、完成星光）。
   * @param kind 粒子类型
   * @param count 粒子数量
   * @returns 无返回值
   */
  spawnBurst(kind: "heart" | "zzz" | "spark", count = 4): void {
    if (!this.manifest) return;
    const [fw, fh] = this.manifest.frame;
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: fw * (0.3 + Math.random() * 0.4),
        y: fh * (0.2 + Math.random() * 0.2),
        vx: (Math.random() - 0.5) * 0.6,
        vy: -0.5 - Math.random() * 0.6,
        life: 0,
        maxLife: 1100 + Math.random() * 500,
        kind,
      });
    }
    this.dirty = true;
  }

  /**
   * 启动按需自适应定时渲染循环（仅在实际帧切换/粒子/弹跳周期唤醒，彻底消除 60/120Hz 空转 VSync 开销）。
   * @returns 无返回值
   */
  start(): void {
    if (this.timerId !== null || this.paused) return;
    this.lastFrameTime = performance.now();
    this.lastTickTime = this.lastFrameTime;
    this.runStep();
  }

  /**
   * 取消当前等待并立刻执行一次重绘与重新调度（用于状态切换、点击弹跳零延迟响应）。
   * @returns 无返回值
   */
  private rescheduleImmediate(): void {
    if (this.paused || !this.manifest || !this.sheet) return;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.runStep();
  }

  /**
   * 执行单次 tick 并按当前状态动态安排下一次唤醒间隔。
   * @returns 无返回值
   */
  private runStep(): void {
    if (this.paused) {
      this.timerId = null;
      return;
    }
    const now = performance.now();
    const nextDelay = this.tick(now);
    if (nextDelay !== null && !this.paused) {
      this.timerId = window.setTimeout(() => {
        this.timerId = null;
        this.runStep();
      }, nextDelay);
    }
  }

  /**
   * 停止渲染循环并释放句柄。
   * @returns 无返回值
   */
  destroy(): void {
    if (this.secondHopTimer !== null) {
      window.clearTimeout(this.secondHopTimer);
      this.secondHopTimer = null;
    }
    if (this.tempPoseTimer !== null) {
      window.clearTimeout(this.tempPoseTimer);
      this.tempPoseTimer = null;
    }
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  /**
   * 单帧更新与绘制，并返回距下一次需要唤醒的毫秒间隔（null 表示当前静止无需调度）。
   * @param now 当前高精度时间戳（ms）
   * @returns 下一次调度延迟（ms）或 null
   */
  private tick(now: number): number | null {
    if (!this.manifest || !this.sheet) return null;
    const dt = Math.min(500, Math.max(0, now - this.lastTickTime));
    this.lastTickTime = now;

    let needsRedraw = this.dirty;

    // 弹跳物理更新
    const isBouncing = this.bounceOffset < 0 || this.bounceVelocity !== 0;
    if (isBouncing) {
      this.bounceOffset += this.bounceVelocity * (dt / 16.6);
      this.bounceVelocity += 0.55 * (dt / 16.6);
      if (this.bounceOffset >= 0) {
        this.bounceOffset = 0;
        this.bounceVelocity = 0;
      }
      needsRedraw = true;
    }

    // 休眠 Zzz 粒子定时释放
    if (this.state === "sleep") {
      this.sleepParticleCooldown -= dt;
      if (this.sleepParticleCooldown <= 0) {
        this.sleepParticleCooldown = 1800;
        this.spawnBurst("zzz", 1);
        needsRedraw = true;
      }
    }

    // 更新粒子生命周期
    if (this.particles.length > 0) {
      const step = dt / 16.6;
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life += dt;
        if (p.gravity) {
          p.vy += p.gravity * step;
          p.vx *= Math.pow(0.985, step);
        }
        p.x += p.vx * step;
        if (p.swayAmp && p.swayFreq) {
          p.x += Math.sin(p.life * p.swayFreq) * p.swayAmp * step;
        }
        p.y += p.vy * step;
        if (p.life >= p.maxLife) {
          this.particles.splice(i, 1);
        }
      }
      needsRedraw = true;
    }

    const baseSpec =
      this.manifest.states[this.state] ??
      this.manifest.states.running ??
      this.manifest.states.idle;
    if (!baseSpec) return null;

    const { spec, phase } = pickFrameSpec(baseSpec, now - this.stateStartedAt);
    if (phase !== this.altPhase) {
      this.altPhase = phase;
      this.frame = 0;
      needsRedraw = true;
    }

    const intervalMs = 1000 / Math.max(1, spec.fps);
    if (!this.finished && now - this.lastFrameTime >= intervalMs) {
      this.lastFrameTime = now;
      if (this.frame + 1 < spec.frames) {
        this.frame += 1;
        needsRedraw = true;
      } else if (spec.once && !this.holding) {
        if (spec.then && this.manifest.states[spec.then]) {
          this.state = spec.then as PetStateName;
          this.frame = 0;
          this.altPhase = 0;
          this.stateStartedAt = now;
          needsRedraw = true;
        } else {
          this.finished = true;
        }
      } else {
        this.frame = 0;
        needsRedraw = true;
      }
    }

    // 仅在帧、行、粒子或弹跳真正变化时重绘 Canvas
    if (needsRedraw || spec.row !== this.lastDrawnRow || this.frame !== this.lastDrawnFrame) {
      this.dirty = false;
      this.lastDrawnRow = spec.row;
      this.lastDrawnFrame = this.frame;
      this.drawFrame(spec.row, this.frame);
    }

    // 计算下一次精确唤醒间隔：弹跳 24ms / 礼花烟花 33ms / 常规粒子 80ms / 常规按精灵表 fps 精准唤醒
    if (this.bounceOffset < 0 || this.bounceVelocity !== 0) {
      return 24;
    }
    if (this.particles.length > 0) {
      const hasDynamicFx = this.particles.some((p) => p.kind !== "zzz" && p.kind !== "heart");
      return hasDynamicFx ? 33 : Math.min(100, Math.max(50, Math.round(intervalMs)));
    }
    if (this.finished) {
      return this.state === "sleep" ? Math.max(200, Math.round(this.sleepParticleCooldown)) : null;
    }
    return Math.max(60, Math.round(intervalMs));
  }

  /**
   * 绘制当前精灵帧及叠加像素粒子。
   * @param row 精灵表行号
   * @param col 精灵表列号
   * @returns 无返回值
   */
  private drawFrame(row: number, col: number): void {
    if (!this.manifest || !this.sheet) return;
    const [fw, fh] = this.manifest.frame;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, fw, fh);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.sheet,
      col * fw,
      row * fh,
      fw,
      fh,
      0,
      Math.round(this.bounceOffset),
      fw,
      fh,
    );

    // 渲染粒子
    const pxUnit = Math.max(2, Math.round(fw / 32));
    for (const p of this.particles) {
      const alpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      if (p.kind === "heart") {
        ctx.fillStyle = "#ff5c8a";
        const u = pxUnit;
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillRect(x, y + u, u * 5, u * 2);
        ctx.fillRect(x + u, y, u, u);
        ctx.fillRect(x + u * 3, y, u, u);
        ctx.fillRect(x + u, y + u * 3, u * 3, u);
        ctx.fillRect(x + u * 2, y + u * 4, u, u);
      } else if (p.kind === "spark") {
        ctx.fillStyle = "#fbbf24";
        const u = pxUnit;
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillRect(x + u, y, u, u * 3);
        ctx.fillRect(x, y + u, u * 3, u);
      } else if (p.kind === "confetti") {
        ctx.fillStyle = p.color || "#fbbf24";
        const u = Math.max(2, Math.round(pxUnit * (p.size ?? 1)));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        // 像素风矩形彩纸片（带高光点）
        ctx.fillRect(x, y, u * 2, u);
        ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
        ctx.fillRect(x, y, u, Math.max(1, Math.floor(u * 0.5)));
      } else if (p.kind === "star") {
        const blink = Math.floor(p.life / 120) % 2 === 0;
        ctx.fillStyle = p.color || "#fbbf24";
        const u = pxUnit;
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        if (blink) {
          ctx.fillRect(x + u, y - u, u, u * 5);
          ctx.fillRect(x - u, y + u, u * 5, u);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x + u, y + u, u, u);
        } else {
          ctx.fillRect(x + u, y, u, u * 3);
          ctx.fillRect(x, y + u, u * 3, u);
        }
      } else if (p.kind === "droplet") {
        // 清爽像素水滴（顶部尖、底部圆润带白色高光）
        ctx.fillStyle = p.color || "#38bdf8";
        const u = pxUnit;
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillRect(x + u, y, u, u);
        ctx.fillRect(x, y + u, u * 3, u * 2);
        ctx.fillRect(x + u, y + u * 3, u, u);
        ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
        ctx.fillRect(x + u, y + u, Math.max(1, Math.floor(u * 0.7)), Math.max(1, Math.floor(u * 0.7)));
      } else if (p.kind === "prop_cup") {
        // 像素玻璃水杯（杯壁 + 浅蓝水位 + 玻璃反光）
        const u = Math.max(2, Math.round(pxUnit * 0.9));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(x, y, u * 6, u);
        ctx.fillRect(x, y + u, u, u * 6);
        ctx.fillRect(x + u * 5, y + u, u, u * 6);
        ctx.fillRect(x + u, y + u * 6, u * 4, u);
        ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
        ctx.fillRect(x + u, y + u, u * 4, u * 5);
        ctx.fillStyle = "#38bdf8";
        ctx.fillRect(x + u, y + u * 3, u * 4, u * 3);
        ctx.fillStyle = "#7dd3fc";
        ctx.fillRect(x + u, y + u * 3, u * 4, u);
        ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
        ctx.fillRect(x + u * 2, y + u * 2, u, u * 3);
      } else if (p.kind === "prop_arrow_up") {
        // 像素向上拉伸箭头（起身伸展活力图标）
        const u = Math.max(2, Math.round(pxUnit * 0.9));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = p.color || "#f59e0b";
        ctx.fillRect(x + u * 2, y, u, u);
        ctx.fillRect(x + u, y + u, u * 3, u);
        ctx.fillRect(x, y + u * 2, u * 5, u);
        ctx.fillRect(x + u * 2, y + u * 3, u, u * 3);
        ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
        ctx.fillRect(x + u * 2, y + u, u, u);
      } else if (p.kind === "prop_leaf") {
        // 像素护眼嫩绿树叶（带浅绿叶脉）
        const u = Math.max(2, Math.round(pxUnit * 0.9));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = p.color || "#10b981";
        ctx.fillRect(x + u * 2, y, u * 2, u);
        ctx.fillRect(x + u, y + u, u * 4, u * 2);
        ctx.fillRect(x, y + u * 2, u * 4, u * 2);
        ctx.fillRect(x, y + u * 4, u * 2, u);
        ctx.fillStyle = "#a7f3d0";
        ctx.fillRect(x + u, y + u * 3, u, u);
        ctx.fillRect(x + u * 2, y + u * 2, u, u);
      } else if (p.kind === "prop_note") {
        // 像素轻快音符（去洗手间放松溜达感）
        const u = Math.max(2, Math.round(pxUnit * 0.85));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = p.color || "#8b5cf6";
        ctx.fillRect(x + u * 2, y, u * 3, u);
        ctx.fillRect(x + u * 2, y + u, u, u * 4);
        ctx.fillRect(x + u * 4, y + u, u, u * 3);
        ctx.fillRect(x, y + u * 4, u * 3, u * 2);
        ctx.fillRect(x + u * 3, y + u * 3, u * 2, u * 2);
      } else if (p.kind === "puff") {
        // 脚边小跑像素烟尘团
        const u = Math.max(2, Math.round(pxUnit * 0.85));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = p.color || "#cbd5e1";
        ctx.fillRect(x + u, y, u * 2, u);
        ctx.fillRect(x, y + u, u * 4, u * 2);
        ctx.fillRect(x + u, y + u * 3, u * 2, u);
      } else if (p.kind === "prop_battery") {
        // 像素低电量警示电池（红格闪烁）
        const u = Math.max(2, Math.round(pxUnit * 0.85));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        const blink = Math.floor(p.life / 260) % 2 === 0;
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(x, y, u * 7, u * 4);
        ctx.fillRect(x + u * 7, y + u, u, u * 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
        ctx.fillRect(x + u, y + u, u * 5, u * 2);
        ctx.fillStyle = blink ? "#ef4444" : "#f97316";
        ctx.fillRect(x + u, y + u, u * 2, u * 2);
      } else if (p.kind === "steam") {
        // 像素蜿蜒热浪蒸汽
        const u = Math.max(2, Math.round(pxUnit * 0.8));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        ctx.fillStyle = p.color || "#f97316";
        ctx.fillRect(x + u, y, u, u);
        ctx.fillRect(x, y + u, u, u);
        ctx.fillRect(x + u, y + u * 2, u, u);
        ctx.fillRect(x, y + u * 3, u, u);
      } else if (p.kind === "prop_alarm") {
        // 像素双铃小闹钟（响铃晃动 + 顶部双铃铛 + 白色表盘与时针分针）
        const u = Math.max(2, Math.round(pxUnit * 0.85));
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        // 顶部左右双铃铛
        ctx.fillStyle = "#f59e0b";
        ctx.fillRect(x, y, u * 2, u * 2);
        ctx.fillRect(x + u * 5, y, u * 2, u * 2);
        // 红色/橙金表壳外框
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(x + u, y + u, u * 5, u * 6);
        ctx.fillRect(x, y + u * 2, u * 7, u * 4);
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(x + u, y + u * 2, u * 5, u * 4);
        // 白色表盘
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(x + u * 2, y + u * 2, u * 3, u * 3);
        // 指针
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(x + u * 3, y + u * 2, u, u * 2);
        ctx.fillRect(x + u * 3, y + u * 3, u * 2, u);
        // 底部双小脚
        ctx.fillStyle = "#f59e0b";
        ctx.fillRect(x + u, y + u * 6, u, u);
        ctx.fillRect(x + u * 5, y + u * 6, u, u);
      } else if (p.kind === "zzz") {
        ctx.fillStyle = "#9333ea";
        ctx.font = `700 ${Math.max(12, Math.round(fw * 0.14))}px "SF Mono", monospace`;
        ctx.fillText("Z", Math.round(p.x), Math.round(p.y));
      }
      ctx.restore();
    }
  }

  /**
   * 异步加载精灵图资源。
   * @param url 图片地址
   * @returns 加载完成的 HTMLImageElement
   */
  private loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`加载精灵表失败: ${url}`));
      img.src = url;
    });
  }
}
