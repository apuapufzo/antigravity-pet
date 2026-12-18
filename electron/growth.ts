/**
 * 伴侣轻量成长等级与习惯称号计算引擎
 *
 * 设计原则：
 * 1. 仅复用本地 transcript.jsonl 真实聚合数据，不伪造数值、不额外扫盘
 * 2. 经验口径剔除占比极高的 cacheReadTokens，按 outputTokens + 有效轮次 + 平方根平滑曲线计算，防止刷屏
 * 3. 基于工具调用密度、命令次数、代码编辑、子代理/蜂群比例与缓存命中率，区分「纯对话聊天」与「工程开发」等习惯称号
 */

import fs from "node:fs";
import path from "node:path";
import type { CompanionGrowthSnapshot, CompanionTitleKey } from "../src/shared/protocol";
import { APP_DATA_DIR } from "./config";

/** 成长播报水位持久化文件（用于避免重启或首次补扫历史日志时重复弹升级气泡） */
const GROWTH_STATE_PATH = path.join(APP_DATA_DIR, "growth-state.json");

/** 成长计算所需的聚合输入指标 */
export interface GrowthMetricsInput {
  totalOutputTokens: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCalls: number;
  swarmOrSubCalls: number;
  userTurns: number;
  toolSteps: number;
  commandSteps: number;
  editSteps: number;
  distinctProjects: number;
}

/** 伴侣成长双口径输入：全量历史用于等级累计，近 7 天用于周度习惯称号评定 */
export interface CompanionGrowthInputs {
  /** 全量历史累计指标（决定 XP 与等级，只增不减） */
  allTime: GrowthMetricsInput;
  /** 近 7 天活跃指标（决定周度习惯称号，严格跟随工作周节奏） */
  recent7d: GrowthMetricsInput;
}

/** 持久化水位结构 */
interface PersistedGrowthState {
  lastAnnouncedLevel: number;
  lastTitleKey?: CompanionTitleKey;
}

/**
 * 计算达到指定等级（L >= 1）所需的累计总经验值。
 * 二次递增曲线：Lv.1=0, Lv.2=150, Lv.3=420, Lv.5=1320, Lv.10=5670, Lv.20=23370, Lv.30=53070。
 * @param level 目标等级（>= 1）
 * @returns 所需累计 XP
 */
export function xpRequiredForLevel(level: number): number {
  const n = Math.max(0, Math.floor(level) - 1);
  return 60 * n * n + 90 * n;
}

/**
 * 由累计 XP 反推当前等级与本级进度百分比。
 * @param xp 累计经验值
 * @returns 等级、当前等级起点 XP、下一级门槛 XP 与进度百分比（0-100）
 */
export function resolveLevelFromXp(xp: number): {
  level: number;
  currentLevelXp: number;
  nextLevelXp: number;
  progressPercent: number;
} {
  const safeXp = Math.max(0, Math.floor(xp));
  // 求解 60*n^2 + 90*n <= safeXp
  let n = Math.floor((-90 + Math.sqrt(8100 + 240 * safeXp)) / 120);
  if (n < 0) n = 0;
  while (xpRequiredForLevel(n + 2) <= safeXp) n += 1;
  while (n > 0 && xpRequiredForLevel(n + 1) > safeXp) n -= 1;

  const level = n + 1;
  const currentLevelXp = xpRequiredForLevel(level);
  const nextLevelXp = xpRequiredForLevel(level + 1);
  const span = Math.max(1, nextLevelXp - currentLevelXp);
  const progressPercent = Math.min(100, Math.max(0, Math.round(((safeXp - currentLevelXp) / span) * 1000) / 10));

  return { level, currentLevelXp, nextLevelXp, progressPercent };
}

/**
 * 格式化输出 Token 为紧凑文本（供称号依据提示展示）。
 * @param n Token 数
 * @returns 紧凑文本
 */
function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * 按近 7 天真实使用特征评定伴侣周度习惯称号（区分新手「初遇搭档」与老搭档低活「本周充电中」）。
 * @param recentInput 近 7 天聚合特征
 * @param allTimeCalls 全量历史累计轮次（仅用于区分真新手与休假/少用期老用户）
 * @returns 称号键、展示名与透明判定依据
 */
export function classifyCompanionTitle(
  recentInput: GrowthMetricsInput,
  allTimeCalls = recentInput.totalCalls,
): {
  titleKey: CompanionTitleKey;
  title: string;
  titleReason: string;
  traits: CompanionGrowthSnapshot["traits"];
} {
  const calls = Math.max(0, recentInput.totalCalls);
  const denom = Math.max(1, calls);
  const toolPerTurn = Math.round((recentInput.toolSteps / denom) * 100) / 100;
  const commandRatio = Math.round((recentInput.commandSteps / denom) * 1000) / 10;
  const swarmRatio = Math.round((recentInput.swarmOrSubCalls / denom) * 1000) / 10;
  const totalIn = recentInput.totalInputTokens + recentInput.totalCacheReadTokens;
  const cacheHitRate =
    totalIn > 0 ? Math.round((recentInput.totalCacheReadTokens / totalIn) * 1000) / 10 : 0;
  const chatRatio =
    calls > 0
      ? Math.max(0, Math.min(100, Math.round((1 - Math.min(1, recentInput.toolSteps / denom)) * 1000) / 10))
      : 100;

  const traits: CompanionGrowthSnapshot["traits"] = {
    chatRatio,
    toolPerTurn,
    commandRatio,
    swarmRatio,
    cacheHitRate,
    projectCount: recentInput.distinctProjects,
  };

  // 1. 真正的新手（全量历史仍不足 15 轮）
  if (allTimeCalls < 15) {
    return {
      titleKey: "starter",
      title: "初遇搭档",
      titleReason: `累计完成 ${Math.max(0, allTimeCalls)} 轮互动，满 15 轮后按近 7 天使用习惯解锁专属称号`,
      traits,
    };
  }

  // 2. 老搭档本周未怎么使用 / 出差休假期（严格按 7 天工作周节奏，不显示为“初遇搭档”）
  if (calls < 15) {
    return {
      titleKey: "recharging",
      title: "本周充电中",
      titleReason:
        calls === 0
          ? "近 7 天暂无活跃任务，伴侣正在充能待命"
          : `近 7 天仅完成 ${calls} 轮轻互动，正在休整充能，满 15 轮解锁本周称号`,
      traits,
    };
  }

  // 3. 近 7 天以对话问答、写作咨询为主，几乎不触发文件工具与终端命令
  if (toolPerTurn < 0.35 && commandRatio < 8 && recentInput.editSteps < 8) {
    return {
      titleKey: "chat_companion",
      title: "灵感对话家",
      titleReason: `近 7 天以对话问答为主（每轮仅 ${toolPerTurn} 次工具调用），擅长通过交流激发灵感`,
      traits,
    };
  }

  // 4. 近 7 天高频拉起子代理或蜂群并行协作
  if (swarmRatio >= 22 && recentInput.swarmOrSubCalls >= 12) {
    return {
      titleKey: "swarm_commander",
      title: "蜂群指挥官",
      titleReason: `近 7 天子代理与蜂群协作占比 ${swarmRatio}%（${recentInput.swarmOrSubCalls} 轮），擅长多代理并行调度`,
      traits,
    };
  }

  // 5. 近 7 天高频运行终端命令、构建与测试排错
  if (commandRatio >= 25 && recentInput.commandSteps >= 15) {
    return {
      titleKey: "terminal_hacker",
      title: "终端极客",
      titleReason: `近 7 天累计执行 ${recentInput.commandSteps} 次终端命令（每百轮约 ${Math.round(commandRatio)} 次），实战排错拉满`,
      traits,
    };
  }

  // 6. 近 7 天高频改代码与高工具密度工程开发
  if (
    (recentInput.editSteps >= 10 && toolPerTurn >= 0.75) ||
    (toolPerTurn >= 1.2 && recentInput.totalOutputTokens / denom >= 220)
  ) {
    return {
      titleKey: "code_craftsman",
      title: "代码工匠",
      titleReason: `近 7 天深度代码读写与工程产出（输出 ${fmtCompact(recentInput.totalOutputTokens)} · 工具密度 ${toolPerTurn}/轮）`,
      traits,
    };
  }

  // 7. 近 7 天超高上下文缓存命中率
  if (cacheHitRate >= 88 && recentInput.totalCacheReadTokens >= 200_000) {
    return {
      titleKey: "cache_alchemist",
      title: "缓存炼金师",
      titleReason: `近 7 天上下文缓存命中率高达 ${cacheHitRate}%，长会话算力复用极高`,
      traits,
    };
  }

  return {
    titleKey: "all_rounder",
    title: "全能搭档",
    titleReason: `近 7 天覆盖 ${Math.max(1, recentInput.distinctProjects)} 个工作区，对话、查资料与开发均衡全面`,
    traits,
  };
}

/**
 * 计算完整的伴侣成长快照：等级与 XP 按全量历史累计，习惯称号严格按近 7 天工作周评定。
 * @param input 单份聚合输入（兼容旧调用）或 { allTime, recent7d } 双口径输入
 * @returns CompanionGrowthSnapshot
 */
export function computeCompanionGrowth(
  input: GrowthMetricsInput | CompanionGrowthInputs,
): CompanionGrowthSnapshot {
  const allTime = "allTime" in input ? input.allTime : input;
  const recent7d = "recent7d" in input ? input.recent7d : input;

  // 等级与 XP 剔除缓存读取，按全量历史真实输出 Token 与有效完成轮次累计
  const xp = Math.floor(
    Math.max(0, allTime.totalOutputTokens) / 400 + Math.max(0, allTime.totalCalls) * 4,
  );
  const lv = resolveLevelFromXp(xp);
  const titleInfo = classifyCompanionTitle(recent7d, allTime.totalCalls);

  return {
    level: lv.level,
    xp,
    currentLevelXp: lv.currentLevelXp,
    nextLevelXp: lv.nextLevelXp,
    progressPercent: lv.progressPercent,
    title: titleInfo.title,
    titleKey: titleInfo.titleKey,
    titleReason: titleInfo.titleReason,
    totalOutputTokens: Math.max(0, allTime.totalOutputTokens),
    totalCalls: Math.max(0, allTime.totalCalls),
    traits: titleInfo.traits,
  };
}

/**
 * 读取已播报的最高等级水位（用于防止首次扫描历史日志连弹多次升级气泡）。
 * @returns 已记录的水位；首次运行时返回 null
 */
export function loadPersistedGrowthState(): PersistedGrowthState | null {
  try {
    if (!fs.existsSync(GROWTH_STATE_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(GROWTH_STATE_PATH, "utf8")) as Partial<PersistedGrowthState>;
    if (typeof raw.lastAnnouncedLevel === "number" && raw.lastAnnouncedLevel >= 1) {
      return {
        lastAnnouncedLevel: Math.floor(raw.lastAnnouncedLevel),
        lastTitleKey: raw.lastTitleKey,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 持久化已播报的等级水位。
 * @param state 水位对象
 * @returns 无返回值
 */
export function savePersistedGrowthState(state: PersistedGrowthState): void {
  try {
    fs.mkdirSync(APP_DATA_DIR, { recursive: true });
    const tmp = `${GROWTH_STATE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, GROWTH_STATE_PATH);
  } catch {
    // 忽略磁盘写入异常
  }
}
