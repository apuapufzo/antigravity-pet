/**
 * 应用持久化配置管理（~/.antigravity-pet/config.json）
 * 支持桌面宠物与客户端输入框吉祥物的完全独立配置，原子写入防损坏。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppConfig } from "../src/shared/protocol";

export const APP_DATA_DIR = path.join(os.homedir(), ".antigravity-pet");
export const CONFIG_PATH = path.join(APP_DATA_DIR, "config.json");
export const USER_PETS_DIR = path.join(APP_DATA_DIR, "pets");
export const CODEX_PETS_DIR = path.join(os.homedir(), ".codex", "pets");
export const SESSIONS_DIR = path.join(APP_DATA_DIR, "sessions");
export const IPC_SOCKET_PATH = path.join(APP_DATA_DIR, "ipc.sock");

/**
 * 构建默认配置（默认桌面宠与输入框吉祥物均为 hajimi）。
 * @returns 默认完整配置对象
 */
export function createDefaultConfig(): AppConfig {
  return {
    version: 1,
    desktopPet: {
      visible: true,
      pet: "hajimi",
      scale: 0.85,
      opacity: 1.0,
      alwaysOnTop: true,
      visibleOnAllWorkspaces: true,
      hostScope: "both",
      doubleClickAction: "dispatch",
      bubbleEnabled: true,
      showToolDetail: true,
      bubbleSeconds: 4,
      idleFadeSeconds: 300,
      sleepOpacity: 0.35,
      hoverCardEnabled: true,
      position: null,
    },
    promptMascot: {
      visible: true,
      pet: "hajimi",
      scale: 0.55,
      opacity: 0.96,
      sleepOpacity: 0.45,
      hostScope: "both",
      forceAlwaysOnTop: false,
      bubbleEnabled: true,
      showToolDetail: false,
      hoverCardEnabled: false,
      anchors: {
        antigravity: {
          preset: "bottom-center",
          offsetX: -140,
          offsetY: -138,
        },
        "antigravity-ide": {
          preset: "bottom-right",
          offsetX: -180,
          offsetY: -138,
        },
      },
    },
    metrics: {
      pollIntervalMinutes: 5,
      metricsRefreshSeconds: 2,
      statsRefreshSeconds: 60,
      recentCallsLimit: 50,
      hiddenQuotaGroups: [],
      lowQuotaThreshold: 10,
      showQuotaInHover: true,
      showContextInHover: true,
      showTokensInHover: true,
      showSpeedInHover: true,
      showLatencyInHover: true,
      showModelInHover: true,
      showMetricsInTray: true,
    },
    approval: {
      questionPopupEnabled: true,
      enabled: false,
      tools: ["run_command"],
      timeoutSeconds: 60,
    },
    growth: {
      enabled: true,
      personaBubblesEnabled: true,
      showInHoverCard: true,
    },
    ui: {
      theme: "system",
      windowOpacity: 1.0,
      panelOpacity: 0.84,
      accentColor: "#5b7cfa",
      autoAccentFromBg: true,
      bgPreset: "default",
      customBg: null,
      bgPosX: 50,
      bgPosY: 50,
      bgBlur: 0,
    },
    accountOverrides: {},
  };
}

/**
 * 深度合并用户已有配置与默认配置，确保新增字段向后兼容。
 * @param base 默认配置
 * @param incoming 读取到的部分配置对象
 * @returns 合并后的完整配置
 */
export function mergeConfig(base: AppConfig, incoming: Partial<AppConfig> | null | undefined): AppConfig {
  if (!incoming || typeof incoming !== "object") {
    return base;
  }
  const rawDbl = (incoming.desktopPet as { doubleClickAction?: string } | undefined)?.doubleClickAction;
  const normalizedDbl =
    rawDbl === "dashboard"
      ? "host"
      : rawDbl === "dispatch" || rawDbl === "host" || rawDbl === "pet"
        ? rawDbl
        : base.desktopPet.doubleClickAction;

  return {
    version: base.version,
    desktopPet: {
      ...base.desktopPet,
      ...(incoming.desktopPet ?? {}),
      doubleClickAction: normalizedDbl,
    },
    promptMascot: {
      ...base.promptMascot,
      ...(incoming.promptMascot ?? {}),
      anchors: {
        antigravity: {
          ...base.promptMascot.anchors.antigravity,
          ...(incoming.promptMascot?.anchors?.antigravity ?? {}),
        },
        "antigravity-ide": {
          ...base.promptMascot.anchors["antigravity-ide"],
          ...(incoming.promptMascot?.anchors?.["antigravity-ide"] ?? {}),
        },
      },
    },
    metrics: {
      ...base.metrics,
      ...(incoming.metrics ?? {}),
    },
    approval: {
      ...base.approval,
      ...(incoming.approval ?? {}),
      tools:
        Array.isArray(incoming.approval?.tools)
          ? incoming.approval.tools.filter((t): t is string => typeof t === "string" && t.length > 0)
          : base.approval.tools,
    },
    growth: {
      ...base.growth,
      ...(incoming.growth ?? {}),
    },
    ui: {
      ...base.ui,
      ...(incoming.ui ?? {}),
      theme:
        incoming.ui?.theme === "light" ||
        incoming.ui?.theme === "dark" ||
        incoming.ui?.theme === "system"
          ? incoming.ui.theme
          : base.ui.theme,
      windowOpacity:
        typeof incoming.ui?.windowOpacity === "number"
          ? Math.max(0, Math.min(1, incoming.ui.windowOpacity))
          : base.ui.windowOpacity,
      panelOpacity:
        typeof incoming.ui?.panelOpacity === "number"
          ? Math.max(0.15, Math.min(1, incoming.ui.panelOpacity))
          : base.ui.panelOpacity,
      bgPosX:
        typeof incoming.ui?.bgPosX === "number"
          ? Math.max(0, Math.min(100, incoming.ui.bgPosX))
          : base.ui.bgPosX,
      bgPosY:
        typeof incoming.ui?.bgPosY === "number"
          ? Math.max(0, Math.min(100, incoming.ui.bgPosY))
          : base.ui.bgPosY,
      bgBlur:
        typeof incoming.ui?.bgBlur === "number"
          ? Math.max(0, Math.min(24, incoming.ui.bgBlur))
          : base.ui.bgBlur,
    },
    accountOverrides: sanitizeAccountOverrides(incoming.accountOverrides),
  };
}

/**
 * 清洗按邮箱保存的账号资料微调映射，确保键为小写邮箱且字段类型合法。
 * @param raw 原始映射对象
 * @returns 合法的按邮箱覆盖字典
 */
function sanitizeAccountOverrides(
  raw: AppConfig["accountOverrides"],
): Record<string, { displayName?: string; planTier?: "auto" | "pro" | "ultra" | "free" }> {
  const out: Record<string, { displayName?: string; planTier?: "auto" | "pro" | "ultra" | "free" }> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const emailKey = k.trim().toLowerCase();
    if (!emailKey || !v || typeof v !== "object") continue;
    const displayName = typeof v.displayName === "string" ? v.displayName.trim() : "";
    const planTier =
      v.planTier === "pro" || v.planTier === "ultra" || v.planTier === "free" || v.planTier === "auto"
        ? v.planTier
        : "auto";
    if (displayName || planTier !== "auto") {
      out[emailKey] = {
        ...(displayName ? { displayName } : {}),
        ...(planTier !== "auto" ? { planTier } : {}),
      };
    }
  }
  return out;
}

/**
 * 从磁盘加载配置；若文件不存在或损坏则回落到默认配置。
 * @returns 当前生效配置
 */
export function loadConfig(): AppConfig {
  const defaults = createDefaultConfig();
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return defaults;
    }
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    return mergeConfig(defaults, parsed);
  } catch {
    return defaults;
  }
}

/**
 * 原子持久化配置到磁盘（写临时文件后 rename）。
 * @param next 待保存的配置对象
 * @returns 规范化后保存的配置
 */
export function saveConfig(next: AppConfig): AppConfig {
  const merged = mergeConfig(createDefaultConfig(), next);
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), "utf8");
  fs.renameSync(tmp, CONFIG_PATH);
  return merged;
}
