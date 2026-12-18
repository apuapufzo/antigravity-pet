/**
 * 宠物资源注册表
 *
 * 扫描顺序（同名时用户目录覆盖内置）：
 * 1. 内置宠物：assets/pets/（hajimi、atom-bot、atom-ghost）
 * 2. 专属用户目录：~/.antigravity-pet/pets/
 * 3. Codex 共享目录：~/.codex/pets/
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizePetManifest, type RawPetJson } from "../src/shared/compat";
import type { PetLibraryItem } from "../src/shared/protocol";
import { CODEX_PETS_DIR, USER_PETS_DIR } from "./config";

/** 内置迷你角色 ID 集合（优先推荐用于客户端输入框吉祥物） */
const MINI_PET_IDS = new Set(["atom-bot", "atom-ghost"]);

/** 内置宠物优先排序（默认内置 3 个角色，确保哈基米排第一位） */
const PREFERRED_ORDER = ["hajimi", "atom-bot", "atom-ghost"];

/**
 * 扫描单个宠物根目录并解析所有合法宠物包。
 * @param dir 宠物根目录路径
 * @param source 来源标识
 * @returns 解析出的宠物条目列表
 */
function scanPetsDir(
  dir: string,
  source: PetLibraryItem["source"],
): PetLibraryItem[] {
  if (!fs.existsSync(dir)) return [];
  const items: PetLibraryItem[] = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const petDir = path.join(dir, entry.name);
    const jsonPath = path.join(petDir, "pet.json");
    if (!fs.existsSync(jsonPath)) continue;

    try {
      const raw = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RawPetJson;
      const manifest = normalizePetManifest(raw, entry.name);
      let sheetFile = path.join(petDir, manifest.sheet);
      if (!fs.existsSync(sheetFile)) {
        // 兼容常见扩展名差异（.webp / .png）
        const webp = path.join(petDir, "spritesheet.webp");
        const png = path.join(petDir, "spritesheet.png");
        if (fs.existsSync(webp)) sheetFile = webp;
        else if (fs.existsSync(png)) sheetFile = png;
        else continue;
      }

      items.push({
        id: entry.name,
        displayName: manifest.display_name,
        description: manifest.description,
        source,
        manifest,
        sheetUrl: pathToFileURL(sheetFile).toString(),
        isMini: MINI_PET_IDS.has(entry.name) || manifest.frame[0] <= 112,
      });
    } catch {
      // 跳过格式错误的宠物目录
    }
  }
  return items;
}

/**
 * 扫描全部宠物库并按优先顺序去重返回。
 * @param builtinPetsDir 应用内置 assets/pets 目录绝对路径
 * @returns 完整可用宠物列表
 */
export function loadPetLibrary(builtinPetsDir: string): PetLibraryItem[] {
  const byId = new Map<string, PetLibraryItem>();

  for (const item of scanPetsDir(builtinPetsDir, "builtin")) {
    byId.set(item.id, item);
  }
  for (const item of scanPetsDir(CODEX_PETS_DIR, "codex")) {
    byId.set(item.id, item);
  }
  for (const item of scanPetsDir(USER_PETS_DIR, "user")) {
    byId.set(item.id, item);
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ia = PREFERRED_ORDER.indexOf(a.id);
    const ib = PREFERRED_ORDER.indexOf(b.id);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.displayName.localeCompare(b.displayName, "zh-CN");
  });
}
