/**
 * Codex 与扩展像素宠物清单兼容层
 *
 * 支持直接加载：
 * 1. Antigravity Pet / ta3-pet 扩展 pet.json（显式包含 frame / cols / rows / states）
 * 2. OpenAI Codex 桌面端标准 v1/v2 pet.json（仅含 id / displayName / spritesheetPath）
 *
 * Codex v1 精灵表几何：1536×1872（8 列 × 9 行，单帧 192×208）
 * 9 行语义约定：
 *   0 idle / 1 running-right / 2 running-left / 3 waving / 4 jumping
 *   5 failed / 6 waiting / 7 running / 8 review
 */

import type { PetManifest, StateSpec } from "./protocol";

/** 原始 pet.json 结构（兼容 Codex 与扩展格式） */
export interface RawPetJson {
  version?: number;
  id?: string;
  name?: string;
  displayName?: string;
  display_name?: string;
  description?: string;
  frame?: [number, number];
  cols?: number;
  rows?: number;
  sheet?: string;
  spritesheetPath?: string;
  spriteVersionNumber?: number;
  states?: Record<string, StateSpec>;
}

/** Codex 9 行各行默认帧数与帧率 */
const CODEX_ROW_SPECS: Record<number, { frames: number; fps: number }> = {
  0: { frames: 6, fps: 6 },
  1: { frames: 8, fps: 9 },
  2: { frames: 8, fps: 9 },
  3: { frames: 4, fps: 7 },
  4: { frames: 5, fps: 8 },
  5: { frames: 8, fps: 7 },
  6: { frames: 6, fps: 7 },
  7: { frames: 6, fps: 8 },
  8: { frames: 6, fps: 7 },
};

/** 细化状态到 Codex 9 行语义的默认回退表 */
const DEFAULT_CODEX_STATES: Record<string, StateSpec> = {
  idle: { row: 0, ...CODEX_ROW_SPECS[0] },
  thinking: { row: 8, ...CODEX_ROW_SPECS[8] },
  reading: { row: 8, ...CODEX_ROW_SPECS[8] },
  searching: { row: 8, frames: 6, fps: 9 },
  coding: { row: 7, ...CODEX_ROW_SPECS[7] },
  running: { row: 7, ...CODEX_ROW_SPECS[7] },
  subagent: { row: 7, frames: 6, fps: 10 },
  command: {
    row: 1,
    frames: 8,
    fps: 10,
    alt: { row: 2, frames: 8, fps: 10 },
    altEverySeconds: 2.5,
  },
  needs_input: { row: 6, ...CODEX_ROW_SPECS[6] },
  ready: {
    row: 4,
    frames: 5,
    fps: 9,
    alt: { row: 3, frames: 4, fps: 7 },
    altEverySeconds: 1.5,
    once: true,
    then: "idle",
  },
  happy: { row: 4, frames: 5, fps: 10, once: true, then: "idle" },
  blocked: { row: 5, ...CODEX_ROW_SPECS[5] },
  sleep: { row: 0, frames: 6, fps: 2 },
};

/**
 * 判断原始 JSON 是否属于 Codex 精简格式（缺少显式几何定义）。
 * @param raw 原始 pet.json 对象
 * @returns 是否为 Codex 格式
 */
export function isCodexFormat(raw: RawPetJson): boolean {
  const hasExplicitGeometry = Array.isArray(raw.frame) && raw.frame.length === 2;
  return !hasExplicitGeometry;
}

/**
 * 将任意 pet.json 规范化为统一的 PetManifest，并补齐所有细化状态回退映射。
 * @param raw 原始 pet.json 对象
 * @param fallbackId 目录名作为兜底宠物 ID
 * @returns 规范化后的宠物清单
 */
export function normalizePetManifest(raw: RawPetJson, fallbackId: string): PetManifest {
  const id = (raw.name || raw.id || fallbackId).trim() || fallbackId;
  const displayName = (raw.display_name || raw.displayName || id).trim() || id;
  const sheet = (raw.sheet || raw.spritesheetPath || "spritesheet.webp").trim();
  const isCodex = isCodexFormat(raw);

  const states: Record<string, StateSpec> = {};
  for (const [key, spec] of Object.entries(DEFAULT_CODEX_STATES)) {
    states[key] = { ...spec, ...(spec.alt ? { alt: { ...spec.alt } } : {}) };
  }

  // 若清单内声明了自定义 states，按声明覆盖，并确保细分状态继承对应主状态
  if (raw.states) {
    for (const [key, spec] of Object.entries(raw.states)) {
      states[key] = { ...spec };
    }
    if (raw.states.running && !raw.states.coding) {
      states.coding = { ...raw.states.running };
    }
    if (raw.states.running && !raw.states.command) {
      states.command = { ...raw.states.running };
    }
    if (raw.states.running && !raw.states.subagent) {
      states.subagent = { ...raw.states.running };
    }
    if (raw.states.thinking && !raw.states.reading) {
      states.reading = { ...raw.states.thinking };
    }
    if (raw.states.thinking && !raw.states.searching) {
      states.searching = { ...raw.states.thinking };
    }
  }

  return {
    version: raw.version ?? (isCodex ? 1 : 2),
    name: id,
    display_name: displayName,
    description: raw.description ?? "",
    frame: isCodex ? [192, 208] : [raw.frame![0], raw.frame![1]],
    cols: raw.cols ?? 8,
    rows: raw.rows ?? 9,
    sheet,
    states,
  };
}
