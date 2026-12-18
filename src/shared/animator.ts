/**
 * Canvas 2D 像素精灵表帧动画播放器（支持 alt 交替行、once 一次性回落、摸头/休眠像素粒子）
 */

import type { PetManifest, PetStateName, StateSpec } from "./protocol";

/** 像素粒子（用于摸头爱心、休眠 Zzz、思考星点、升级像素烟花彩纸与称号星光） */
interface PixelParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity?: number;
  color?: string;
  size?: number;
  life: number;
  maxLife: number;
  kind: "heart" | "zzz" | "spark" | "confetti" | "star";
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
   * 暂停渲染循环（页面不可见或切换至其他 Tab 时调用以释放 GPU）。
   * @returns 无返回值
   */
  pause(): void {
    this.paused = true;
    if (this.secondHopTimer !== null) {
      window.clearTimeout(this.secondHopTimer);
      this.secondHopTimer = null;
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
      const hasDynamicFx = this.particles.some((p) => p.kind === "confetti" || p.kind === "star");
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
