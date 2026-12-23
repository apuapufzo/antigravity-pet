/**
 * Antigravity 宿主联名主题插件同步引擎
 * 严格遵循 Antigravity /theme 插件规范，将桌宠强调色、预设意境皮肤或自定义壁纸
 * 热生成为标准主题插件目录（~/.gemini/config/plugins/antigravity-pet-theme/），
 * 全程不触碰宿主私有配置，不自动覆盖用户当前选中主题。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  BackgroundPresetId,
  HostComposerStyle,
  HostThemeSyncConfig,
  HostThemeSyncStatus,
  UiConfig,
} from "../src/shared/protocol";

/** 插件目录名（安装于 ~/.gemini/config/plugins/ 下） */
export const HOST_THEME_PLUGIN_DIR_NAME = "antigravity-pet-theme";

/** Antigravity 主题预设列表中展示的联名标签（非保留名，深浅双模式共用） */
export const HOST_THEME_PRESET_LABEL = "Antigravity Pet";

/** 栅格壁纸安全体积上限（Antigravity 上限 4 MiB，此处预留缓冲至 3.6 MiB） */
export const MAX_RASTER_BYTES = Math.floor(3.6 * 1024 * 1024);

/** SVG 壁纸安全体积上限（Antigravity 上限 512 KiB，此处预留缓冲至 480 KiB） */
export const MAX_SVG_BYTES = 480 * 1024;

/** 默认的联名主题插件绝对目录 */
export const DEFAULT_HOST_THEME_PLUGIN_DIR = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "plugins",
  HOST_THEME_PLUGIN_DIR_NAME,
);

/** 联名主题深浅模式类型 */
export type HostThemeMode = "light" | "dark";

/** 自定义大图压缩回调（由主进程注入 Electron nativeImage 实现，便于单测解耦） */
export type CompressImageCallback = (
  srcPath: string,
  maxBytes: number,
) => { ext: string; buffer: Buffer } | null;

/** 同步函数入参 */
export interface SyncHostThemeOptions {
  /** 目标插件目录（默认 ~/.gemini/config/plugins/antigravity-pet-theme） */
  pluginDir?: string;
  /** 桌宠外观配置 */
  ui: UiConfig;
  /** 联名主题同步配置 */
  themeSync: HostThemeSyncConfig;
  /** 可选大图压缩回调 */
  compressImageToLimit?: CompressImageCallback;
}

/** 经 WCAG AA 自动校正后的主题色集合 */
export interface CalibratedAccent {
  primary: string;
  primaryForeground: string;
  link: string;
  homeGlow: string;
}

/** 主题壁纸配置片段 */
interface WallpaperSurfaceSpec {
  src: string;
  rendering: "auto" | "pixelated";
  opacity: number;
}

/** 单个模式主题 JSON 结构 */
export interface HostThemeJson {
  id: string;
  label: string;
  mode: HostThemeMode;
  seeds: Record<string, string>;
  syntax: Record<string, string>;
  wallpapers?: {
    home?: WallpaperSurfaceSpec;
    chat?: WallpaperSurfaceSpec;
  };
}

/** 预设意境皮肤的微弱底色倾向（保持极高可读性，仅带 3%~5% 色相呼吸感） */
interface SurfacePalette {
  background: string;
  sidebar: string;
  card: string;
  sidebarStrong: string;
  cardStrong: string;
  foreground: string;
  codeForeground: string;
  border: string;
  cardBorder: string;
  borderStrong: string;
  cardBorderStrong: string;
  success: string;
  warning: string;
  error: string;
}

const SUPPORTED_RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/**
 * 规范化十六进制颜色为 6 位不透明小写格式（#rrggbb），非法值返回回退色。
 * @param hex 原始颜色字符串
 * @param fallback 兜底颜色（默认 #5b7cfa）
 * @returns 标准 #rrggbb 字符串
 */
export function normalizeHex(hex: string | undefined, fallback = "#5b7cfa"): string {
  const raw = (hex || "").trim();
  const shortMatch = raw.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const fullMatch = raw.match(/^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/);
  if (fullMatch) {
    return `#${fullMatch[1].toLowerCase()}`;
  }
  return fallback;
}

/**
 * 将 #rrggbb 转换为 RGB 数值对象（0~255）。
 * @param hex 十六进制颜色
 * @returns RGB 对象
 */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHex(hex).slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

/**
 * 将 RGB 数值转换为标准 #rrggbb 字符串。
 * @param r 红通道（0~255）
 * @param g 绿通道（0~255）
 * @param b 蓝通道（0~255）
 * @returns 标准 #rrggbb 字符串
 */
export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clamp(n).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 将 #rrggbb 转换为 HSL（h: 0~360, s: 0~1, l: 0~1）。
 * @param hex 十六进制颜色
 * @returns HSL 对象
 */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const { r, g, b } = hexToRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }

  return { h, s, l };
}

/**
 * 将 HSL 转换回 #rrggbb。
 * @param h 色相（0~360）
 * @param s 饱和度（0~1）
 * @param l 亮度（0~1）
 * @returns 标准 #rrggbb 字符串
 */
export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));

  if (sat === 0) {
    const v = Math.round(light * 255);
    return rgbToHex(v, v, v);
  }

  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const hue2rgb = (t: number): number => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };

  const hk = hue / 360;
  return rgbToHex(hue2rgb(hk + 1 / 3) * 255, hue2rgb(hk) * 255, hue2rgb(hk - 1 / 3) * 255);
}

/**
 * 计算颜色的 WCAG 2.1 相对亮度（0~1）。
 * @param hex 十六进制颜色
 * @returns 相对亮度
 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * 计算两种颜色的 WCAG 2.1 对比度（范围 1~21）。
 * @param hexA 颜色 A
 * @param hexB 颜色 B
 * @returns 对比度数值
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * 按线性比例混合两种不透明颜色。
 * @param hexA 颜色 A
 * @param hexB 颜色 B
 * @param ratioB 颜色 B 的权重（0~1）
 * @returns 混合后的 #rrggbb
 */
function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
}

/**
 * 针对浅色或深色模式自动校正强调色，保证按钮前景字对比度与底面/卡片对比度均达到 WCAG AA (>= 4.5:1)。
 * @param rawHex 用户或预设原始强调色
 * @param mode 目标模式（light / dark）
 * @param bgHex 主背景色
 * @param cardHex 卡片背景色
 * @returns 校正后的主色、按钮前景色、链接色与首页光晕色
 */
export function calibrateAccentForMode(
  rawHex: string,
  mode: HostThemeMode,
  bgHex: string,
  cardHex: string,
): CalibratedAccent {
  const safeHex = normalizeHex(rawHex, "#5b7cfa");
  const { h, s, l } = hexToHsl(safeHex);

  if (mode === "light") {
    // 浅色模式：降低亮度直到与背景、卡片、纯白按钮文字对比度均 >= 4.5:1
    const sat = Math.min(0.88, s);
    let light = Math.min(l, 0.56);
    let candidate = hslToHex(h, sat, light);
    const white = "#ffffff";

    while (
      light > 0.16 &&
      (contrastRatio(candidate, bgHex) < 4.55 ||
        contrastRatio(candidate, cardHex) < 4.55 ||
        contrastRatio(white, candidate) < 4.55)
    ) {
      light -= 0.015;
      candidate = hslToHex(h, sat, light);
    }

    // 极端色兜底
    if (
      contrastRatio(candidate, bgHex) < 4.5 ||
      contrastRatio(candidate, cardHex) < 4.5 ||
      contrastRatio(white, candidate) < 4.5
    ) {
      candidate = "#2f54eb";
    }

    const glowBase = hslToHex(h, Math.min(0.82, Math.max(0.42, sat)), 0.62);
    return {
      primary: candidate,
      primaryForeground: white,
      link: candidate,
      homeGlow: `${glowBase}2e`,
    };
  }

  // 深色模式：保持柔和亮丽，优先使用深墨蓝前景文字 (#0b1020) 以兼得背景高对比与按钮高对比
  const darkInk = "#0b1020";
  const sat = s < 0.08 ? s : Math.min(0.86, Math.max(0.48, s));
  let light = Math.max(0.58, Math.min(0.76, l < 0.55 ? 0.68 : l));
  let candidate = hslToHex(h, sat, light);

  while (
    light < 0.88 &&
    (contrastRatio(candidate, bgHex) < 4.6 ||
      contrastRatio(candidate, cardHex) < 4.6 ||
      contrastRatio(darkInk, candidate) < 4.6)
  ) {
    light += 0.015;
    candidate = hslToHex(h, sat, light);
  }

  if (
    contrastRatio(candidate, bgHex) < 4.5 ||
    contrastRatio(candidate, cardHex) < 4.5 ||
    contrastRatio(darkInk, candidate) < 4.5
  ) {
    candidate = "#88a8ff";
  }

  // 链接色在深色模式下再稍微提亮一点以保证长文易读
  let linkLight = Math.min(0.84, hexToHsl(candidate).l + 0.04);
  let link = hslToHex(h, sat, linkLight);
  while (
    linkLight < 0.9 &&
    (contrastRatio(link, bgHex) < 4.6 || contrastRatio(link, cardHex) < 4.6)
  ) {
    linkLight += 0.015;
    link = hslToHex(h, sat, linkLight);
  }

  const glowBase = hslToHex(h, Math.min(0.85, Math.max(0.45, sat)), 0.58);
  return {
    primary: candidate,
    primaryForeground: darkInk,
    link,
    homeGlow: `${glowBase}44`,
  };
}

/**
 * 获取各预设皮肤对应的基础表面色板（默认或非 follow 模式使用经典星夜/晴空色板）。
 * @param mode 深浅模式
 * @param preset 皮肤标识
 * @returns 表面色板
 */
function resolveSurfacePalette(mode: HostThemeMode, preset: BackgroundPresetId): SurfacePalette {
  if (mode === "light") {
    const tintMap: Record<BackgroundPresetId, { bg: string; side: string; card: string }> = {
      default: { bg: "#f6f8fd", side: "#e3ebfb", card: "#ffffff" },
      celadon: { bg: "#f3f8f6", side: "#d7ece5", card: "#fcfffe" },
      sunset: { bg: "#fdf7f2", side: "#f6e2d2", card: "#fffdfb" },
      aurora: { bg: "#f4f6fd", side: "#dde6fb", card: "#fcfdff" },
      sakura: { bg: "#fdf5f8", side: "#f6dde8", card: "#fffcfd" },
      custom: { bg: "#f6f8fd", side: "#e3ebfb", card: "#ffffff" },
    };
    const t = tintMap[preset] ?? tintMap.default;
    return {
      background: t.bg,
      sidebar: t.side,
      card: t.card,
      sidebarStrong: mixHex(t.side, "#c5d3ec", 0.34),
      cardStrong: "#ffffff",
      foreground: "#161d2f",
      codeForeground: "#274396",
      border: "#1824421a",
      cardBorder: "#18244222",
      borderStrong: "#18244236",
      cardBorderStrong: "#18244242",
      success: "#147a4b",
      warning: "#9c5700",
      error: "#c62839",
    };
  }

  const darkTintMap: Record<BackgroundPresetId, { bg: string; side: string; card: string }> = {
    default: { bg: "#111625", side: "#0c1328", card: "#182035" },
    celadon: { bg: "#0f1a1b", side: "#0a1c1e", card: "#162527" },
    sunset: { bg: "#1b1418", side: "#211219", card: "#261c22" },
    aurora: { bg: "#0f1526", side: "#0c142e", card: "#172038" },
    sakura: { bg: "#1a141d", side: "#201226", card: "#241c29" },
    custom: { bg: "#111625", side: "#0c1328", card: "#182035" },
  };
  const t = darkTintMap[preset] ?? darkTintMap.default;
  return {
    background: t.bg,
    sidebar: t.side,
    card: t.card,
    sidebarStrong: mixHex(t.side, "#05070e", 0.35),
    cardStrong: mixHex(t.card, "#2b3757", 0.28),
    foreground: "#e8eefc",
    codeForeground: "#a8c7ff",
    border: "#d8e4ff1c",
    cardBorder: "#d8e4ff24",
    borderStrong: "#d8e4ff3a",
    cardBorderStrong: "#d8e4ff45",
    success: "#5be09d",
    warning: "#f6be58",
    error: "#ff7e8b",
  };
}

/**
 * 构建护眼且高对比的 Prism 代码语法配色表。
 * @param mode 深浅模式
 * @param primary 校正后的强调色
 * @returns Prism 语法映射
 */
function buildSyntaxPalette(mode: HostThemeMode, primary: string): Record<string, string> {
  if (mode === "light") {
    return {
      comment: "#5f6c85",
      punctuation: "#55627a",
      property: "#1e56a0",
      deleted: "#c42b3c",
      inserted: "#157a4c",
      tag: "#b93368",
      constant: "#7a3fb5",
      number: "#9b4d00",
      string: "#166f4a",
      attrName: "#6e42b5",
      builtin: "#1d5fa7",
      operator: "#3c527a",
      variable: "#233252",
      attrValue: "#166f4a",
      keyword: primary,
      function: "#2549b3",
      className: "#8d4d00",
      regex: "#a63a50",
    };
  }

  return {
    comment: "#8694b5",
    punctuation: "#9aa8c7",
    property: "#86c5ff",
    deleted: "#ff8090",
    inserted: "#6ee7a8",
    tag: "#ff8ab5",
    constant: "#c79bff",
    number: "#f8be74",
    string: "#8ee3a8",
    attrName: "#cfa6ff",
    builtin: "#7dd3fc",
    operator: "#9ec5ff",
    variable: "#e2e9fb",
    attrValue: "#8ee3a8",
    keyword: primary,
    function: "#93b7ff",
    className: "#fcd38d",
    regex: "#fda4af",
  };
}

/**
 * 确定性伪随机生成器（LCG），确保每次生成的像素星图构图稳定美观且无闪烁抖动。
 * @param seed 初始种子
 * @returns 返回 [0, 1) 浮点数的闭包函数
 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * 生成蓬松多瓣 16-bit 积云轮廓（由多个重叠像素圆丘合成，呈现吉卜力/星露谷风格的立体蓬松云朵）。
 * @param x 云朵基准左上角 X
 * @param y 云朵基准左上角 Y
 * @param puffs 构成云朵的圆丘列表 [cx相对偏移, cy相对偏移, 半径r]
 * @param baseY 云底平齐裁切相对 Y（平底积云更耐看）
 * @param colors 3 阶像素云色板（顶光高光、主体、底部阴影）
 * @returns SVG <g> 片段
 */
function renderFluffyPixelCloud(
  x: number,
  y: number,
  puffs: Array<[number, number, number]>,
  baseY: number,
  colors: { top: string; mid: string; shade: string; rim: string },
): string {
  // 先计算像素占用网格，再根据上下邻接像素决定高光/主体/阴影着色
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  for (const [cx, cy, r] of puffs) {
    minX = Math.min(minX, Math.floor(cx - r));
    maxX = Math.max(maxX, Math.ceil(cx + r));
    minY = Math.min(minY, Math.floor(cy - r));
  }
  const maxY = baseY;
  const filled = new Set<string>();
  const key = (px: number, py: number) => `${px},${py}`;

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      for (const [cx, cy, r] of puffs) {
        if (Math.hypot(px - cx, py - cy) <= r + 0.15) {
          filled.add(key(px, py));
          break;
        }
      }
    }
  }

  // 按行合并同色连续像素段（极大减少 SVG 节点数，文件更轻）
  const rects: string[] = [];
  for (let py = minY; py <= maxY; py++) {
    let runColor = "";
    let runStart = 0;
    let runLen = 0;
    const flush = () => {
      if (runLen > 0 && runColor) {
        rects.push(
          `<rect x="${x + runStart}" y="${y + py}" width="${runLen}" height="1" fill="${runColor}"/>`,
        );
      }
      runColor = "";
      runLen = 0;
    };

    for (let px = minX; px <= maxX; px++) {
      if (!filled.has(key(px, py))) {
        flush();
        continue;
      }
      const hasAbove1 = filled.has(key(px, py - 1));
      const hasAbove2 = filled.has(key(px, py - 2));
      const hasLeft = filled.has(key(px - 1, py));
      const hasBelow1 = filled.has(key(px, py + 1));
      const hasBelow2 = filled.has(key(px, py + 2));

      let fill = colors.mid;
      if (!hasAbove1) {
        fill = colors.top;
      } else if (!hasAbove2 || (!hasLeft && py < maxY - 2)) {
        fill = colors.rim;
      } else if (!hasBelow1 || (!hasBelow2 && py >= maxY - 2)) {
        fill = colors.shade;
      }

      if (fill === runColor) {
        runLen += 1;
      } else {
        flush();
        runColor = fill;
        runStart = px;
        runLen = 1;
      }
    }
    flush();
  }

  return `<g>${rects.join("")}</g>`;
}

/**
 * 在 320×180 像素网格上绘制像素新月（含柔和阶梯光晕与立体亮暗面）。
 * @param cx 圆心 X
 * @param cy 圆心 Y
 * @param r 半径（整数像素）
 * @param palette 新月色板
 * @returns SVG <g> 片段
 */
function renderPixelCrescentMoon(
  cx: number,
  cy: number,
  r: number,
  palette: { haloOuter: string; haloInner: string; body: string; highlight: string; shadow: string },
): string {
  const rects: string[] = [];
  const cutCx = cx + Math.round(r * 0.44);
  const cutCy = cy - Math.round(r * 0.24);
  const cutR = r * 0.85;

  // 先收集新月本体的受光像素，再只围绕受光月牙轮廓向外柔光散射，避免空心侧出现“日食圆环”
  const litPixels: Array<[number, number]> = [];
  const litSet = new Set<string>();
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const dMain = Math.hypot(dx, dy);
      if (dMain > r + 0.15) continue;
      const dCut = Math.hypot(cx + dx - cutCx, cy + dy - cutCy);
      if (dCut < cutR) continue;
      litPixels.push([dx, dy]);
      litSet.add(`${dx},${dy}`);
    }
  }

  for (let dy = -(r + 3); dy <= r + 3; dy++) {
    for (let dx = -(r + 3); dx <= r + 3; dx++) {
      if (litSet.has(`${dx},${dy}`)) continue;
      let minD = Infinity;
      for (const [lx, ly] of litPixels) {
        const d = Math.hypot(dx - lx, dy - ly);
        if (d < minD) minD = d;
      }
      if (minD <= 1.5) {
        rects.push(
          `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${palette.haloInner}" fill-opacity="0.34"/>`,
        );
      } else if (minD <= 3.1 && ((dx + dy) & 1) === 0) {
        rects.push(
          `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${palette.haloOuter}" fill-opacity="0.22"/>`,
        );
      }
    }
  }

  for (const [dx, dy] of litPixels) {
    const dCut = Math.hypot(cx + dx - cutCx, cy + dy - cutCy);
    let fill = palette.body;
    if (dx < -r * 0.4 && dy < r * 0.35) {
      fill = palette.highlight;
    } else if (dCut < cutR + 1.4 || dy > r * 0.52) {
      fill = palette.shadow;
    }
    rects.push(`<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${fill}"/>`);
  }
  return `<g>${rects.join("")}</g>`;
}

/**
 * 在 320×180 像素网格上绘制像素土星环小行星（前环遮挡球体、后环被球体遮挡，标准 16-bit 立体感）。
 * @param cx 星球中心 X
 * @param cy 星球中心 Y
 * @param r 球体半径（整数像素）
 * @param palette 星球色板
 * @returns SVG <g> 片段
 */
function renderPixelRingedPlanet(
  cx: number,
  cy: number,
  r: number,
  palette: {
    light: string;
    mid: string;
    dark: string;
    ringLight: string;
    ringDark: string;
    halo: string;
  },
): string {
  const backRing: string[] = [];
  const sphere: string[] = [];
  const frontRing: string[] = [];

  const rx = Math.round(r * 2.2);
  const ry = Math.max(2, Math.round(r * 0.52));
  for (let dx = -rx; dx <= rx; dx++) {
    for (let dy = -ry - 4; dy <= ry + 4; dy++) {
      const ux = dx;
      const uy = dy + dx * 0.32;
      const norm = (ux * ux) / (rx * rx) + (uy * uy) / (ry * ry);
      if (norm >= 0.68 && norm <= 1.08) {
        const isFront = uy >= 0;
        const fill = norm > 0.88 ? palette.ringLight : palette.ringDark;
        const rect = `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${fill}"/>`;
        if (isFront) frontRing.push(rect);
        else backRing.push(rect);
      }
    }
  }

  for (let dy = -(r + 2); dy <= r + 2; dy++) {
    for (let dx = -(r + 2); dx <= r + 2; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.15 && dist <= r + 2 && ((dx + dy) & 1) === 0) {
        backRing.push(
          `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${palette.halo}" fill-opacity="0.34"/>`,
        );
        continue;
      }
      if (dist > r + 0.15) continue;
      let fill = palette.mid;
      if (dx + dy < -r * 0.35) fill = palette.light;
      else if (dx + dy > r * 0.45) fill = palette.dark;
      sphere.push(`<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${fill}"/>`);
    }
  }

  return `<g>${backRing.join("")}${sphere.join("")}${frontRing.join("")}</g>`;
}

/**
 * 在 320×180 像素网格上绘制 3×3 或 5×5 精致钻石像素星芒。
 * @param cx 中心 X
 * @param cy 中心 Y
 * @param size 尺寸（3 或 5）
 * @param coreColor 星核高亮色
 * @param tipColor 星尖过渡色
 * @param cls 动画类名
 * @returns SVG <g> 片段
 */
function renderPixelSparkle(
  cx: number,
  cy: number,
  size: 3 | 5,
  coreColor: string,
  tipColor: string,
  cls: string,
): string {
  if (size === 3) {
    return [
      `<g class="${cls}">`,
      `<rect x="${cx}" y="${cy}" width="1" height="1" fill="${coreColor}"/>`,
      `<rect x="${cx - 1}" y="${cy}" width="1" height="1" fill="${tipColor}"/>`,
      `<rect x="${cx + 1}" y="${cy}" width="1" height="1" fill="${tipColor}"/>`,
      `<rect x="${cx}" y="${cy - 1}" width="1" height="1" fill="${tipColor}"/>`,
      `<rect x="${cx}" y="${cy + 1}" width="1" height="1" fill="${tipColor}"/>`,
      `</g>`,
    ].join("");
  }
  return [
    `<g class="${cls}">`,
    `<rect x="${cx}" y="${cy - 1}" width="1" height="3" fill="${coreColor}"/>`,
    `<rect x="${cx - 1}" y="${cy}" width="3" height="1" fill="${coreColor}"/>`,
    `<rect x="${cx}" y="${cy - 2}" width="1" height="1" fill="${tipColor}"/>`,
    `<rect x="${cx}" y="${cy + 2}" width="1" height="1" fill="${tipColor}"/>`,
    `<rect x="${cx - 2}" y="${cy}" width="1" height="1" fill="${tipColor}"/>`,
    `<rect x="${cx + 2}" y="${cy}" width="1" height="1" fill="${tipColor}"/>`,
    `</g>`,
  ].join("");
}

/**
 * 在 320×180 像素网格上绘制 16-bit 晴空暖阳（立体金白太阳 + 柔和抖动光晕 + 8 向像素光芒）。
 * @param cx 圆心 X
 * @param cy 圆心 Y
 * @param r 太阳半径（整数像素）
 * @returns SVG <g> 片段
 */
function renderPixelSun(cx: number, cy: number, r: number): string {
  const haloRects: string[] = [];
  const coreRects: string[] = [];

  // 两圈暖白/淡金像素光晕
  for (let dy = -(r + 4); dy <= r + 4; dy++) {
    for (let dx = -(r + 4); dx <= r + 4; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.2 && dist <= r + 1.8) {
        haloRects.push(
          `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="#fef3c7" fill-opacity="0.58"/>`,
        );
      } else if (dist > r + 1.8 && dist <= r + 3.8 && ((dx + dy) & 1) === 0) {
        haloRects.push(
          `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="#ffffff" fill-opacity="0.45"/>`,
        );
      }
    }
  }

  // 8 向短像素光芒（正交 4 像素 + 斜向 3 像素，带复古呼吸闪烁）
  const rayOffsets: Array<[number, number, string]> = [
    // 正上 / 正下 / 正左 / 正右
    [0, -(r + 4), "#fde047"],
    [0, -(r + 5), "#fef08a"],
    [0, -(r + 6), "#ffffff"],
    [0, r + 4, "#fde047"],
    [0, r + 5, "#fef08a"],
    [0, r + 6, "#ffffff"],
    [-(r + 4), 0, "#fde047"],
    [-(r + 5), 0, "#fef08a"],
    [-(r + 6), 0, "#ffffff"],
    [r + 4, 0, "#fde047"],
    [r + 5, 0, "#fef08a"],
    [r + 6, 0, "#ffffff"],
    // 45° 斜向短芒
    [-(r + 2), -(r + 2), "#fde047"],
    [-(r + 3), -(r + 3), "#fef08a"],
    [r + 2, -(r + 2), "#fde047"],
    [r + 3, -(r + 3), "#fef08a"],
    [-(r + 2), r + 2, "#fde047"],
    [-(r + 3), r + 3, "#fef08a"],
    [r + 2, r + 2, "#fde047"],
    [r + 3, r + 3, "#fef08a"],
  ];
  const rayRects = rayOffsets.map(
    ([dx, dy, c]) => `<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${c}"/>`,
  );

  // 太阳本体（中心奶油白 -> 金黄 -> 边缘暖杏金）
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.15) continue;
      let fill = "#fde047";
      if (Math.hypot(dx + 2.2, dy + 2.2) <= 2.7) {
        fill = "#ffffff";
      } else if (dist <= r * 0.72) {
        fill = "#fef08a";
      } else if (dx + dy > r * 0.55) {
        fill = "#fbbf24";
      }
      coreRects.push(`<rect x="${cx + dx}" y="${cy + dy}" width="1" height="1" fill="${fill}"/>`);
    }
  }

  return `<g><g class="tw-a">${haloRects.join("")}${rayRects.join("")}</g>${coreRects.join("")}</g>`;
}

/**
 * 在 320×180 像素网格上绘制迷你 16-bit 飞鸟（展翅剪影，点缀晴空层次）。
 * @param x 中心 X
 * @param y 中心 Y
 * @param size 鸟尺寸（small=5×2 / wide=7×3）
 * @param color 剪影颜色
 * @returns SVG <g> 片段
 */
function renderPixelBird(x: number, y: number, size: "small" | "wide", color: string): string {
  if (size === "small") {
    return [
      `<g fill="${color}">`,
      `<rect x="${x - 2}" y="${y}" width="1" height="1"/>`,
      `<rect x="${x - 1}" y="${y - 1}" width="1" height="1"/>`,
      `<rect x="${x}" y="${y}" width="1" height="1"/>`,
      `<rect x="${x + 1}" y="${y - 1}" width="1" height="1"/>`,
      `<rect x="${x + 2}" y="${y}" width="1" height="1"/>`,
      `</g>`,
    ].join("");
  }
  return [
    `<g fill="${color}">`,
    `<rect x="${x - 3}" y="${y + 1}" width="1" height="1"/>`,
    `<rect x="${x - 2}" y="${y}" width="1" height="1"/>`,
    `<rect x="${x - 1}" y="${y}" width="1" height="1"/>`,
    `<rect x="${x}" y="${y + 1}" width="1" height="1"/>`,
    `<rect x="${x + 1}" y="${y}" width="1" height="1"/>`,
    `<rect x="${x + 2}" y="${y}" width="1" height="1"/>`,
    `<rect x="${x + 3}" y="${y + 1}" width="1" height="1"/>`,
    `</g>`,
  ].join("");
}

/**
 * 在 320×180 像素网格上绘制可爱的 16-bit 主题色迷你热气球（与右侧晴空呼应）。
 * @param cx 球体中心 X
 * @param cy 球体中心 Y
 * @param palette 热气球色板
 * @returns SVG <g> 片段
 */
function renderPixelBalloon(
  cx: number,
  cy: number,
  palette: { light: string; mid: string; stripe: string; dark: string; basket: string },
): string {
  const rects: string[] = [];
  // 球囊（宽 11px × 高 11px 像素水滴轮廓）
  const rows: Array<[number, number]> = [
    [-2, 2],
    [-4, 4],
    [-5, 5],
    [-5, 5],
    [-5, 5],
    [-4, 4],
    [-4, 4],
    [-3, 3],
    [-2, 2],
    [-1, 1],
  ];
  for (let i = 0; i < rows.length; i++) {
    const [s, e] = rows[i];
    for (let dx = s; dx <= e; dx++) {
      let fill = palette.mid;
      if (Math.abs(dx) <= 1 && i >= 1 && i <= 8) {
        fill = palette.stripe;
      } else if (dx <= -3 && i <= 5) {
        fill = palette.light;
      } else if (dx >= 3 || i >= 8) {
        fill = palette.dark;
      }
      rects.push(`<rect x="${cx + dx}" y="${cy - 5 + i}" width="1" height="1" fill="${fill}"/>`);
    }
  }
  // 细绳与藤篮
  rects.push(
    `<rect x="${cx - 1}" y="${cy + 5}" width="1" height="2" fill="${palette.basket}" fill-opacity="0.7"/>`,
    `<rect x="${cx + 1}" y="${cy + 5}" width="1" height="2" fill="${palette.basket}" fill-opacity="0.7"/>`,
    `<rect x="${cx - 1}" y="${cy + 7}" width="3" height="2" fill="${palette.basket}"/>`,
  );
  return `<g>${rects.join("")}</g>`;
}

/**
 * 生成 Antigravity Pet 联名 16-bit 像素星轨微动态 SVG 壁纸：
 * - 浅色模式：晴空暖阳像素天际（320×180 整数像素网格 + 暖阳像素光芒 + 飞鸟与主题色热气球 + 蓬松白云海）
 * - 深色模式：深夜星河像素天际（320×180 整数像素网格 + 像素新月与土星环 + 银河星尘与阶梯流星 + 夜色积云海）
 * 视觉焦点集中在画布上半部（0% ~ 62%）且核心天体落在横向安全区（x=76..244），宽屏与窄分屏下都能完整展示。
 * @param mode 深浅模式
 * @param accentHex 校正后的主题强调色
 * @returns 合法 UTF-8 XML 格式的 SVG 字符串（无 DTD、支持 prefers-reduced-motion）
 */
export function buildStarlightSvg(mode: HostThemeMode, accentHex: string): string {
  const accent = normalizeHex(accentHex, "#5b7cfa");
  const { h } = hexToHsl(accent);
  const compHue = (h + 28) % 360;
  const isDark = mode === "dark";

  // 1. 7 阶丝滑 16-bit 天空色带（浅色=清澈晴空蓝晨曦，深色=纯正靛蓝星夜）
  const accentSkyDark = hslToHex(h, 0.45, 0.22);
  const accentSkyLight = hslToHex(h, 0.58, 0.74);
  const compSkyLight = hslToHex(compHue, 0.48, 0.84);

  const skyBands = isDark
    ? [
        mixHex("#090e21", accentSkyDark, 0.14),
        mixHex("#0e1530", accentSkyDark, 0.18),
        mixHex("#151e42", accentSkyDark, 0.22),
        mixHex("#1c2652", hslToHex(compHue, 0.44, 0.26), 0.2),
        mixHex("#192142", "#111625", 0.35),
        mixHex("#141a30", "#111625", 0.55),
        "#111625",
      ]
    : [
        mixHex("#8ec5fc", accentSkyLight, 0.22),
        mixHex("#a9d4fd", accentSkyLight, 0.18),
        mixHex("#c4e1fe", compSkyLight, 0.14),
        "#daebfe",
        "#ebf3fe",
        "#f2f6fe",
        "#f6f8fd",
      ];

  const bandHeights = [18, 18, 18, 18, 18, 18, 72]; // 总高 180px
  const ditherDefs: string[] = [];
  const skyLayer: string[] = [];
  let curY = 0;
  for (let i = 0; i < skyBands.length; i++) {
    const bh = bandHeights[i];
    skyLayer.push(`<rect x="0" y="${curY}" width="320" height="${bh}" fill="${skyBands[i]}"/>`);
    if (i < skyBands.length - 1) {
      const nextColor = skyBands[i + 1];
      const pid25 = `dt${i}a`;
      const pid50 = `dt${i}b`;
      const pid75 = `dt${i}c`;
      // 3 阶标准 2×2 Bayer 抖动（25% -> 50% -> 75%），像素渐变丝滑自然
      ditherDefs.push(
        `<pattern id="${pid25}" width="4" height="2" patternUnits="userSpaceOnUse"><rect x="0" y="0" width="1" height="1" fill="${nextColor}"/><rect x="2" y="1" width="1" height="1" fill="${nextColor}"/></pattern>`,
        `<pattern id="${pid50}" width="2" height="2" patternUnits="userSpaceOnUse"><rect x="0" y="0" width="1" height="1" fill="${nextColor}"/><rect x="1" y="1" width="1" height="1" fill="${nextColor}"/></pattern>`,
        `<pattern id="${pid75}" width="4" height="2" patternUnits="userSpaceOnUse"><rect x="0" y="0" width="4" height="2" fill="${nextColor}"/><rect x="1" y="0" width="1" height="1" fill="${skyBands[i]}"/><rect x="3" y="1" width="1" height="1" fill="${skyBands[i]}"/></pattern>`,
      );
      const borderY = curY + bh;
      skyLayer.push(
        `<rect x="0" y="${borderY - 6}" width="320" height="2" fill="url(#${pid25})"/>`,
        `<rect x="0" y="${borderY - 4}" width="320" height="2" fill="url(#${pid50})"/>`,
        `<rect x="0" y="${borderY - 2}" width="320" height="2" fill="url(#${pid75})"/>`,
      );
    }
    curY += bh;
  }

  // 通用多瓣蓬松 16-bit 积云轮廓定义
  const grandCloudPuffs: Array<[number, number, number]> = [
    [10, 12, 7],
    [20, 8, 9],
    [32, 6, 10],
    [44, 10, 8],
    [54, 13, 6],
  ];
  const medCloudPuffs: Array<[number, number, number]> = [
    [8, 9, 6],
    [17, 6, 8],
    [27, 8, 7],
    [35, 11, 5],
  ];
  const smallCloudPuffs: Array<[number, number, number]> = [
    [6, 6, 4],
    [13, 4, 5],
    [20, 6, 4],
  ];

  // ── 浅色模式：晴空暖阳像素系列 ───────────────────────────────
  if (!isDark) {
    const sun = renderPixelSun(96, 26, 9);
    const balloon = renderPixelBalloon(224, 30, {
      light: hslToHex(h, 0.72, 0.78),
      mid: hslToHex(h, 0.68, 0.62),
      stripe: "#fffbeb",
      dark: hslToHex(h, 0.6, 0.46),
      basket: "#b47b49",
    });
    const birdColor = "#5c82bf";
    const birdSoft = "#84a5d9";
    const birds = [
      renderPixelBird(154, 24, "wide", birdColor),
      renderPixelBird(168, 18, "small", birdColor),
      renderPixelBird(181, 27, "small", birdSoft),
      renderPixelBird(264, 22, "small", birdSoft),
      renderPixelBird(42, 30, "small", birdSoft),
    ].join("");

    // 少量日光微闪光斑（暖白 + 淡金，衬托晴空通透感）
    const sunMotes = [
      renderPixelSparkle(64, 17, 3, "#ffffff", "#fef08a", "tw-b"),
      renderPixelSparkle(128, 36, 3, "#ffffff", "#fef3c7", "tw-c"),
      renderPixelSparkle(196, 40, 3, "#ffffff", "#dbeafe", "tw-a"),
      renderPixelSparkle(282, 16, 3, "#ffffff", "#fef3c7", "tw-b"),
    ].join("");

    // 阳光照耀的洁白云海（顶光暖奶油白 + 主体纯白 + 底部浅天蓝阴影）
    const dayCloudBack = {
      top: "#fffef5",
      rim: "#f5f9ff",
      mid: "#e5effd",
      shade: "#c9dcf8",
    };
    const dayCloudFront = {
      top: "#ffffff",
      rim: "#fffef8",
      mid: "#f4f8ff",
      shade: "#d5e4fb",
    };
    const dayClouds = [
      renderFluffyPixelCloud(18, 48, medCloudPuffs, 13, dayCloudBack),
      renderFluffyPixelCloud(102, 58, smallCloudPuffs, 9, dayCloudBack),
      renderFluffyPixelCloud(196, 52, medCloudPuffs, 13, dayCloudBack),
      renderFluffyPixelCloud(272, 46, smallCloudPuffs, 9, dayCloudBack),
      renderFluffyPixelCloud(-8, 66, grandCloudPuffs, 16, dayCloudFront),
      renderFluffyPixelCloud(54, 72, medCloudPuffs, 13, dayCloudFront),
      renderFluffyPixelCloud(142, 78, medCloudPuffs, 13, dayCloudBack),
      renderFluffyPixelCloud(222, 70, medCloudPuffs, 13, dayCloudFront),
      renderFluffyPixelCloud(262, 64, grandCloudPuffs, 16, dayCloudFront),
      renderFluffyPixelCloud(86, 84, smallCloudPuffs, 9, dayCloudBack),
      renderFluffyPixelCloud(194, 83, smallCloudPuffs, 9, dayCloudBack),
    ].join("");

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges">`,
      `  <defs>${ditherDefs.join("")}</defs>`,
      `  <style>`,
      `    @keyframes twA { 0%, 100% { opacity: 1; } 50% { opacity: 0.65; } }`,
      `    @keyframes twB { 0%, 100% { opacity: 0.42; } 50% { opacity: 1; } }`,
      `    @keyframes twC { 0%, 100% { opacity: 0.88; } 50% { opacity: 0.35; } }`,
      `    .tw-a { animation: twA 4.2s steps(3, end) infinite; }`,
      `    .tw-b { animation: twB 4.9s steps(3, end) infinite; }`,
      `    .tw-c { animation: twC 5.6s steps(3, end) infinite; }`,
      `    @media (prefers-reduced-motion: reduce) { .tw-a, .tw-b, .tw-c { animation: none; } }`,
      `  </style>`,
      `  <g>${skyLayer.join("")}</g>`,
      `  ${sun}`,
      `  ${balloon}`,
      `  ${birds}`,
      `  ${sunMotes}`,
      `  ${dayClouds}`,
      `</svg>`,
    ].join("\n");
  }

  // ── 深色模式：深夜新月星河像素系列（保持当前深色月亮构图） ─────
  const rng = createSeededRng(20261223);
  const milkyWayDots: string[] = [];
  const dustColors = [
    "#e0f2fe",
    "#e0e7ff",
    "#fef3c7",
    hslToHex(h, 0.78, 0.78),
    hslToHex(compHue, 0.72, 0.76),
  ];

  for (let i = 0; i < 110; i++) {
    const t = rng();
    const x = Math.floor(8 + t * 304);
    const centerLine = 70 - t * 50 + Math.sin(t * Math.PI * 2) * 5;
    const spread = (rng() - 0.5) * 28 + (rng() - 0.5) * 14;
    const y = Math.floor(centerLine + spread);
    if (y < 3 || y > 92) continue;
    const c = dustColors[Math.floor(rng() * dustColors.length)];
    const op = (0.38 + rng() * 0.55).toFixed(2);
    milkyWayDots.push(
      `<rect x="${x}" y="${y}" width="1" height="1" fill="${c}" fill-opacity="${op}"/>`,
    );
  }
  for (let i = 0; i < 48; i++) {
    const x = Math.floor(4 + rng() * 312);
    const y = Math.floor(3 + rng() * 68);
    const c = dustColors[Math.floor(rng() * 3)];
    const op = (0.3 + rng() * 0.52).toFixed(2);
    milkyWayDots.push(
      `<rect x="${x}" y="${y}" width="1" height="1" fill="${c}" fill-opacity="${op}"/>`,
    );
  }

  const starCore = "#ffffff";
  const starTipA = "#fde68a";
  const starTipB = hslToHex(h, 0.82, 0.76);
  const sparkles = [
    renderPixelSparkle(36, 18, 5, starCore, starTipA, "tw-a"),
    renderPixelSparkle(128, 12, 3, starCore, starTipB, "tw-b"),
    renderPixelSparkle(178, 20, 5, starCore, starTipB, "tw-c"),
    renderPixelSparkle(204, 42, 3, starCore, starTipA, "tw-a"),
    renderPixelSparkle(284, 18, 5, starCore, starTipA, "tw-b"),
    renderPixelSparkle(74, 44, 3, starCore, starTipB, "tw-c"),
    renderPixelSparkle(150, 44, 3, starCore, starTipA, "tw-a"),
    renderPixelSparkle(248, 46, 3, starCore, starTipB, "tw-b"),
  ].join("");

  const cometHead = "#fffbeb";
  const cometTail1 = "#fde68a";
  const cometTail2 = hslToHex(h, 0.82, 0.74);
  const comet = [
    `<g class="tw-a">`,
    `<rect x="138" y="25" width="2" height="2" fill="${cometHead}"/>`,
    `<rect x="140" y="24" width="2" height="1" fill="${cometTail1}"/>`,
    `<rect x="141" y="25" width="2" height="1" fill="${cometTail1}" fill-opacity="0.86"/>`,
    `<rect x="143" y="23" width="3" height="1" fill="${cometTail1}" fill-opacity="0.72"/>`,
    `<rect x="146" y="22" width="3" height="1" fill="${cometTail2}" fill-opacity="0.56"/>`,
    `<rect x="150" y="21" width="3" height="1" fill="${cometTail2}" fill-opacity="0.4"/>`,
    `<rect x="154" y="20" width="2" height="1" fill="${cometTail2}" fill-opacity="0.26"/>`,
    `<rect x="158" y="19" width="2" height="1" fill="${cometTail2}" fill-opacity="0.14"/>`,
    `</g>`,
  ].join("");

  const moon = renderPixelCrescentMoon(96, 27, 10, {
    haloOuter: "#93c5fd",
    haloInner: "#fde68a",
    body: "#fef3c7",
    highlight: "#ffffff",
    shadow: "#d8b36a",
  });

  const planet = renderPixelRingedPlanet(224, 28, 7, {
    light: hslToHex(h, 0.84, 0.8),
    mid: hslToHex(h, 0.7, 0.58),
    dark: hslToHex((h + 22) % 360, 0.58, 0.36),
    ringLight: "#fde68a",
    ringDark: hslToHex(compHue, 0.65, 0.66),
    halo: hslToHex(h, 0.76, 0.72),
  });

  const cloudBack = {
    top: mixHex("#445791", hslToHex(h, 0.52, 0.56), 0.25),
    rim: "#303f70",
    mid: "#222d52",
    shade: "#171f3b",
  };
  const cloudFront = {
    top: mixHex("#6e84c4", hslToHex(h, 0.64, 0.68), 0.32),
    rim: "#43558c",
    mid: "#2b3966",
    shade: "#1b2445",
  };

  const clouds = [
    renderFluffyPixelCloud(18, 48, medCloudPuffs, 13, cloudBack),
    renderFluffyPixelCloud(102, 58, smallCloudPuffs, 9, cloudBack),
    renderFluffyPixelCloud(196, 52, medCloudPuffs, 13, cloudBack),
    renderFluffyPixelCloud(272, 46, smallCloudPuffs, 9, cloudBack),
    renderFluffyPixelCloud(-8, 66, grandCloudPuffs, 16, cloudFront),
    renderFluffyPixelCloud(54, 72, medCloudPuffs, 13, cloudFront),
    renderFluffyPixelCloud(142, 78, medCloudPuffs, 13, cloudBack),
    renderFluffyPixelCloud(222, 70, medCloudPuffs, 13, cloudFront),
    renderFluffyPixelCloud(262, 64, grandCloudPuffs, 16, cloudFront),
    renderFluffyPixelCloud(86, 84, smallCloudPuffs, 9, cloudBack),
    renderFluffyPixelCloud(194, 83, smallCloudPuffs, 9, cloudBack),
  ].join("");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges">`,
    `  <defs>${ditherDefs.join("")}</defs>`,
    `  <style>`,
    `    @keyframes twA { 0%, 100% { opacity: 1; } 50% { opacity: 0.32; } }`,
    `    @keyframes twB { 0%, 100% { opacity: 0.38; } 50% { opacity: 1; } }`,
    `    @keyframes twC { 0%, 100% { opacity: 0.86; } 50% { opacity: 0.25; } }`,
    `    .tw-a { animation: twA 3.8s steps(3, end) infinite; }`,
    `    .tw-b { animation: twB 4.9s steps(3, end) infinite; }`,
    `    .tw-c { animation: twC 5.6s steps(3, end) infinite; }`,
    `    @media (prefers-reduced-motion: reduce) { .tw-a, .tw-b, .tw-c { animation: none; } }`,
    `  </style>`,
    `  <g>${skyLayer.join("")}</g>`,
    `  <g>${milkyWayDots.join("")}</g>`,
    `  ${moon}`,
    `  ${planet}`,
    `  ${comet}`,
    `  ${sparkles}`,
    `  ${clouds}`,
    `</svg>`,
  ].join("\n");
}

/**
 * 生成默认液态玻璃风格的极简柔和光晕 SVG 壁纸（无像素星点与轨道线，与联名像素星轨形成清晰视觉区分）。
 * @param mode 深浅模式
 * @param accentHex 校正后的主题强调色
 * @returns 合法 UTF-8 XML 格式的 SVG 字符串
 */
export function buildLiquidGlassSvg(mode: HostThemeMode, accentHex: string): string {
  const accent = normalizeHex(accentHex, "#5b7cfa");
  const { h } = hexToHsl(accent);
  const softHueA = (h + 24) % 360;
  const softHueB = (h + 334) % 360;
  const isDark = mode === "dark";

  const baseTop = isDark ? "#0e1424" : "#edf2fd";
  const baseMid = isDark ? "#12182a" : "#f3f6fe";
  const baseBot = isDark ? "#111625" : "#f6f8fd";
  const auraA = isDark ? hslToHex(h, 0.72, 0.54) : hslToHex(h, 0.78, 0.72);
  const auraB = isDark ? hslToHex(softHueA, 0.64, 0.5) : hslToHex(softHueA, 0.72, 0.76);
  const auraC = isDark ? hslToHex(softHueB, 0.58, 0.52) : hslToHex(softHueB, 0.66, 0.78);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice">`,
    `  <defs>`,
    `    <linearGradient id="lg-bg" x1="0" y1="0" x2="0" y2="1">`,
    `      <stop offset="0%" stop-color="${baseTop}"/>`,
    `      <stop offset="56%" stop-color="${baseMid}"/>`,
    `      <stop offset="100%" stop-color="${baseBot}"/>`,
    `    </linearGradient>`,
    `    <radialGradient id="lg-a" cx="20%" cy="12%" r="52%">`,
    `      <stop offset="0%" stop-color="${auraA}" stop-opacity="${isDark ? "0.28" : "0.26"}"/>`,
    `      <stop offset="60%" stop-color="${auraA}" stop-opacity="${isDark ? "0.08" : "0.08"}"/>`,
    `      <stop offset="100%" stop-color="${auraA}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `    <radialGradient id="lg-b" cx="82%" cy="16%" r="50%">`,
    `      <stop offset="0%" stop-color="${auraB}" stop-opacity="${isDark ? "0.24" : "0.22"}"/>`,
    `      <stop offset="60%" stop-color="${auraB}" stop-opacity="${isDark ? "0.07" : "0.07"}"/>`,
    `      <stop offset="100%" stop-color="${auraB}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `    <radialGradient id="lg-c" cx="50%" cy="4%" r="44%">`,
    `      <stop offset="0%" stop-color="${auraC}" stop-opacity="${isDark ? "0.18" : "0.16"}"/>`,
    `      <stop offset="100%" stop-color="${auraC}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `  </defs>`,
    `  <rect width="1280" height="720" fill="url(#lg-bg)"/>`,
    `  <rect width="1280" height="580" fill="url(#lg-a)"/>`,
    `  <rect width="1280" height="580" fill="url(#lg-b)"/>`,
    `  <rect width="1280" height="480" fill="url(#lg-c)"/>`,
    `</svg>`,
  ].join("\n");
}

/**
 * 按桌宠内置意境皮肤（默认液态玻璃/青瓷/落日/极光/樱雾）生成对应的意境 SVG 壁纸。
 * @param preset 桌宠背景皮肤 ID
 * @param mode 深浅模式
 * @param accentHex 校正后的主题强调色
 * @returns 合法 UTF-8 XML 格式的 SVG 字符串
 */
export function buildPresetSvg(
  preset: BackgroundPresetId,
  mode: HostThemeMode,
  accentHex: string,
): string {
  if (preset === "default" || preset === "custom") {
    return buildLiquidGlassSvg(mode, accentHex);
  }

  const isDark = mode === "dark";
  const presets: Record<
    Exclude<BackgroundPresetId, "default" | "custom">,
    {
      sky: [string, string, string];
      glowA: string;
      glowB: string;
      band: string;
      star: string;
      accent: string;
    }
  > = {
    celadon: isDark
      ? {
          sky: ["#0b1718", "#102325", "#0f1a1b"],
          glowA: "#2eb89b",
          glowB: "#5ec8d8",
          band: "#1c3c3e",
          star: "#c9f7eb",
          accent: "#66e2c2",
        }
      : {
          sky: ["#dceee9", "#eaf5f1", "#f3f8f6"],
          glowA: "#46b89c",
          glowB: "#76c5d4",
          band: "#a6d6c9",
          star: "#227a66",
          accent: "#2d927b",
        },
    sunset: isDark
      ? {
          sky: ["#23131b", "#2c1820", "#1b1418"],
          glowA: "#f59e56",
          glowB: "#e66783",
          band: "#472530",
          star: "#ffe4c7",
          accent: "#ffb26b",
        }
      : {
          sky: ["#fce5d4", "#fdf0e6", "#fdf7f2"],
          glowA: "#f39252",
          glowB: "#ea758c",
          band: "#f5bfa2",
          star: "#b55320",
          accent: "#cf6832",
        },
    aurora: isDark
      ? {
          sky: ["#0a1126", "#111b3b", "#0f1526"],
          glowA: "#2ee6c5",
          glowB: "#8b6bff",
          band: "#1f3263",
          star: "#dcf6ff",
          accent: "#67f0d7",
        }
      : {
          sky: ["#e1ecfc", "#ecf1fd", "#f4f6fd"],
          glowA: "#2cc6b3",
          glowB: "#7d68ee",
          band: "#c2d4fa",
          star: "#2f57b8",
          accent: "#4a6be6",
        },
    sakura: isDark
      ? {
          sky: ["#211322", "#28172b", "#1a141d"],
          glowA: "#f48fb8",
          glowB: "#b589f5",
          band: "#3f2445",
          star: "#ffe2f0",
          accent: "#ff9fc6",
        }
      : {
          sky: ["#fbe4ee", "#fceef4", "#fdf5f8"],
          glowA: "#ee88b2",
          glowB: "#b78cf2",
          band: "#f3c7da",
          star: "#b24276",
          accent: "#cc568b",
        },
  };

  const p = presets[preset];
  const waveOpacity = isDark ? "0.42" : "0.35";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice">`,
    `  <defs>`,
    `    <linearGradient id="p-sky" x1="0" y1="0" x2="0" y2="1">`,
    `      <stop offset="0%" stop-color="${p.sky[0]}"/>`,
    `      <stop offset="52%" stop-color="${p.sky[1]}"/>`,
    `      <stop offset="100%" stop-color="${p.sky[2]}"/>`,
    `    </linearGradient>`,
    `    <radialGradient id="p-ga" cx="26%" cy="18%" r="48%">`,
    `      <stop offset="0%" stop-color="${p.glowA}" stop-opacity="${isDark ? "0.38" : "0.3"}"/>`,
    `      <stop offset="100%" stop-color="${p.glowA}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `    <radialGradient id="p-gb" cx="76%" cy="20%" r="44%">`,
    `      <stop offset="0%" stop-color="${p.glowB}" stop-opacity="${isDark ? "0.32" : "0.26"}"/>`,
    `      <stop offset="100%" stop-color="${p.glowB}" stop-opacity="0"/>`,
    `    </radialGradient>`,
    `    <linearGradient id="p-ribbon" x1="0" y1="0" x2="1" y2="0">`,
    `      <stop offset="0%" stop-color="${p.glowA}" stop-opacity="0"/>`,
    `      <stop offset="35%" stop-color="${p.glowA}" stop-opacity="${waveOpacity}"/>`,
    `      <stop offset="68%" stop-color="${p.glowB}" stop-opacity="${waveOpacity}"/>`,
    `      <stop offset="100%" stop-color="${p.glowB}" stop-opacity="0"/>`,
    `    </linearGradient>`,
    `  </defs>`,
    `  <style>`,
    `    @keyframes pTw { 0%, 100% { opacity: 0.9; } 50% { opacity: 0.3; } }`,
    `    @keyframes pTw2 { 0%, 100% { opacity: 0.32; } 50% { opacity: 0.92; } }`,
    `    .pt1 { animation: pTw 4.8s ease-in-out infinite; }`,
    `    .pt2 { animation: pTw2 6.1s ease-in-out infinite; }`,
    `    @media (prefers-reduced-motion: reduce) { .pt1, .pt2 { animation: none; } }`,
    `  </style>`,
    `  <rect width="1280" height="720" fill="url(#p-sky)"/>`,
    `  <rect width="1280" height="520" fill="url(#p-ga)"/>`,
    `  <rect width="1280" height="520" fill="url(#p-gb)"/>`,
    `  <path d="M -60 220 C 260 120, 560 280, 920 155 C 1090 100, 1210 140, 1340 190 L 1340 310 C 1140 245, 920 235, 680 305 C 400 385, 160 275, -60 320 Z" fill="url(#p-ribbon)"/>`,
    `  <path d="M -40 330 Q 320 245 640 300 T 1320 275 L 1320 420 L -40 420 Z" fill="${p.band}" fill-opacity="${isDark ? "0.24" : "0.22"}"/>`,
    `  <g shape-rendering="crispEdges">`,
    `    <g class="pt1" fill="${p.star}">`,
    `      <rect x="172" y="76" width="4" height="18"/>`,
    `      <rect x="165" y="83" width="18" height="4"/>`,
    `      <rect x="346" y="138" width="4" height="4"/>`,
    `      <rect x="614" y="66" width="4" height="4"/>`,
    `      <rect x="892" y="122" width="4" height="4"/>`,
    `      <rect x="1126" y="86" width="4" height="4"/>`,
    `    </g>`,
    `    <g class="pt2" fill="${p.accent}">`,
    `      <rect x="1044" y="92" width="4" height="20"/>`,
    `      <rect x="1036" y="100" width="20" height="4"/>`,
    `      <rect x="248" y="182" width="4" height="4"/>`,
    `      <rect x="498" y="102" width="4" height="4"/>`,
    `      <rect x="762" y="88" width="4" height="4"/>`,
    `      <rect x="964" y="188" width="4" height="4"/>`,
    `      <rect x="1188" y="156" width="4" height="4"/>`,
    `    </g>`,
    `  </g>`,
    `</svg>`,
  ].join("\n");
}

/**
 * 原子写入文件（先写同目录临时文件再 rename，避免 Antigravity 热监听读到半截内容）。
 * @param filePath 目标绝对路径
 * @param content 文本或二进制缓冲
 * @returns 无返回值
 */
function writeFileAtomic(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

/**
 * 清理 assets/ 目录中不再使用的旧壁纸文件，防止反复换图导致目录膨胀。
 * @param assetsDir 插件 assets 目录
 * @param keepFiles 本次保留的文件名集合
 * @returns 无返回值
 */
function pruneUnusedAssets(assetsDir: string, keepFiles: Set<string>): void {
  if (!fs.existsSync(assetsDir)) return;
  for (const name of fs.readdirSync(assetsDir)) {
    if (keepFiles.has(name) || name.startsWith(".")) continue;
    const full = path.join(assetsDir, name);
    try {
      if (fs.statSync(full).isFile()) {
        fs.unlinkSync(full);
      }
    } catch {
      // 忽略清理异常
    }
  }
}

/**
 * 解析并准备本次同步所需的壁纸资产文件（写入 assets/ 并返回相对路径与渲染方式）。
 * @param assetsDir 插件 assets 目录
 * @param ui 桌宠外观配置
 * @param themeSync 联名同步配置
 * @param lightAccent 浅色校正强调色
 * @param darkAccent 深色校正强调色
 * @param compressImageToLimit 可选大图压缩回调
 * @returns 浅/深色壁纸相对路径、渲染方式、展示文案及需保留的文件名集合
 */
function prepareWallpaperAssets(
  assetsDir: string,
  ui: UiConfig,
  themeSync: HostThemeSyncConfig,
  lightAccent: string,
  darkAccent: string,
  compressImageToLimit?: CompressImageCallback,
): {
  lightSrc: string | null;
  darkSrc: string | null;
  rendering: "auto" | "pixelated";
  activeLabel: string;
  keepFiles: Set<string>;
} {
  const keepFiles = new Set<string>();
  const needsAnyWallpaper =
    themeSync.homeWallpaperMode !== "none" || themeSync.syncChatWallpaper;
  if (!needsAnyWallpaper) {
    return {
      lightSrc: null,
      darkSrc: null,
      rendering: "auto",
      activeLabel: "首页无壁纸（纯色主题）",
      keepFiles,
    };
  }

  // 当首页关闭壁纸但仅开启对话区微透底纹时，明确标注首页无壁纸
  const labelFor = (skinLabel: string): string =>
    themeSync.homeWallpaperMode === "none"
      ? `首页无壁纸（对话区：${skinLabel}）`
      : skinLabel;

  // 策略 1：固定使用联名像素星轨微动态 SVG
  if (themeSync.homeWallpaperMode === "starlight") {
    const lightName = "starlight-light.svg";
    const darkName = "starlight-dark.svg";
    writeFileAtomic(path.join(assetsDir, lightName), buildStarlightSvg("light", lightAccent));
    writeFileAtomic(path.join(assetsDir, darkName), buildStarlightSvg("dark", darkAccent));
    keepFiles.add(lightName);
    keepFiles.add(darkName);
    return {
      lightSrc: `assets/${lightName}`,
      darkSrc: `assets/${darkName}`,
      rendering: "pixelated",
      activeLabel: "联名像素天际（浅色暖阳 / 深色星月）",
      keepFiles,
    };
  }

  // 策略 2：跟随桌宠当前背景皮肤或自定义图片（当 homeWallpaperMode=none 但仅开了 chat 壁纸时也走此逻辑）
  if (ui.bgPreset === "custom" && ui.customBg?.filePath && fs.existsSync(ui.customBg.filePath)) {
    const srcPath = ui.customBg.filePath;
    const ext = path.extname(srcPath).toLowerCase();
    try {
      const stat = fs.statSync(srcPath);
      if (ext === ".svg" && stat.size <= MAX_SVG_BYTES) {
        const buf = fs.readFileSync(srcPath);
        const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 10);
        const fileName = `custom-${hash}.svg`;
        const dest = path.join(assetsDir, fileName);
        if (!fs.existsSync(dest)) writeFileAtomic(dest, buf);
        keepFiles.add(fileName);
        return {
          lightSrc: `assets/${fileName}`,
          darkSrc: `assets/${fileName}`,
          rendering: "auto",
          activeLabel: labelFor(`自定义壁纸（${ui.customBg.name || "SVG"}）`),
          keepFiles,
        };
      }

      if (SUPPORTED_RASTER_EXTS.has(ext)) {
        if (stat.size <= MAX_RASTER_BYTES) {
          const buf = fs.readFileSync(srcPath);
          const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 10);
          const fileName = `custom-${hash}${ext}`;
          const dest = path.join(assetsDir, fileName);
          if (!fs.existsSync(dest)) writeFileAtomic(dest, buf);
          keepFiles.add(fileName);
          return {
            lightSrc: `assets/${fileName}`,
            darkSrc: `assets/${fileName}`,
            rendering: "auto",
            activeLabel: labelFor(`自定义壁纸（${ui.customBg.name || "图片"}）`),
            keepFiles,
          };
        }

        if (compressImageToLimit) {
          const compressed = compressImageToLimit(srcPath, MAX_RASTER_BYTES);
          if (compressed && compressed.buffer.length <= MAX_RASTER_BYTES) {
            const safeExt = compressed.ext.startsWith(".") ? compressed.ext : `.${compressed.ext}`;
            const hash = crypto
              .createHash("sha1")
              .update(compressed.buffer)
              .digest("hex")
              .slice(0, 10);
            const fileName = `custom-${hash}${safeExt}`;
            const dest = path.join(assetsDir, fileName);
            if (!fs.existsSync(dest)) writeFileAtomic(dest, compressed.buffer);
            keepFiles.add(fileName);
            return {
              lightSrc: `assets/${fileName}`,
              darkSrc: `assets/${fileName}`,
              rendering: "auto",
              activeLabel: labelFor("自定义壁纸（已自动压缩适配 ≤ 4MB）"),
              keepFiles,
            };
          }
        }
      }
    } catch {
      // 读取自定义壁纸异常时回退为默认液态玻璃光晕
    }
  }

  // 预设皮肤或默认液态玻璃 -> 生成对应意境 SVG
  const preset = ui.bgPreset === "custom" ? "default" : ui.bgPreset;
  const presetNames: Record<Exclude<BackgroundPresetId, "custom">, string> = {
    default: "默认液态玻璃（柔和光晕 SVG）",
    celadon: "青瓷山水（联名意境 SVG）",
    sunset: "落日熔金（联名意境 SVG）",
    aurora: "星夜极光（联名意境 SVG）",
    sakura: "樱雾云霞（联名意境 SVG）",
  };
  const lightName = `preset-${preset}-light.svg`;
  const darkName = `preset-${preset}-dark.svg`;
  writeFileAtomic(path.join(assetsDir, lightName), buildPresetSvg(preset, "light", lightAccent));
  writeFileAtomic(path.join(assetsDir, darkName), buildPresetSvg(preset, "dark", darkAccent));
  keepFiles.add(lightName);
  keepFiles.add(darkName);
  return {
    lightSrc: `assets/${lightName}`,
    darkSrc: `assets/${darkName}`,
    rendering: "auto",
    activeLabel: labelFor(presetNames[preset]),
    keepFiles,
  };
}

/**
 * 按用户选择的「输入框与卡片质感」预设生成 card / cardBorder 令牌（保持 seeds.border 为干净中性淡线，不染色分割线）。
 * @param mode 深浅模式
 * @param surface 基础表面色板
 * @param accentPrimary 校正后的主强调色
 * @param composerStyle 输入框质感预设
 * @returns card / cardBorder / cardStrong / cardBorderStrong 颜色集合
 */
function resolveComposerTokens(
  mode: HostThemeMode,
  surface: SurfacePalette,
  accentPrimary: string,
  composerStyle: HostComposerStyle | undefined,
): {
  card: string;
  cardBorder: string;
  cardStrong: string;
  cardBorderStrong: string;
} {
  const style = composerStyle ?? "tinted";
  if (style === "frosted") {
    return mode === "light"
      ? {
          card: "#ffffffc4",
          cardBorder: `${accentPrimary}2b`,
          cardStrong: "#ffffffee",
          cardBorderStrong: `${accentPrimary}4d`,
        }
      : {
          card: "#182035b4",
          cardBorder: "#d8e4ff34",
          cardStrong: "#1c2640e8",
          cardBorderStrong: "#d8e4ff52",
        };
  }
  if (style === "tinted") {
    return mode === "light"
      ? {
          card: mixHex(surface.card, accentPrimary, 0.06),
          cardBorder: `${accentPrimary}48`,
          cardStrong: mixHex(surface.card, accentPrimary, 0.04),
          cardBorderStrong: `${accentPrimary}78`,
        }
      : {
          card: mixHex(surface.card, accentPrimary, 0.1),
          cardBorder: `${accentPrimary}58`,
          cardStrong: mixHex(surface.cardStrong, accentPrimary, 0.12),
          cardBorderStrong: `${accentPrimary}88`,
        };
  }
  return {
    card: surface.card,
    cardBorder: surface.cardBorder,
    cardStrong: surface.cardStrong,
    cardBorderStrong: surface.cardBorderStrong,
  };
}

/**
 * 构建单个深/浅模式的完整主题 JSON 对象。
 * @param mode 深浅模式
 * @param ui 桌宠外观配置
 * @param themeSync 联名同步配置
 * @param wallpaperSrc 壁纸相对路径（无则为 null）
 * @param rendering 壁纸渲染方式
 * @returns HostThemeJson 对象
 */
export function buildThemePayload(
  mode: HostThemeMode,
  ui: UiConfig,
  themeSync: HostThemeSyncConfig,
  wallpaperSrc: string | null,
  rendering: "auto" | "pixelated",
): HostThemeJson {
  const effectivePreset: BackgroundPresetId =
    themeSync.homeWallpaperMode === "follow" ? ui.bgPreset : "default";
  const surface = resolveSurfacePalette(mode, effectivePreset);
  const rawAccent = themeSync.syncAccent ? ui.accentColor : "#5b7cfa";
  const accent = calibrateAccentForMode(rawAccent, mode, surface.background, surface.card);
  // 默认/自定义皮肤时让左侧栏额外带一点柔和强调色呼吸感（保证文字高对比）
  const sidebarColor =
    themeSync.syncAccent && (effectivePreset === "default" || effectivePreset === "custom")
      ? mixHex(surface.sidebar, accent.primary, mode === "light" ? 0.06 : 0.08)
      : surface.sidebar;
  const sidebarStrongColor =
    themeSync.syncAccent && (effectivePreset === "default" || effectivePreset === "custom")
      ? mixHex(surface.sidebarStrong, accent.primary, mode === "light" ? 0.08 : 0.1)
      : surface.sidebarStrong;
  const composerTokens = resolveComposerTokens(
    mode,
    surface,
    accent.primary,
    themeSync.composerStyle,
  );
  const syntax = buildSyntaxPalette(mode, accent.primary);

  const payload: HostThemeJson = {
    id: mode === "light" ? "pet-sync-light" : "pet-sync-dark",
    label: HOST_THEME_PRESET_LABEL,
    mode,
    seeds: {
      // 核心 5 项严格使用不透明 #rrggbb
      background: surface.background,
      foreground: surface.foreground,
      primary: accent.primary,
      primaryForeground: accent.primaryForeground,
      codeForeground: surface.codeForeground,
      // 扩展表面与状态色
      sidebar: sidebarColor,
      card: composerTokens.card,
      homeGlow: accent.homeGlow,
      border: surface.border,
      cardBorder: composerTokens.cardBorder,
      link: accent.link,
      success: surface.success,
      warning: surface.warning,
      error: surface.error,
      sidebarStrong: sidebarStrongColor,
      cardStrong: composerTokens.cardStrong,
      borderStrong: surface.borderStrong,
      cardBorderStrong: composerTokens.cardBorderStrong,
    },
    syntax,
  };

  if (wallpaperSrc) {
    const wallpapers: HostThemeJson["wallpapers"] = {};
    if (themeSync.homeWallpaperMode !== "none") {
      wallpapers.home = {
        src: wallpaperSrc,
        rendering,
        opacity: 1,
      };
    }
    if (themeSync.syncChatWallpaper) {
      const safeOpacity = Math.max(
        0.04,
        Math.min(0.25, Math.round((themeSync.chatWallpaperOpacity || 0.1) * 100) / 100),
      );
      wallpapers.chat = {
        src: wallpaperSrc,
        rendering,
        opacity: safeOpacity,
      };
    }
    if (wallpapers.home || wallpapers.chat) {
      payload.wallpapers = wallpapers;
    }
  }

  return payload;
}

/**
 * 将路径中的用户家目录脱敏替换为 ~，用于界面展示与日志输出。
 * @param targetPath 绝对路径
 * @returns 脱敏展示路径
 */
function toDisplayPath(targetPath: string): string {
  const home = os.homedir();
  if (home && targetPath.startsWith(home)) {
    return `~${targetPath.slice(home.length)}`;
  }
  return targetPath;
}

/**
 * 将桌宠当前配置同步生成/热更新至 Antigravity 联名主题插件目录。
 * @param opts 同步参数
 * @returns 最新同步状态快照
 */
export function syncHostThemePlugin(opts: SyncHostThemeOptions): HostThemeSyncStatus {
  const pluginDir = opts.pluginDir ?? DEFAULT_HOST_THEME_PLUGIN_DIR;
  const themesDir = path.join(pluginDir, "themes");
  const assetsDir = path.join(pluginDir, "assets");
  const displayDir = toDisplayPath(pluginDir);

  try {
    fs.mkdirSync(themesDir, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });

    const effectivePreset: BackgroundPresetId =
      opts.themeSync.homeWallpaperMode === "follow" ? opts.ui.bgPreset : "default";
    const rawAccent = opts.themeSync.syncAccent ? opts.ui.accentColor : "#5b7cfa";
    const lightSurface = resolveSurfacePalette("light", effectivePreset);
    const darkSurface = resolveSurfacePalette("dark", effectivePreset);
    const lightAccent = calibrateAccentForMode(
      rawAccent,
      "light",
      lightSurface.background,
      lightSurface.card,
    ).primary;
    const darkAccent = calibrateAccentForMode(
      rawAccent,
      "dark",
      darkSurface.background,
      darkSurface.card,
    ).primary;

    const prepared = prepareWallpaperAssets(
      assetsDir,
      opts.ui,
      opts.themeSync,
      lightAccent,
      darkAccent,
      opts.compressImageToLimit,
    );
    pruneUnusedAssets(assetsDir, prepared.keepFiles);

    const lightTheme = buildThemePayload(
      "light",
      opts.ui,
      opts.themeSync,
      prepared.lightSrc,
      prepared.rendering,
    );
    const darkTheme = buildThemePayload(
      "dark",
      opts.ui,
      opts.themeSync,
      prepared.darkSrc,
      prepared.rendering,
    );

    const manifest = {
      name: HOST_THEME_PLUGIN_DIR_NAME,
      description:
        "Antigravity Pet 联名主题插件：同步桌面伴侣主题强调色、意境皮肤与像素星轨微动态壁纸（自动适配深浅双模式）。",
    };

    writeFileAtomic(path.join(pluginDir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileAtomic(
      path.join(themesDir, "pet-sync-light.json"),
      `${JSON.stringify(lightTheme, null, 2)}\n`,
    );
    writeFileAtomic(
      path.join(themesDir, "pet-sync-dark.json"),
      `${JSON.stringify(darkTheme, null, 2)}\n`,
    );

    return {
      installed: true,
      pluginDir,
      pluginDisplayDir: displayDir,
      presetLabel: HOST_THEME_PRESET_LABEL,
      lastSyncedAt: Date.now(),
      activeHomeWallpaper: prepared.activeLabel,
      syncedLightAccent: lightTheme.seeds.primary,
      syncedDarkAccent: darkTheme.seeds.primary,
    };
  } catch (err) {
    return {
      installed: fs.existsSync(path.join(pluginDir, "plugin.json")),
      pluginDir,
      pluginDisplayDir: displayDir,
      presetLabel: HOST_THEME_PRESET_LABEL,
      lastSyncedAt: null,
      activeHomeWallpaper: "同步失败",
      error: err instanceof Error ? err.message : "写入联名主题插件失败",
    };
  }
}

/**
 * 探测当前联名主题插件是否已安装在磁盘中及其最近同步时间。
 * @param pluginDir 可选插件目录
 * @returns 联名主题插件状态快照
 */
export function inspectHostThemePlugin(
  pluginDir = DEFAULT_HOST_THEME_PLUGIN_DIR,
): HostThemeSyncStatus {
  const manifestPath = path.join(pluginDir, "plugin.json");
  const lightPath = path.join(pluginDir, "themes", "pet-sync-light.json");
  const darkPath = path.join(pluginDir, "themes", "pet-sync-dark.json");
  const displayDir = toDisplayPath(pluginDir);

  const installed =
    fs.existsSync(manifestPath) && fs.existsSync(lightPath) && fs.existsSync(darkPath);
  if (!installed) {
    return {
      installed: false,
      pluginDir,
      pluginDisplayDir: displayDir,
      presetLabel: HOST_THEME_PRESET_LABEL,
      lastSyncedAt: null,
      activeHomeWallpaper: "未生成插件",
    };
  }

  let lastSyncedAt: number | null = null;
  let activeHomeWallpaper = "已就绪";
  let syncedLightAccent: string | undefined;
  let syncedDarkAccent: string | undefined;
  try {
    const stat = fs.statSync(darkPath);
    lastSyncedAt = Math.round(stat.mtimeMs);
    const parsedLight = JSON.parse(fs.readFileSync(lightPath, "utf8")) as HostThemeJson;
    const parsedDark = JSON.parse(fs.readFileSync(darkPath, "utf8")) as HostThemeJson;
    syncedLightAccent = parsedLight.seeds?.primary;
    syncedDarkAccent = parsedDark.seeds?.primary;
    const homeSrc = parsedDark.wallpapers?.home?.src;
    const chatSrc = parsedDark.wallpapers?.chat?.src;
    const describeSrc = (src: string): string => {
      if (src.includes("starlight-")) return "联名像素天际（浅色暖阳 / 深色星月）";
      if (src.includes("preset-celadon-")) return "青瓷山水（联名意境 SVG）";
      if (src.includes("preset-sunset-")) return "落日熔金（联名意境 SVG）";
      if (src.includes("preset-aurora-")) return "星夜极光（联名意境 SVG）";
      if (src.includes("preset-sakura-")) return "樱雾云霞（联名意境 SVG）";
      if (src.includes("custom-")) return "自定义壁纸";
      return "默认液态玻璃（柔和光晕 SVG）";
    };
    if (!homeSrc) {
      activeHomeWallpaper = chatSrc
        ? `首页无壁纸（对话区：${describeSrc(chatSrc)}）`
        : "首页无壁纸（纯色主题）";
    } else {
      activeHomeWallpaper = describeSrc(homeSrc);
    }
  } catch {
    // 解析失败不影响状态返回
  }

  return {
    installed: true,
    pluginDir,
    pluginDisplayDir: displayDir,
    presetLabel: HOST_THEME_PRESET_LABEL,
    lastSyncedAt,
    activeHomeWallpaper,
    syncedLightAccent,
    syncedDarkAccent,
  };
}

/**
 * 安全移除联名主题插件目录（仅删除目标插件目录本身，不触碰任何其他插件）。
 * @param pluginDir 可选插件目录
 * @returns 移除后的状态快照
 */
export function removeHostThemePlugin(
  pluginDir = DEFAULT_HOST_THEME_PLUGIN_DIR,
): HostThemeSyncStatus {
  const displayDir = toDisplayPath(pluginDir);
  try {
    if (fs.existsSync(pluginDir)) {
      fs.rmSync(pluginDir, { recursive: true, force: true });
    }
    return {
      installed: false,
      pluginDir,
      pluginDisplayDir: displayDir,
      presetLabel: HOST_THEME_PRESET_LABEL,
      lastSyncedAt: null,
      activeHomeWallpaper: "已移除插件",
    };
  } catch (err) {
    return {
      installed: fs.existsSync(path.join(pluginDir, "plugin.json")),
      pluginDir,
      pluginDisplayDir: displayDir,
      presetLabel: HOST_THEME_PRESET_LABEL,
      lastSyncedAt: null,
      activeHomeWallpaper: "移除失败",
      error: err instanceof Error ? err.message : "移除插件目录失败",
    };
  }
}
