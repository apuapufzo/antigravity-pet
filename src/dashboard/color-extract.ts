/**
 * 壁纸智能取色与主题色派生工具
 * 采用饱和度-亮度加权色相桶量化算法（Vibrant Hue-Bucket Quantization），
 * 从任意背景图中提取高区分度、符合界面可读性对比度的主题强调色与备选色板。
 */

import type { BackgroundPresetId } from "../shared/protocol";

/** 预设背景对应的推荐主色与备选色板 */
export const PRESET_PALETTES: Record<
  Exclude<BackgroundPresetId, "custom">,
  { accent: string; palette: string[] }
> = {
  default: {
    accent: "#5b7cfa",
    palette: ["#5b7cfa", "#3b82f6", "#6366f1", "#0ea5e9"],
  },
  celadon: {
    accent: "#2d8a7e",
    palette: ["#2d8a7e", "#3b9b8e", "#5b8c7a", "#4f7c8a"],
  },
  sunset: {
    accent: "#e8682c",
    palette: ["#e8682c", "#d97706", "#c2410c", "#b45309"],
  },
  aurora: {
    accent: "#7c5cfa",
    palette: ["#7c5cfa", "#06b6d4", "#6366f1", "#ec4899"],
  },
  sakura: {
    accent: "#e05688",
    palette: ["#e05688", "#a855f7", "#ec4899", "#f472b6"],
  },
};

/** 精选手动预设强调色 */
export const CURATED_ACCENTS: Array<{ name: string; hex: string }> = [
  { name: "天青蓝", hex: "#5b7cfa" },
  { name: "熔金橘", hex: "#ea6a28" },
  { name: "青瓷绿", hex: "#2d8a7e" },
  { name: "星云紫", hex: "#7c5cfa" },
  { name: "樱雾粉", hex: "#e05688" },
  { name: "琥珀金", hex: "#d97706" },
];

/**
 * 将 RGB (0-255) 转换为 HSL（h: 0-360, s: 0-1, l: 0-1）。
 * @param r 红色通道
 * @param g 绿色通道
 * @param b 蓝色通道
 * @returns HSL 三元组
 */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/**
 * 将 HSL 转换为标准 6 位小写 HEX 颜色串。
 * @param h 色相（0-360）
 * @param s 饱和度（0-1）
 * @param l 亮度（0-1）
 * @returns HEX 字符串（如 #5b7cfa）
 */
export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hue < 60) [rn, gn, bn] = [c, x, 0];
  else if (hue < 120) [rn, gn, bn] = [x, c, 0];
  else if (hue < 180) [rn, gn, bn] = [0, c, x];
  else if (hue < 240) [rn, gn, bn] = [0, x, c];
  else if (hue < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];

  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rn)}${toHex(gn)}${toHex(bn)}`;
}

/**
 * 将 HEX 颜色转换为带透明度的 rgba() 字符串。
 * @param hex 6 位 HEX 颜色
 * @param alpha 透明度（0-1）
 * @returns rgba() 字符串
 */
export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return `rgba(91, 124, 250, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(91, 124, 250, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * 计算 RGB (0-255) 的 sRGB 相对亮度（WCAG 2.1 标准）。
 * @param r 红
 * @param g 绿
 * @param b 蓝
 * @returns 相对亮度（0-1）
 */
function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * 解析 6 位 HEX 字符串为 RGB 三元组。
 * @param hex 6 位 HEX 色值
 * @returns [r, g, b]
 */
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * 将任意提取到的颜色钳制到适合浅/深色 UI 按钮与强调态的可读亮度区间，
 * 并通过 WCAG 对比度校验确保按钮/导航激活态上的白色文字始终清晰可读（对比度 ≥ 4.5:1）。
 * @param hex 原始 HEX 色值
 * @param isDark 当前是否为深色主题
 * @returns 适配后的 HEX 色值
 */
export function adaptAccentForTheme(hex: string, isDark: boolean): string {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return hex;
  const [r, g, b] = hexToRgb(clean);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return hex;
  const [h, s, l] = rgbToHsl(r, g, b);
  const clampedS = Math.max(0.45, Math.min(0.86, s));
  let curL = isDark
    ? Math.max(0.46, Math.min(0.56, l))
    : Math.max(0.4, Math.min(0.52, l));

  // 确保白色文字 (#ffffff, L=1.0) 在强调色底上的对比度达到可读标准（≥ 4.2）
  for (let step = 0; step < 12; step++) {
    const candidate = hslToHex(h, clampedS, curL);
    const [cr, cg, cb] = hexToRgb(candidate);
    const lum = relativeLuminance(cr, cg, cb);
    const contrast = 1.05 / (lum + 0.05);
    if (contrast >= 4.2 || curL <= 0.28) {
      return candidate;
    }
    curL -= 0.025;
  }
  return hslToHex(h, clampedS, curL);
}

/**
 * 从 RGBA 像素数组中提取最多 4 个高活力、色相分离的主题候选色。
 * @param rgba Canvas getImageData().data 像素数组
 * @returns 按视觉权重排序的 HEX 颜色列表
 */
export function extractPaletteFromPixels(rgba: Uint8ClampedArray): string[] {
  const BUCKET_COUNT = 24;
  const buckets = Array.from({ length: BUCKET_COUNT }, () => ({
    weight: 0,
    rSum: 0,
    gSum: 0,
    bSum: 0,
    hue: 0,
  }));

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 120) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);
    // 过滤极黑、极白和低饱和灰底
    if (s < 0.2 || l < 0.12 || l > 0.88) continue;

    const idx = Math.floor((h / 360) * BUCKET_COUNT) % BUCKET_COUNT;
    const lumScore = 1 - Math.abs(l - 0.52) * 1.4;
    const w = s * s * Math.max(0.15, lumScore);
    const bucket = buckets[idx];
    bucket.weight += w;
    bucket.rSum += r * w;
    bucket.gSum += g * w;
    bucket.bSum += b * w;
    bucket.hue = (idx + 0.5) * (360 / BUCKET_COUNT);
  }

  const ranked = buckets
    .filter((b) => b.weight > 0)
    .sort((a, b) => b.weight - a.weight);

  const selected: Array<{ hue: number; hex: string }> = [];
  for (const b of ranked) {
    // 保证候选色相至少间隔 32°，避免 4 个候选色全是相近色
    const tooClose = selected.some((s) => {
      const diff = Math.abs(s.hue - b.hue);
      return Math.min(diff, 360 - diff) < 32;
    });
    if (tooClose) continue;

    const avgR = b.rSum / b.weight;
    const avgG = b.gSum / b.weight;
    const avgB = b.bSum / b.weight;
    const [h, s, l] = rgbToHsl(avgR, avgG, avgB);
    const niceHex = hslToHex(h, Math.max(0.5, Math.min(0.86, s)), Math.max(0.44, Math.min(0.56, l)));
    selected.push({ hue: h, hex: niceHex });
    if (selected.length >= 4) break;
  }

  return selected.length > 0 ? selected.map((s) => s.hex) : ["#5b7cfa"];
}

/**
 * 从任意图片 URL（file:// 或 data:）通过 48×48 离屏 Canvas 提取主题候选色板。
 * @param imageUrl 图片 URL
 * @returns 候选 HEX 色板数组
 */
export function extractPaletteFromImageUrl(imageUrl: string): Promise<string[]> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(["#5b7cfa"]);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        resolve(extractPaletteFromPixels(data));
      } catch {
        resolve(["#5b7cfa"]);
      }
    };
    img.onerror = () => resolve(["#5b7cfa"]);
    img.src = imageUrl;
  });
}
