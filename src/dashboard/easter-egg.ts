/**
 * 主界面左上角品牌图标互动动效 & 连续点击 10 次隐藏彩蛋（复古像素打砖块游戏）
 *
 * 设计原则：
 * 1. 纯前端轻量实现，平时零后台定时器与 rAF 空转，完全不影响主界面原有功能与性能
 * 2. 点击左上角应用图标：弹出连击计数徽标（4 秒无操作自动归零），并沿屏幕交替渲染左右像素猫爪足迹
 * 3. 连续点击 10 次触发居中复古街机打砖块浮窗：
 *    - 内置 10 套不重复原创像素艺术关卡（含 2 血金砖、3×3 连锁爆破砖、钢铁反弹护盾砖）
 *    - 5 种增益道具胶囊（加宽挡板 W / 多球分裂 M / 穿透火球 F / 缓速护航 S / 生命+1 +）
 *    - 连击加分飘字、发球瞄准线、关卡切换横幅、Web Audio 8-bit 轻音效与本地 Top 3 榜单
 */

/** 连击触发彩蛋所需点击次数 */
const EASTER_EGG_TARGET_CLICKS = 10;

/** 连击计数空闲自动归零时长（ms） */
const COMBO_RESET_MS = 4000;

/** 本地排行榜 localStorage 键名 */
const SCORE_STORAGE_KEY = "agypet_breakout_scores_v1";

/** 像素猫爪 SVG（18×18 crispEdges，带粉嫩肉垫与四个脚趾） */
const PIXEL_PAW_SVG = `<svg viewBox="0 0 18 18" width="22" height="22" shape-rendering="crispEdges" aria-hidden="true">
  <rect x="2" y="5" width="3" height="3" fill="currentColor"/>
  <rect x="6" y="2" width="3" height="3" fill="currentColor"/>
  <rect x="10" y="2" width="3" height="3" fill="currentColor"/>
  <rect x="14" y="5" width="3" height="3" fill="currentColor"/>
  <rect x="5" y="8" width="8" height="2" fill="currentColor"/>
  <rect x="4" y="10" width="10" height="4" fill="currentColor"/>
  <rect x="5" y="14" width="3" height="2" fill="currentColor"/>
  <rect x="10" y="14" width="3" height="2" fill="currentColor"/>
  <rect x="7" y="10" width="4" height="2" fill="rgba(255,255,255,0.45)"/>
</svg>`;

/** 猫爪足迹配色轮换（软粉、天空蓝、柔紫、活力琥珀） */
const PAW_COLORS = ["#ff7aa2", "#5b7cfa", "#a78bfa", "#38bdf8", "#f59e0b"];

/** 本地单条历史最高分记录 */
interface BreakoutScoreEntry {
  score: number;
  level: number;
  date: string;
}

/** 单个像素关卡定义 */
interface BreakoutLevelDef {
  name: string;
  pattern: string[];
}

/** 游戏内小球状态 */
interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** 是否正吸附在挡板上等待玩家发射 */
  stuck?: boolean;
}

/** 游戏内砖块状态 */
interface Brick {
  row: number;
  col: number;
  x: number;
  y: number;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  kind: "normal" | "armor" | "bomb" | "steel";
  color: string;
  points: number;
}

/** 碎裂像素粒子 */
interface Debris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

/** 飘字反馈（连击 / 道具 / 爆破） */
interface FloatText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

/** 下落道具胶囊 */
interface PowerUp {
  x: number;
  y: number;
  vy: number;
  kind: "wide" | "multi" | "life" | "fire" | "slow";
  label: string;
  color: string;
}

/**
 * 10 套不重复原创像素艺术关卡（12 列 × 10 行）：
 * '.' = 空
 * '1'..'5' = 5 种彩色普通砖（1 血）
 * '9' = 2 血加固金砖
 * 'X' = 爆破砖（击碎引发 3×3 连锁爆炸）
 * 'S' = 钢铁护盾砖（不可摧毁，不计入过关条件，用于制造战术通道与反弹走廊）
 */
const LEVEL_DEFS: BreakoutLevelDef[] = [
  {
    name: "哈基米猫耳",
    pattern: [
      "..1......1..",
      ".131....131.",
      ".1311111131.",
      ".1111111111.",
      "112211112211",
      "112911119211",
      "111113311111",
      ".1111111111.",
      "..11444411..",
      "....1111....",
    ],
  },
  {
    name: "星轨四角星",
    pattern: [
      ".....99.....",
      "....2442....",
      "...249942...",
      "..24111142..",
      "94112XX21149",
      "94112XX21149",
      "..24111142..",
      "...249942...",
      "....2442....",
      ".....99.....",
    ],
  },
  {
    name: "太空入侵者",
    pattern: [
      "..4......4..",
      "...4....4...",
      "..44444444..",
      ".4494444944.",
      "44444XX44444",
      "4.44444444.4",
      "4.4......4.4",
      "...44..44...",
      "..22....22..",
      ".9..9..9..9.",
    ],
  },
  {
    name: "像素火箭",
    pattern: [
      ".....33.....",
      "....3333....",
      "...111111...",
      "...129921...",
      "...129921...",
      "..21111112..",
      ".2211XX1122.",
      "22.111111.22",
      "...93..39...",
      "....5555....",
    ],
  },
  {
    name: "能量双心",
    pattern: [
      ".333....333.",
      "33333..33333",
      "339333333933",
      "33333XX33333",
      ".3333333333.",
      "..33933933..",
      "...333333...",
      "....3333....",
      "..S..33..S..",
      ".....99.....",
    ],
  },
  {
    name: "星云小幽",
    pattern: [
      "....5555....",
      "..55555555..",
      ".5555555555.",
      ".5591559155.",
      ".5591559155.",
      ".5555XX5555.",
      ".5555555555.",
      ".55.5555.55.",
      ".5..5..5..5.",
      "S..22..22..S",
    ],
  },
  {
    name: "双塔堡垒",
    pattern: [
      "919..99..919",
      "111.2442.111",
      "1X1.4XX4.1X1",
      "111.2442.111",
      "222..22..222",
      "333.5555.333",
      "999.5995.999",
      "....1111....",
      "SSS......SSS",
      "....4444....",
    ],
  },
  {
    name: "宝石沙漏",
    pattern: [
      "999999999999",
      ".1111111111.",
      "..22222222..",
      "...339933...",
      "....4XX4....",
      "....4XX4....",
      "...339933...",
      "..22222222..",
      ".1111111111.",
      "99.S.99.S.99",
    ],
  },
  {
    name: "热气咖啡杯",
    pattern: [
      "...1..1..1..",
      "....1..1..1.",
      "............",
      ".99999999...",
      ".4444444422.",
      ".444XX444.2.",
      ".4444444422.",
      ".22222222...",
      "..999999....",
      ".S..5555..S.",
    ],
  },
  {
    name: "终极星核迷宫",
    pattern: [
      "9X11199111X9",
      "112224422211",
      "12.S.99.S.21",
      "12.33XX33.21",
      "94.395593.49",
      "94.395593.49",
      "12.33XX33.21",
      "12.S.99.S.21",
      "112224422211",
      "9X111..111X9",
    ],
  },
];

const BRICK_PALETTE: Record<string, string> = {
  "1": "#38bdf8",
  "2": "#60a5fa",
  "3": "#f472b6",
  "4": "#34d399",
  "5": "#a78bfa",
  "9": "#fbbf24",
  X: "#fb7185",
  S: "#64748b",
};

/**
 * 读取本地历史排名前 3 条记录。
 * @returns BreakoutScoreEntry[]
 */
function loadBreakoutScores(): BreakoutScoreEntry[] {
  try {
    const raw = window.localStorage.getItem(SCORE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is BreakoutScoreEntry =>
          Boolean(x) &&
          typeof (x as BreakoutScoreEntry).score === "number" &&
          Number.isFinite((x as BreakoutScoreEntry).score),
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  } catch {
    return [];
  }
}

/**
 * 写入新成绩并保留本地 Top 3。
 * @param score 本局得分
 * @param level 到达关卡
 * @returns 更新后的 Top 3 榜单
 */
function saveBreakoutScore(score: number, level: number): BreakoutScoreEntry[] {
  if (score <= 0) return loadBreakoutScores();
  const list = loadBreakoutScores();
  const d = new Date();
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  list.push({ score, level, date });
  const top3 = list.sort((a, b) => b.score - a.score).slice(0, 3);
  try {
    window.localStorage.setItem(SCORE_STORAGE_KEY, JSON.stringify(top3));
  } catch {
    // 忽略存储限额异常
  }
  return top3;
}

/**
 * 在指定屏幕坐标生成一枚带淡出动画的像素猫爪印。
 * @param x 屏幕 X 坐标（px）
 * @param y 屏幕 Y 坐标（px）
 * @param side 左脚 (-1) 或右脚 (+1)
 * @param color 填充色
 * @param scale 缩放比例
 * @returns 无返回值
 */
function spawnSinglePawPrint(
  x: number,
  y: number,
  side: -1 | 1,
  color: string,
  scale = 1,
): void {
  const el = document.createElement("div");
  el.className = "brand-paw-print";
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  el.style.color = color;
  el.style.setProperty("--paw-rot", `${side === -1 ? -20 : 20}deg`);
  el.style.setProperty("--paw-scale", String(scale));
  el.innerHTML = PIXEL_PAW_SVG;
  document.body.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, 1250);
}

/**
 * 沿图标位置渲染一组左右交替的循环猫爪小足迹（每次点击轮换起始左右脚与方向）。
 * @param anchorEl 图标按钮元素
 * @param clickIndex 当前连击序号（1 ~ 10）
 * @returns 无返回值
 */
function spawnAlternatingPawTrail(anchorEl: HTMLElement, clickIndex: number): void {
  const rect = anchorEl.getBoundingClientRect();
  const baseX = rect.left + rect.width * 0.5;
  const baseY = rect.top + rect.height * 0.5;
  const color = PAW_COLORS[(clickIndex - 1) % PAW_COLORS.length];

  // 交替向左上方 / 向右上方走出 3 步左右循环猫爪痕迹
  const walkDir: -1 | 1 = clickIndex % 2 === 1 ? 1 : -1;
  const steps = clickIndex === EASTER_EGG_TARGET_CLICKS ? 6 : 3;

  for (let i = 0; i < steps; i++) {
    const side: -1 | 1 = (clickIndex + i) % 2 === 0 ? 1 : -1;
    const delay = i * 95;
    window.setTimeout(() => {
      const progress = i + 1;
      const dx = walkDir * (18 + progress * 20) + side * 8;
      const dy = -12 - progress * 14 + (side === -1 ? -3 : 3);
      const x = Math.max(12, Math.min(window.innerWidth - 34, baseX + dx));
      const y = Math.max(12, Math.min(window.innerHeight - 34, baseY + dy));
      spawnSinglePawPrint(x, y, side, color, 0.88 + (i % 2) * 0.14);
    }, delay);
  }
}

/** 轻量 Web Audio 像素风 8-bit 短音效合成器（无外部音频文件依赖） */
class RetroSynth {
  private ctx: AudioContext | null = null;
  enabled = true;

  /**
   * 播放单音阶像素短音效。
   * @param freq 频率（Hz）
   * @param durationSec 时长（秒）
   * @param type 波形类型
   * @param gainVal 音量（0 ~ 1）
   * @returns 无返回值
   */
  beep(freq: number, durationSec = 0.06, type: OscillatorType = "triangle", gainVal = 0.07): void {
    if (!this.enabled) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume();
      }
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec);
    } catch {
      // 忽略浏览器音频受限异常
    }
  }

  /**
   * 释放 AudioContext 资源。
   * @returns 无返回值
   */
  close(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

/** 当前是否已打开打砖块彩蛋弹窗（防止重复挂载） */
let activeBreakoutCleanup: (() => void) | null = null;

/**
 * 打开复古街机打砖块彩蛋弹窗，并在关闭时彻底停止动画循环与清理事件监听。
 * @returns 无返回值
 */
export function openBreakoutEasterEgg(): void {
  if (activeBreakoutCleanup) return;

  const W = 380;
  const H = 480;
  const synth = new RetroSynth();

  // ── 构建弹窗 DOM ──
  const backdrop = document.createElement("div");
  backdrop.className = "eg-backdrop";
  backdrop.innerHTML = `
    <div class="eg-cabinet" role="dialog" aria-modal="true" aria-label="哈基米打砖块彩蛋">
      <div class="eg-hud">
        <div class="eg-hud-left">
          <span class="eg-pill eg-score" id="eg-score">0</span>
          <span class="eg-pill eg-level" id="eg-level">关卡 1/10</span>
        </div>
        <div class="eg-hud-right">
          <button type="button" class="eg-hud-btn" id="eg-btn-sound" title="开关音效">🔊</button>
          <button type="button" class="eg-hud-btn" id="eg-btn-pause" title="暂停 / 继续">⏸</button>
          <button type="button" class="eg-hud-btn" id="eg-btn-restart" title="重新开始">↻</button>
          <button type="button" class="eg-hud-btn danger" id="eg-btn-close" title="关闭游戏 (Esc)">×</button>
          <div class="eg-lives" id="eg-lives" aria-label="剩余生命"></div>
        </div>
      </div>

      <div class="eg-stage">
        <canvas class="eg-canvas" id="eg-canvas"></canvas>
        <div class="eg-overlay" id="eg-overlay">
          <div class="eg-ov-title" id="eg-ov-title">哈基米打砖块</div>
          <div class="eg-ov-sub" id="eg-ov-sub">10 套原创像素关卡 · 爆破砖 / 火球 / 多球分裂</div>
          <div class="eg-rank-box">
            <div class="eg-rank-head">本地历史排名</div>
            <div class="eg-rank-list" id="eg-rank-list"></div>
          </div>
          <div class="eg-ov-actions">
            <button type="button" class="eg-ov-btn primary" id="eg-btn-start">开始游戏</button>
            <button type="button" class="eg-ov-btn" id="eg-btn-clear-rank">清空排名</button>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const canvas = backdrop.querySelector<HTMLCanvasElement>("#eg-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  ctx.scale(dpr, dpr);

  const scoreEl = backdrop.querySelector<HTMLSpanElement>("#eg-score")!;
  const levelEl = backdrop.querySelector<HTMLSpanElement>("#eg-level")!;
  const livesEl = backdrop.querySelector<HTMLDivElement>("#eg-lives")!;
  const overlayEl = backdrop.querySelector<HTMLDivElement>("#eg-overlay")!;
  const ovTitleEl = backdrop.querySelector<HTMLDivElement>("#eg-ov-title")!;
  const ovSubEl = backdrop.querySelector<HTMLDivElement>("#eg-ov-sub")!;
  const rankListEl = backdrop.querySelector<HTMLDivElement>("#eg-rank-list")!;
  const btnStart = backdrop.querySelector<HTMLButtonElement>("#eg-btn-start")!;
  const btnPause = backdrop.querySelector<HTMLButtonElement>("#eg-btn-pause")!;
  const btnRestart = backdrop.querySelector<HTMLButtonElement>("#eg-btn-restart")!;
  const btnSound = backdrop.querySelector<HTMLButtonElement>("#eg-btn-sound")!;
  const btnClose = backdrop.querySelector<HTMLButtonElement>("#eg-btn-close")!;
  const btnClearRank = backdrop.querySelector<HTMLButtonElement>("#eg-btn-clear-rank")!;

  // ── 游戏核心状态 ──
  type GamePhase = "ready" | "playing" | "paused" | "victory_prompt" | "gameover";
  let phase: GamePhase = "ready";
  let score = 0;
  let level = 1;
  let lives = 3;
  let comboStreak = 0;
  let endlessMode = false;
  let endlessWave = 0;
  let endlessBag: number[] = [];
  let lastEndlessIdx = -1;
  let currentLevelDef: BreakoutLevelDef = LEVEL_DEFS[0];
  const basePaddleW = 74;
  let paddleW = basePaddleW;
  const paddleH = 9;
  const paddleY = H - 34;
  let paddleX = (W - paddleW) / 2;
  let wideTimerMs = 0;
  let fireTimerMs = 0;
  let slowTimerMs = 0;
  let bannerText = "";
  let bannerMs = 0;
  let balls: Ball[] = [];
  let bricks: Brick[] = [];
  let debris: Debris[] = [];
  let floatTexts: FloatText[] = [];
  let powerUps: PowerUp[] = [];
  let keysLeft = false;
  let keysRight = false;
  let rafId: number | null = null;
  let lastFrameMs = 0;

  /** 从 10 套原创阵型中抽取下一套不连续重复的随机关卡（洗牌袋算法） */
  const drawNextEndlessLevelDef = (): BreakoutLevelDef => {
    if (endlessBag.length === 0) {
      endlessBag = LEVEL_DEFS.map((_, i) => i);
      for (let i = endlessBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [endlessBag[i], endlessBag[j]] = [endlessBag[j], endlessBag[i]];
      }
      // 防止新一轮洗牌首位与刚打完的阵型撞车
      if (endlessBag.length > 1 && endlessBag[endlessBag.length - 1] === lastEndlessIdx) {
        [endlessBag[0], endlessBag[endlessBag.length - 1]] = [
          endlessBag[endlessBag.length - 1],
          endlessBag[0],
        ];
      }
    }
    const idx = endlessBag.pop() ?? 0;
    lastEndlessIdx = idx;
    return LEVEL_DEFS[idx];
  };

  /** 计算当前关卡对应的基准挡板宽度（无尽模式随波次微幅收窄提升挑战） */
  const resolveStagePaddleWidth = (): number => {
    if (!endlessMode) return basePaddleW;
    return Math.max(54, basePaddleW - Math.min(20, Math.floor((endlessWave - 1) * 2)));
  };

  /** 渲染本地 Top 3 榜单 */
  const renderLeaderboard = (entries: BreakoutScoreEntry[]): void => {
    rankListEl.innerHTML = [0, 1, 2]
      .map((idx) => {
        const item = entries[idx];
        const stageTag = item
          ? item.level > LEVEL_DEFS.length
            ? `无尽#${item.level - LEVEL_DEFS.length}`
            : `关${item.level}`
          : "";
        const val = item ? `${item.score} 分 · ${stageTag}` : "--";
        return `<div class="eg-rank-row"><span>#${idx + 1}</span><strong>${val}</strong></div>`;
      })
      .join("");
  };

  /** 渲染顶部 HUD（分数、关卡名、生命圆点） */
  const renderHud = (): void => {
    scoreEl.textContent = String(score);
    levelEl.textContent = endlessMode
      ? `无尽#${endlessWave} · ${currentLevelDef.name}`
      : `关${level}/${LEVEL_DEFS.length} · ${currentLevelDef.name}`;
    btnPause.textContent = phase === "paused" ? "▶" : "⏸";
    livesEl.innerHTML = Array.from({ length: Math.max(3, lives) }, (_, i) => {
      const alive = i < lives;
      return `<span class="eg-life-dot${alive ? " alive" : ""}"></span>`;
    }).join("");
  };

  /** 生成漂浮文字提示 */
  const addFloatText = (x: number, y: number, text: string, color = "#fde047"): void => {
    floatTexts.push({
      x: Math.max(42, Math.min(W - 42, x)),
      y,
      vy: -0.75,
      text,
      color,
      life: 0,
      maxLife: 820,
    });
  };

  /** 按指定关卡阵型构建像素砖块阵列（无尽模式下按波次提高得分倍率） */
  const buildLevelBricks = (def: BreakoutLevelDef, lv: number): void => {
    const { pattern } = def;
    const cols = pattern[0].length;
    const padX = 20;
    const topY = 36;
    const gap = 4;
    const bw = Math.floor((W - padX * 2 - gap * (cols - 1)) / cols);
    const bh = 14;
    const scoreMult = endlessMode ? 1 + endlessWave * 0.25 : 1;
    bricks = [];

    for (let r = 0; r < pattern.length; r++) {
      const rowStr = pattern[r];
      for (let c = 0; c < rowStr.length; c++) {
        const ch = rowStr[c];
        if (ch === ".") continue;
        const kind: Brick["kind"] =
          ch === "S" ? "steel" : ch === "X" ? "bomb" : ch === "9" ? "armor" : "normal";
        const hp = kind === "steel" ? 999 : kind === "armor" ? 2 : 1;
        const basePoints =
          kind === "steel" ? 0 : kind === "bomb" ? 30 * lv : kind === "armor" ? 25 * lv : 10 * lv;
        bricks.push({
          row: r,
          col: c,
          x: padX + c * (bw + gap),
          y: topY + r * (bh + gap),
          w: bw,
          h: bh,
          hp,
          maxHp: hp,
          kind,
          color: BRICK_PALETTE[ch] || "#38bdf8",
          points: Math.round(basePoints * scoreMult),
        });
      }
    }
  };

  /** 将一颗待发射小球吸附在挡板上方（无尽模式球速随波次逐步提升） */
  const spawnBallOnPaddle = (stuck = true): void => {
    const speed = endlessMode
      ? Math.min(7.8, 5.9 + endlessWave * 0.22)
      : Math.min(6.0, 4.15 + (level - 1) * 0.2);
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 0.45;
    balls = [
      {
        x: paddleX + paddleW / 2,
        y: paddleY - 7,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        r: 5.5,
        stuck,
      },
    ];
    comboStreak = 0;
  };

  /** 发射所有吸附在挡板上的待发小球 */
  const releaseStuckBalls = (): boolean => {
    let released = false;
    for (const b of balls) {
      if (b.stuck) {
        b.stuck = false;
        released = true;
      }
    }
    if (released) {
      synth.beep(520, 0.055, "triangle", 0.06);
    }
    return released;
  };

  /** 生成砖块碎裂像素粒子 */
  const spawnDebris = (cx: number, cy: number, color: string, count = 6): void => {
    for (let i = 0; i < count; i++) {
      debris.push({
        x: cx,
        y: cy,
        vx: (Math.random() - 0.5) * 3.8,
        vy: (Math.random() - 0.5) * 3.6 - 0.7,
        size: 3 + Math.floor(Math.random() * 2),
        color,
        life: 0,
        maxLife: 400 + Math.random() * 260,
      });
    }
  };

  /** 概率掉落 5 种增益像素胶囊 */
  const maybeDropPowerUp = (cx: number, cy: number): void => {
    if (Math.random() > 0.2 || powerUps.length >= 3) return;
    const roll = Math.random();
    if (roll < 0.28) {
      powerUps.push({ x: cx, y: cy, vy: 2.1, kind: "wide", label: "W", color: "#38bdf8" });
    } else if (roll < 0.56) {
      powerUps.push({ x: cx, y: cy, vy: 2.2, kind: "multi", label: "M", color: "#a78bfa" });
    } else if (roll < 0.76) {
      powerUps.push({ x: cx, y: cy, vy: 2.15, kind: "fire", label: "F", color: "#f97316" });
    } else if (roll < 0.90) {
      powerUps.push({ x: cx, y: cy, vy: 2.0, kind: "slow", label: "S", color: "#10b981" });
    } else {
      powerUps.push({ x: cx, y: cy, vy: 2.0, kind: "life", label: "+", color: "#fb7185" });
    }
  };

  /** 摧毁单块砖块并递归处理爆破砖 3×3 连锁炸裂 */
  const destroyBrickAt = (index: number, isBlast = false): void => {
    const b = bricks[index];
    if (!b || b.kind === "steel") return;

    bricks.splice(index, 1);
    comboStreak += 1;
    const bonus = comboStreak >= 3 ? Math.min(40, comboStreak * 5) : 0;
    score += b.points + bonus;
    spawnDebris(b.x + b.w / 2, b.y + b.h / 2, b.color, b.kind === "bomb" ? 14 : 6);
    if (!isBlast) {
      maybeDropPowerUp(b.x + b.w / 2, b.y + b.h / 2);
    }

    if (b.kind === "bomb") {
      synth.beep(160, 0.14, "sawtooth", 0.08);
      addFloatText(b.x + b.w / 2, b.y, "BOOM!", "#fda4af");
      // 连锁引爆周围 3×3 格内的所有非钢砖
      for (let i = bricks.length - 1; i >= 0; i--) {
        const nb = bricks[i];
        if (
          nb.kind !== "steel" &&
          Math.abs(nb.row - b.row) <= 1 &&
          Math.abs(nb.col - b.col) <= 1
        ) {
          destroyBrickAt(i, true);
        }
      }
    } else if (comboStreak >= 4 && comboStreak % 2 === 0 && !isBlast) {
      addFloatText(b.x + b.w / 2, b.y, `${comboStreak}连击 +${bonus}`, "#fde047");
    }
  };

  /** 判定场上是否还有可击碎砖块（钢盾砖不计入过关要求） */
  const hasBreakableBricks = (): boolean => bricks.some((b) => b.kind !== "steel");

  /** 绘制游戏单帧画面 */
  const draw = (): void => {
    // 1. 深蓝背景 + 像素点阵网格
    ctx.fillStyle = "#223154";
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = "rgba(148, 178, 255, 0.08)";
    for (let gx = 10; gx < W; gx += 12) {
      for (let gy = 10; gy < H - 48; gy += 12) {
        ctx.fillRect(gx, gy, 2, 2);
      }
    }

    // 顶部生效 Buff 状态指示条
    let buffX = 14;
    const drawBuffBadge = (label: string, sec: number, color: string): void => {
      const txt = `${label} ${Math.ceil(sec)}s`;
      ctx.font = '700 10px "SF Mono", monospace';
      const tw = ctx.measureText(txt).width + 10;
      ctx.fillStyle = "rgba(15, 23, 52, 0.72)";
      ctx.fillRect(buffX, 10, tw, 17);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(buffX + 0.5, 10.5, tw - 1, 16);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(txt, buffX + 5, 19);
      buffX += tw + 6;
    };
    if (wideTimerMs > 0) drawBuffBadge("加宽", wideTimerMs / 1000, "#38bdf8");
    if (fireTimerMs > 0) drawBuffBadge("火球", fireTimerMs / 1000, "#fb923c");
    if (slowTimerMs > 0) drawBuffBadge("缓速", slowTimerMs / 1000, "#34d399");

    // 2. 底部装饰分隔线
    ctx.fillStyle = "rgba(186, 204, 255, 0.22)";
    ctx.fillRect(24, H - 14, W - 48, 2);

    // 3. 砖块
    for (const b of bricks) {
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = "rgba(255, 255, 255, 0.32)";
      ctx.fillRect(b.x, b.y, b.w, 2);
      ctx.fillStyle = "rgba(15, 23, 42, 0.3)";
      ctx.fillRect(b.x, b.y + b.h - 2, b.w, 2);

      if (b.kind === "armor" && b.hp > 1) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2);
      } else if (b.kind === "bomb") {
        // 爆破砖中心白色菱形星标
        const cx = Math.round(b.x + b.w / 2);
        const cy = Math.round(b.y + b.h / 2);
        ctx.fillStyle = "#fff1f2";
        ctx.fillRect(cx - 2, cy - 2, 4, 4);
        ctx.fillRect(cx - 4, cy - 1, 8, 2);
      } else if (b.kind === "steel") {
        // 钢铁护盾砖斜纹与四角铆钉
        ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2);
        ctx.fillStyle = "#cbd5e1";
        ctx.fillRect(b.x + 3, b.y + 3, 2, 2);
        ctx.fillRect(b.x + b.w - 5, b.y + 3, 2, 2);
      }
    }

    // 4. 掉落胶囊
    for (const p of powerUps) {
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x - 10), Math.round(p.y - 7), 20, 14);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(p.x - 10) + 0.5, Math.round(p.y - 7) + 0.5, 19, 13);
      ctx.fillStyle = "#ffffff";
      ctx.font = '700 10px "SF Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(p.label, Math.round(p.x), Math.round(p.y + 0.5));
    }

    // 5. 碎裂像素粒子
    for (const d of debris) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - d.life / d.maxLife);
      ctx.fillStyle = d.color;
      ctx.fillRect(Math.round(d.x), Math.round(d.y), d.size, d.size);
      ctx.restore();
    }

    // 6. 像素挡板
    ctx.fillStyle =
      fireTimerMs > 0 ? "#fb923c" : wideTimerMs > 0 ? "#38bdf8" : "#cbd5e1";
    ctx.fillRect(Math.round(paddleX), paddleY, Math.round(paddleW), paddleH);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(Math.round(paddleX + 2), paddleY + 1, Math.round(paddleW - 4), 2);

    // 7. 小球（含待发球虚线瞄准提示 + 穿透火球光晕）
    for (const ball of balls) {
      if (ball.stuck && phase === "playing") {
        ctx.save();
        ctx.strokeStyle = "rgba(186, 210, 255, 0.55)";
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ball.x, ball.y);
        ctx.lineTo(ball.x + ball.vx * 11, ball.y + ball.vy * 11);
        ctx.stroke();
        ctx.restore();
      }
      if (fireTimerMs > 0) {
        ctx.fillStyle = "rgba(251, 146, 60, 0.35)";
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, ball.r + 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fed7aa";
      } else {
        ctx.fillStyle = "#f8fafc";
      }
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fireTimerMs > 0 ? "#f97316" : "#93c5fd";
      ctx.fillRect(Math.round(ball.x - 1.5), Math.round(ball.y - 2.5), 2, 2);
    }

    // 8. 飘字提示
    for (const ft of floatTexts) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - ft.life / ft.maxLife);
      ctx.font = '800 11.5px "SF Mono", "PingFang SC", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, Math.round(ft.x), Math.round(ft.y));
      ctx.restore();
    }

    // 9. 新关卡横幅提示（不遮挡视线，1.8 秒后平滑淡出）
    if (bannerMs > 0 && bannerText) {
      const alpha = Math.min(1, bannerMs / 400);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "rgba(15, 23, 52, 0.84)";
      ctx.fillRect(54, H * 0.56 - 20, W - 108, 40);
      ctx.strokeStyle = "rgba(148, 174, 255, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(54.5, H * 0.56 - 19.5, W - 109, 39);
      ctx.fillStyle = "#ffffff";
      ctx.font = '700 13px -apple-system, "PingFang SC", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(bannerText, W / 2, H * 0.56 - 4);
      ctx.fillStyle = "#93c5fd";
      ctx.font = '500 10.5px -apple-system, "PingFang SC", sans-serif';
      ctx.fillText("点击画布或按空格发球", W / 2, H * 0.56 + 11);
      ctx.restore();
    }
  };

  /** 显示遮罩卡片 */
  const showOverlay = (
    title: string,
    sub: string,
    btnLabel: string,
    secondaryLabel = "清空排名",
  ): void => {
    ovTitleEl.textContent = title;
    ovSubEl.textContent = sub;
    btnStart.textContent = btnLabel;
    btnClearRank.textContent = secondaryLabel;
    renderLeaderboard(loadBreakoutScores());
    overlayEl.hidden = false;
  };

  /** 播放通关庆祝三连音 */
  const playVictoryFanfare = (): void => {
    const notes = [523, 659, 784, 1046];
    notes.forEach((f, idx) => {
      window.setTimeout(() => synth.beep(f, 0.12, "triangle", 0.08), idx * 95);
    });
  };

  /** 从第 10 关通关弹窗正式进入无尽挑战模式（随机轮换前 10 关阵型，球速与难度递增） */
  const enterEndlessMode = (): void => {
    endlessMode = true;
    endlessWave = 1;
    endlessBag = [];
    lastEndlessIdx = LEVEL_DEFS.length - 1;
    level = LEVEL_DEFS.length + 1;
    lives = Math.min(4, lives + 1);
    wideTimerMs = 0;
    fireTimerMs = 0;
    slowTimerMs = 0;
    paddleW = resolveStagePaddleWidth();
    paddleX = (W - paddleW) / 2;
    powerUps = [];
    debris = [];
    floatTexts = [];
    currentLevelDef = drawNextEndlessLevelDef();
    buildLevelBricks(currentLevelDef, level);
    spawnBallOnPaddle(true);
    bannerText = `无尽 #1 · ${currentLevelDef.name}`;
    bannerMs = 2200;
    phase = "playing";
    overlayEl.hidden = true;
    renderHud();
    lastFrameMs = performance.now();
    stopLoop();
    rafId = window.requestAnimationFrame(step);
  };

  /** 停止 rAF 循环 */
  const stopLoop = (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  /** 单帧物理推进 */
  const step = (nowMs: number): void => {
    if (phase !== "playing") {
      rafId = null;
      return;
    }
    const dt = Math.min(34, Math.max(4, nowMs - lastFrameMs));
    lastFrameMs = nowMs;
    const scale = dt / 16.67;

    if (bannerMs > 0) {
      bannerMs = Math.max(0, bannerMs - dt);
    }

    // 键盘控制挡板
    const keySpeed = 6.4 * scale;
    if (keysLeft) paddleX -= keySpeed;
    if (keysRight) paddleX += keySpeed;
    paddleX = Math.max(6, Math.min(W - paddleW - 6, paddleX));

    // Buff 倒计时
    if (wideTimerMs > 0) {
      wideTimerMs = Math.max(0, wideTimerMs - dt);
      if (wideTimerMs === 0) {
        const stageW = resolveStagePaddleWidth();
        if (paddleW !== stageW) {
          const center = paddleX + paddleW / 2;
          paddleW = stageW;
          paddleX = Math.max(6, Math.min(W - paddleW - 6, center - paddleW / 2));
        }
      }
    }
    if (fireTimerMs > 0) fireTimerMs = Math.max(0, fireTimerMs - dt);
    if (slowTimerMs > 0) slowTimerMs = Math.max(0, slowTimerMs - dt);

    // 更新道具胶囊
    for (let i = powerUps.length - 1; i >= 0; i--) {
      const p = powerUps[i];
      p.y += p.vy * scale;
      if (
        p.y + 7 >= paddleY &&
        p.y - 7 <= paddleY + paddleH &&
        p.x + 10 >= paddleX &&
        p.x - 10 <= paddleX + paddleW
      ) {
        synth.beep(740, 0.09, "square", 0.06);
        if (p.kind === "wide") {
          const center = paddleX + paddleW / 2;
          paddleW = Math.min(120, Math.round(basePaddleW * 1.48));
          paddleX = Math.max(6, Math.min(W - paddleW - 6, center - paddleW / 2));
          wideTimerMs = 12_000;
          addFloatText(p.x, paddleY - 12, "挡板加宽!", "#38bdf8");
        } else if (p.kind === "multi" && balls.length > 0 && balls.length < 6) {
          releaseStuckBalls();
          const src = balls[0];
          const spd = Math.hypot(src.vx, src.vy) || 4.4;
          balls.push(
            { x: src.x, y: src.y, vx: -spd * 0.55, vy: -Math.abs(spd * 0.83), r: src.r },
            { x: src.x, y: src.y, vx: spd * 0.55, vy: -Math.abs(spd * 0.83), r: src.r },
          );
          addFloatText(p.x, paddleY - 12, "多球分裂!", "#c4b5fd");
        } else if (p.kind === "fire") {
          fireTimerMs = 8_000;
          addFloatText(p.x, paddleY - 12, "穿透火球!", "#fb923c");
        } else if (p.kind === "slow") {
          slowTimerMs = 10_000;
          addFloatText(p.x, paddleY - 12, "缓速护航!", "#34d399");
        } else if (p.kind === "life") {
          lives = Math.min(4, lives + 1);
          renderHud();
          addFloatText(p.x, paddleY - 12, "生命 +1", "#fb7185");
        }
        powerUps.splice(i, 1);
        continue;
      }
      if (p.y > H + 16) {
        powerUps.splice(i, 1);
      }
    }

    // 更新碎裂粒子与飘字
    for (let i = debris.length - 1; i >= 0; i--) {
      const d = debris[i];
      d.life += dt;
      d.x += d.vx * scale;
      d.y += d.vy * scale;
      d.vy += 0.12 * scale;
      if (d.life >= d.maxLife) debris.splice(i, 1);
    }
    for (let i = floatTexts.length - 1; i >= 0; i--) {
      const ft = floatTexts[i];
      ft.life += dt;
      ft.y += ft.vy * scale;
      if (ft.life >= ft.maxLife) floatTexts.splice(i, 1);
    }

    // 更新所有小球碰撞
    const speedFactor = slowTimerMs > 0 ? 0.74 : 1;
    for (let bi = balls.length - 1; bi >= 0; bi--) {
      const ball = balls[bi];
      if (ball.stuck) {
        ball.x = paddleX + paddleW / 2;
        ball.y = paddleY - ball.r - 1.5;
        continue;
      }

      ball.x += ball.vx * scale * speedFactor;
      ball.y += ball.vy * scale * speedFactor;

      // 左右顶壁反弹
      if (ball.x - ball.r < 0) {
        ball.x = ball.r;
        ball.vx = Math.abs(ball.vx);
        synth.beep(320, 0.03, "triangle", 0.04);
      } else if (ball.x + ball.r > W) {
        ball.x = W - ball.r;
        ball.vx = -Math.abs(ball.vx);
        synth.beep(320, 0.03, "triangle", 0.04);
      }
      if (ball.y - ball.r < 0) {
        ball.y = ball.r;
        ball.vy = Math.abs(ball.vy);
        synth.beep(360, 0.03, "triangle", 0.04);
      }

      // 挡板碰撞
      if (
        ball.vy > 0 &&
        ball.y + ball.r >= paddleY &&
        ball.y - ball.r <= paddleY + paddleH + 3 &&
        ball.x + ball.r >= paddleX &&
        ball.x - ball.r <= paddleX + paddleW
      ) {
        comboStreak = 0;
        const hitRatio = (ball.x - (paddleX + paddleW / 2)) / (paddleW / 2);
        const clamped = Math.max(-0.92, Math.min(0.92, hitRatio));
        const maxSpeed = endlessMode ? Math.min(8.4, 7.2 + endlessWave * 0.15) : 7.0;
        const speed = Math.min(maxSpeed, Math.hypot(ball.vx, ball.vy) * 1.01);
        const angle = clamped * (Math.PI * 0.38);
        ball.vx = Math.sin(angle) * speed;
        ball.vy = -Math.cos(angle) * speed;
        ball.y = paddleY - ball.r - 0.5;
        synth.beep(460, 0.045, "triangle", 0.06);
      }

      // 砖块碰撞
      for (let k = bricks.length - 1; k >= 0; k--) {
        const b = bricks[k];
        if (
          ball.x + ball.r > b.x &&
          ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y &&
          ball.y - ball.r < b.y + b.h
        ) {
          const isFireThrough = fireTimerMs > 0 && b.kind !== "steel";
          if (!isFireThrough) {
            const overlapL = ball.x + ball.r - b.x;
            const overlapR = b.x + b.w - (ball.x - ball.r);
            const overlapT = ball.y + ball.r - b.y;
            const overlapB = b.y + b.h - (ball.y - ball.r);
            if (Math.min(overlapL, overlapR) < Math.min(overlapT, overlapB)) {
              ball.vx = -ball.vx;
            } else {
              ball.vy = -ball.vy;
            }
          }

          if (b.kind === "steel") {
            synth.beep(260, 0.04, "square", 0.04);
            break;
          }

          if (isFireThrough) {
            destroyBrickAt(k, false);
            synth.beep(640, 0.045, "square", 0.05);
          } else {
            b.hp -= 1;
            if (b.hp <= 0) {
              destroyBrickAt(k, false);
              synth.beep(560 + Math.min(360, comboStreak * 28), 0.05, "square", 0.05);
            } else {
              b.color = "#fde68a";
              synth.beep(420, 0.04, "square", 0.05);
            }
          }
          renderHud();
          if (!isFireThrough) break;
        }
      }

      if (ball.y - ball.r > H + 12) {
        balls.splice(bi, 1);
      }
    }

    // 全部可击碎砖块清空 -> 第 10 关弹出「是否进入无尽模式」确认，其余关卡直接晋级！
    if (!hasBreakableBricks()) {
      powerUps = [];
      wideTimerMs = 0;
      fireTimerMs = 0;
      slowTimerMs = 0;

      if (!endlessMode && level === LEVEL_DEFS.length) {
        score += 300;
        phase = "victory_prompt";
        stopLoop();
        renderHud();
        draw();
        playVictoryFanfare();
        showOverlay(
          "通关全部 10 关！",
          `当前得分 ${score} 分 · 是否进入无尽模式？（随机关卡轮换，球速与难度递增，奖励 +1 生命）`,
          "进入无尽模式",
          "见好就收（结算）",
        );
        return;
      }

      level += 1;
      if (endlessMode) {
        endlessWave += 1;
        score += 150 + endlessWave * 25;
        currentLevelDef = drawNextEndlessLevelDef();
      } else {
        score += 120;
        currentLevelDef = LEVEL_DEFS[level - 1];
      }
      paddleW = resolveStagePaddleWidth();
      paddleX = (W - paddleW) / 2;
      buildLevelBricks(currentLevelDef, level);
      spawnBallOnPaddle(true);
      bannerText = endlessMode
        ? `无尽 #${endlessWave} · ${currentLevelDef.name}`
        : `关卡 ${level} · ${currentLevelDef.name}`;
      bannerMs = 2000;
      renderHud();
      synth.beep(880, 0.14, "triangle", 0.08);
    }

    // 全部球掉落 -> 扣除生命或结算
    if (balls.length === 0) {
      lives -= 1;
      synth.beep(190, 0.16, "sawtooth", 0.06);
      renderHud();
      if (lives <= 0) {
        phase = "gameover";
        saveBreakoutScore(score, level);
        draw();
        const reachLabel = endlessMode
          ? `无尽模式第 ${endlessWave} 轮`
          : `关卡 ${level}`;
        showOverlay("本局结束", `最终得分 ${score} 分 · 止步${reachLabel}`, "再来一局");
        stopLoop();
        return;
      }
      powerUps = [];
      wideTimerMs = 0;
      fireTimerMs = 0;
      slowTimerMs = 0;
      paddleW = resolveStagePaddleWidth();
      paddleX = (W - paddleW) / 2;
      spawnBallOnPaddle(true);
    }

    draw();
    rafId = window.requestAnimationFrame(step);
  };

  /** 开启新的一局 */
  const startNewGame = (): void => {
    score = 0;
    level = 1;
    lives = 3;
    endlessMode = false;
    endlessWave = 0;
    endlessBag = [];
    lastEndlessIdx = -1;
    currentLevelDef = LEVEL_DEFS[0];
    wideTimerMs = 0;
    fireTimerMs = 0;
    slowTimerMs = 0;
    paddleW = basePaddleW;
    paddleX = (W - paddleW) / 2;
    debris = [];
    floatTexts = [];
    powerUps = [];
    buildLevelBricks(currentLevelDef, level);
    spawnBallOnPaddle(false);
    bannerText = `关卡 1 · ${currentLevelDef.name}`;
    bannerMs = 1500;
    phase = "playing";
    overlayEl.hidden = true;
    renderHud();
    lastFrameMs = performance.now();
    stopLoop();
    rafId = window.requestAnimationFrame(step);
  };

  /** 暂停或恢复游戏 */
  const togglePause = (): void => {
    if (phase === "playing") {
      phase = "paused";
      stopLoop();
      renderHud();
      showOverlay("游戏暂停", "按空格或点击继续回到战局", "继续游戏");
    } else if (phase === "paused") {
      phase = "playing";
      overlayEl.hidden = true;
      renderHud();
      lastFrameMs = performance.now();
      rafId = window.requestAnimationFrame(step);
    }
  };

  // ── 输入监听 ──
  const onMouseMove = (e: MouseEvent): void => {
    if (phase !== "playing") return;
    const rect = canvas.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    paddleX = Math.max(6, Math.min(W - paddleW - 6, relX - paddleW / 2));
  };

  const onCanvasClick = (): void => {
    if (phase === "playing") {
      releaseStuckBalls();
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") {
      keysLeft = true;
    } else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") {
      keysRight = true;
    } else if (e.code === "Space") {
      e.preventDefault();
      if (phase === "victory_prompt") {
        enterEndlessMode();
      } else if (phase === "ready" || phase === "gameover") {
        startNewGame();
      } else if (phase === "playing" && balls.some((b) => b.stuck)) {
        releaseStuckBalls();
      } else {
        togglePause();
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") keysLeft = false;
    if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") keysRight = false;
  };

  /** 彻底关闭彩蛋并释放全部动画、音频与事件监听 */
  const cleanup = (): void => {
    stopLoop();
    if (score > 0 && phase !== "gameover") {
      saveBreakoutScore(score, level);
    }
    canvas.removeEventListener("mousemove", onMouseMove);
    canvas.removeEventListener("click", onCanvasClick);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    synth.close();
    backdrop.remove();
    activeBreakoutCleanup = null;
  };

  activeBreakoutCleanup = cleanup;

  canvas.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("click", onCanvasClick);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  btnStart.addEventListener("click", () => {
    if (phase === "victory_prompt") enterEndlessMode();
    else if (phase === "paused") togglePause();
    else startNewGame();
  });
  btnPause.addEventListener("click", () => {
    if (phase === "playing" || phase === "paused") togglePause();
  });
  btnRestart.addEventListener("click", () => startNewGame());
  btnSound.addEventListener("click", () => {
    synth.enabled = !synth.enabled;
    btnSound.textContent = synth.enabled ? "🔊" : "🔇";
  });
  btnClose.addEventListener("click", () => cleanup());
  btnClearRank.addEventListener("click", () => {
    if (phase === "victory_prompt") {
      phase = "gameover";
      saveBreakoutScore(score, level);
      showOverlay("完美通关！", `最终得分 ${score} 分 · 已计入本地最高排名`, "再来一局");
      return;
    }
    try {
      window.localStorage.removeItem(SCORE_STORAGE_KEY);
    } catch {
      // 忽略异常
    }
    renderLeaderboard([]);
  });
  const openedAt = Date.now();
  backdrop.addEventListener("click", (e) => {
    // 刚弹出 550ms 内屏蔽遮罩误触关闭，防止连点 10 次时的惯性第 11、12 下把游戏立刻点关
    if (Date.now() - openedAt < 550) return;
    if (e.target === backdrop) cleanup();
  });

  // 初始静态绘制关卡 1 像素猫耳预览背景 + 开始菜单
  currentLevelDef = LEVEL_DEFS[0];
  buildLevelBricks(currentLevelDef, 1);
  spawnBallOnPaddle(true);
  renderHud();
  draw();
  showOverlay("哈基米打砖块", "10 套原创像素关卡 · 爆破砖 / 火球 / 多球分裂", "开始游戏");
}

/**
 * 绑定左上角应用图标的猫爪点击动效与连续 10 次点击触发打砖块彩蛋。
 * @returns 无返回值
 */
export function initBrandEasterEgg(): void {
  const iconBtn = document.getElementById("brand-icon-btn");
  const badgeEl = document.getElementById("brand-combo-badge");
  if (!iconBtn || !badgeEl) return;

  let comboCount = 0;
  let resetTimer: number | null = null;

  const resetCombo = (): void => {
    comboCount = 0;
    badgeEl.hidden = true;
    badgeEl.textContent = "";
    if (resetTimer !== null) {
      window.clearTimeout(resetTimer);
      resetTimer = null;
    }
  };

  iconBtn.addEventListener("click", () => {
    // 游戏弹窗已开启时忽略图标点击
    if (activeBreakoutCleanup) return;

    // 图标弹跳动效重触发
    iconBtn.classList.remove("bouncing");
    void iconBtn.offsetWidth;
    iconBtn.classList.add("bouncing");

    comboCount += 1;
    const currentStep = comboCount;
    badgeEl.textContent = String(currentStep);
    badgeEl.hidden = false;
    badgeEl.classList.remove("pop");
    void badgeEl.offsetWidth;
    badgeEl.classList.add("pop");

    spawnAlternatingPawTrail(iconBtn, currentStep);

    if (resetTimer !== null) {
      window.clearTimeout(resetTimer);
    }
    if (currentStep >= EASTER_EGG_TARGET_CLICKS) {
      // 立刻归零连击计数，避免关闭后惯性点击立刻重复弹出
      comboCount = 0;
      resetTimer = window.setTimeout(() => {
        badgeEl.hidden = true;
        badgeEl.textContent = "";
        resetTimer = null;
      }, 450);
      openBreakoutEasterEgg();
      return;
    }
    resetTimer = window.setTimeout(() => {
      resetCombo();
    }, COMBO_RESET_MS);
  });
}
