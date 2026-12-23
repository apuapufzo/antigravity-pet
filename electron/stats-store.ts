/**
 * 调用历史与多维 Token 用量增量统计引擎（参考 antigravity-usage-monitor）
 *
 * 严格仅使用官方文档化本地文件（不探测内部 RPC、不读取进程环境变量）：
 * 1. Hook 实时记录：~/.antigravity-pet/call-history.json（含毫秒级首阶段响应耗时与速率）
 * 2. 官方对话日志：~/.gemini/antigravity{,-ide,-cli}/brain/<id>/.system_generated/logs/transcript.jsonl
 *    - 解析 PLANNER_RESPONSE 用量、时间与模型
 *    - 追踪 invoke_subagent / swarm 工具调用产出，自动识别「主 / 子1 / 蜂1」角色与会话归属树
 *    - 提取会话首条用户请求摘要与关联工作目录名作为项目/会话排行标题
 * 3. 本地官方定价与汇率缓存：
 *    - ~/.gemini/antigravity{,-ide}/pricing_catalog.json
 *    - ~/.gemini/antigravity{,-ide}/exchange_rate_cache.json
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentRoleType,
  CallHistoryEntry,
  CompanionGrowthSnapshot,
  StatsWindowKey,
  TrendPoint,
  UsageRankRow,
  UsageStatsSnapshot,
} from "../src/shared/protocol";
import { APP_DATA_DIR } from "./config";
import { computeCompanionGrowth } from "./growth";

const CALL_HISTORY_PATH = path.join(APP_DATA_DIR, "call-history.json");
const TRANSCRIPT_CACHE_PATH = path.join(APP_DATA_DIR, "transcript-cache.json");
const CACHE_VERSION = 4;
const MAX_STORED_HOOK_CALLS = 500;

/** 单模型百万 Token 定价（USD / 1M tokens） */
export interface ModelPricing {
  input: number;
  output: number;
  cacheRead: number;
}

/** 单个 transcript 文件的增量缓存结构 */
interface CachedTranscriptFile {
  mtimeMs: number;
  size: number;
  conversationId: string;
  project: string;
  sessionTitle: string;
  /** 本会话直接拉起的子代理 conversationId 列表（按拉起顺序） */
  spawnedSubIds: string[];
  /** 本会话直接拉起的蜂群成员 conversationId 列表（按拉起顺序） */
  spawnedSwarmIds: string[];
  /** 是否从首条消息特征识别为蜂群/子代理会话 */
  inferredSelfRole: AgentRoleType;
  /** 用户主动发言轮次（USER_INPUT 行数） */
  userTurns?: number;
  /** 模型触发的通用工具步骤数（GENERIC + MODEL 行数） */
  toolSteps?: number;
  /** 终端命令执行步骤数（含 exit_code 字段的记录数） */
  commandSteps?: number;
  /** 文件写入/编辑步骤数（用于识别工程编码倾向） */
  editSteps?: number;
  entries: Array<{
    stepIndex: number;
    timestamp: number;
    model: string;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    durationMs: number | null;
    tokensPerSec: number | null;
  }>;
}

/** 磁盘缓存结构 */
interface DiskTranscriptCache {
  version: number;
  files: Record<string, CachedTranscriptFile>;
}

/** 单行 transcript.jsonl 结构 */
interface RawTranscriptLine {
  step_index?: number;
  source?: string;
  type?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  created_at?: string;
  content?: string;
}

/** 角色解析结果 */
interface ConversationRoleInfo {
  role: AgentRoleType;
  label: string;
  rootId: string;
  project: string;
  title: string;
}

/**
 * 将时间戳格式化为本地日期键（YYYY-MM-DD）。
 * @param ms 毫秒时间戳
 * @returns 日期字符串
 */
export function formatDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 将时间戳格式化为本地小时键（YYYY-MM-DD HH:00）。
 * @param ms 毫秒时间戳
 * @returns 小时键
 */
export function formatHourKey(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  return `${formatDayKey(ms)} ${hh}:00`;
}

/**
 * 拆解模型字符串为基础模型名与思考强度标签（如 gemini-4-neon-high -> gemini-4-neon + high）。
 * @param rawModel 原始模型名
 * @returns 基础名称与思考强度标签
 */
export function splitModelAndEffort(rawModel: string): { base: string; effort: string | null } {
  const cleaned = (rawModel || "").trim();
  if (!cleaned) return { base: "未知模型", effort: null };
  const suffixMatch = cleaned.match(/^(.*?)[-_ ](low|medium|high|xhigh|max|minimal)$/i);
  if (suffixMatch && suffixMatch[1]) {
    return { base: suffixMatch[1].trim(), effort: suffixMatch[2].toLowerCase() };
  }
  const parenMatch = cleaned.match(/^(.*?)\s*\((low|medium|high|xhigh|max)\)\s*$/i);
  if (parenMatch && parenMatch[1]) {
    return { base: parenMatch[1].trim(), effort: parenMatch[2].toLowerCase() };
  }
  return { base: cleaned, effort: null };
}

/**
 * 计算缓存命中率（保留 1 位小数）。
 * @param inputTokens 非缓存新输入 Token
 * @param cacheReadTokens 缓存读取 Token
 * @returns 命中百分比（0~100）
 */
export function calcCacheHitRate(inputTokens: number, cacheReadTokens: number): number {
  const denom = inputTokens + cacheReadTokens;
  if (denom <= 0) return 0;
  return Math.round((cacheReadTokens / denom) * 1000) / 10;
}

/** 今日真实用量聚合结果（与「用量统计 → 今天」严格同源） */
export interface TodayUsageTotals {
  date: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  calls: number;
}

/**
 * 按本地今日 00:00 边界汇总已去重调用记录的真实 Token 与调用次数。
 * @param entries 已按 conversationId:stepIndex 去重的调用记录列表
 * @param nowMs 可选参考时间戳（默认 Date.now()）
 * @returns 今日日期键与真实 Token / 调用次数汇总
 */
export function computeTodayTotalsFromEntries(
  entries: ReadonlyArray<{
    timestamp: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
  }>,
  nowMs = Date.now(),
): TodayUsageTotals {
  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const startMs = todayStart.getTime();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let calls = 0;
  for (const entry of entries) {
    if (entry.timestamp < startMs) continue;
    inputTokens += entry.inputTokens;
    cacheReadTokens += entry.cacheReadTokens;
    outputTokens += entry.outputTokens;
    calls += 1;
  }
  return {
    date: formatDayKey(nowMs),
    inputTokens,
    cacheReadTokens,
    outputTokens,
    calls,
  };
}

/**
 * 从本机官方 pricing_catalog.json 加载模型百万 Token 定价表。
 * @returns 模型 ID（小写）到 ModelPricing 的映射表
 */
export function loadLocalPricingCatalog(): Map<string, ModelPricing> {
  const map = new Map<string, ModelPricing>();
  const home = os.homedir();
  const candidates = [
    path.join(home, ".gemini", "antigravity", "pricing_catalog.json"),
    path.join(home, ".gemini", "antigravity-ide", "pricing_catalog.json"),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return map;

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<
      string,
      { models?: Record<string, { cost?: { input?: number; output?: number; cache_read?: number } }> }
    >;
    for (const provider of Object.values(raw)) {
      if (!provider || typeof provider !== "object" || !provider.models) continue;
      for (const [modelId, spec] of Object.entries(provider.models)) {
        const c = spec?.cost;
        if (!c || typeof c.input !== "number" || typeof c.output !== "number") continue;
        const pricing: ModelPricing = {
          input: c.input,
          output: c.output,
          cacheRead: typeof c.cache_read === "number" ? c.cache_read : c.input * 0.1,
        };
        const lower = modelId.toLowerCase();
        map.set(lower, pricing);
        // 同时注册去前缀短名（如 google/gemini-4-neon -> gemini-4-neon）
        const shortName = lower.includes("/") ? lower.split("/").pop()! : lower;
        if (!map.has(shortName)) {
          map.set(shortName, pricing);
        }
      }
    }
  } catch {
    // 定价表解析异常时保持空映射，不伪造费用
  }
  return map;
}

/**
 * 从本机 exchange_rate_cache.json 读取美元兑人民币汇率。
 * @returns 汇率数值，无文件时返回 null
 */
export function loadLocalExchangeRate(): number | null {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".gemini", "antigravity", "exchange_rate_cache.json"),
    path.join(home, ".gemini", "antigravity-ide", "exchange_rate_cache.json"),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { usdToCny?: number };
    return typeof raw.usdToCny === "number" && raw.usdToCny > 0 ? raw.usdToCny : null;
  } catch {
    return null;
  }
}

/** 模型名到定价查找结果的内存缓存（避免 4000+ 定价表反复线性扫描导致 O(N*M) 阻塞） */
const resolvedPricingMemo = new WeakMap<Map<string, ModelPricing>, Map<string, ModelPricing | null>>();

/**
 * 根据模型名与本地定价表估算单次调用的美元费用（带每模型结果记忆化，O(1) 命中）。
 * @param rawModel 模型名（可带思考强度后缀）
 * @param inputTokens 新输入 Token
 * @param cacheReadTokens 缓存读取 Token
 * @param outputTokens 输出 Token
 * @param pricingMap 本地定价表
 * @returns 估算美元费用；查不到定价时返回 null
 */
export function estimateCallCostUsd(
  rawModel: string,
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  pricingMap: Map<string, ModelPricing>,
): number | null {
  if (pricingMap.size === 0 || !rawModel) return null;

  let cache = resolvedPricingMemo.get(pricingMap);
  if (!cache) {
    cache = new Map<string, ModelPricing | null>();
    resolvedPricingMemo.set(pricingMap, cache);
  }

  let pricing: ModelPricing | null | undefined = cache.get(rawModel);
  if (pricing === undefined) {
    const base = splitModelAndEffort(rawModel).base.toLowerCase();
    let found = pricingMap.get(base);
    if (!found) {
      const normalized = base.replace(/[\s_]+/g, "-");
      found = pricingMap.get(normalized);
      if (!found && normalized && normalized !== "未知模型") {
        for (const [key, val] of pricingMap.entries()) {
          if (
            normalized === key ||
            normalized.startsWith(`${key}-`) ||
            key.startsWith(`${normalized}-`)
          ) {
            found = val;
            break;
          }
        }
      }
    }
    pricing = found ?? null;
    cache.set(rawModel, pricing);
  }

  if (!pricing) return null;
  const usd =
    (inputTokens * pricing.input +
      cacheReadTokens * pricing.cacheRead +
      outputTokens * pricing.output) /
    1_000_000;
  return Math.round(usd * 100_000) / 100_000;
}

/**
 * 从对话文本中提取项目工作目录名（线性扫描，无回溯风险）。
 * @param text 对话首段或工具路径文本
 * @returns 提取的项目名，无匹配时返回空串
 */
function extractProjectFromText(text: string): string {
  const sample = text.length > 600 ? text.slice(0, 600) : text;
  const m = sample.match(/\/(?:Users|home)\/[^\s"'`<>()]+/);
  if (!m) return "";
  const parts = m[0].split("/").filter(Boolean);
  // 跳过 Users/<user> 以及 .gemini/brain 等内部目录
  for (let i = parts.length - 1; i >= 2; i--) {
    const seg = parts[i];
    if (
      seg.startsWith(".") ||
      seg === "brain" ||
      seg === "logs" ||
      seg.includes(".")
    ) {
      continue;
    }
    return seg;
  }
  return "";
}

/**
 * 清洗首条用户输入，生成精简会话标题。
 * @param content USER_INPUT 原始 content
 * @returns 会话标题
 */
function extractSessionTitle(content: string): string {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const raw = (match ? match[1] : content).replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return raw.length > 36 ? `${raw.slice(0, 35)}…` : raw;
}

/**
 * 枚举本机官方文档目录下的所有 transcript.jsonl 文件。
 * @returns 文件列表
 */
function discoverTranscriptFiles(): Array<{
  filePath: string;
  conversationId: string;
  mtimeMs: number;
  size: number;
}> {
  const home = os.homedir();
  const brainRoots = [
    path.join(home, ".gemini", "antigravity", "brain"),
    path.join(home, ".gemini", "antigravity-ide", "brain"),
    path.join(home, ".gemini", "antigravity-cli", "brain"),
  ];
  const seen = new Set<string>();
  const results: Array<{ filePath: string; conversationId: string; mtimeMs: number; size: number }> = [];

  for (const root of brainRoots) {
    if (!fs.existsSync(root)) continue;
    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirs) {
      if (!dirent.isDirectory()) continue;
      const transcriptPath = path.join(
        root,
        dirent.name,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      if (seen.has(transcriptPath)) continue;
      try {
        const st = fs.statSync(transcriptPath);
        if (!st.isFile() || st.size === 0) continue;
        seen.add(transcriptPath);
        results.push({
          filePath: transcriptPath,
          conversationId: dirent.name,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      } catch {
        // 跳过
      }
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

/**
 * 异步枚举本机官方文档目录下的所有 transcript.jsonl 文件，避免阻塞 Electron 主进程事件循环。
 * @returns Promise<文件列表>
 */
async function discoverTranscriptFilesAsync(): Promise<
  Array<{
    filePath: string;
    conversationId: string;
    mtimeMs: number;
    size: number;
  }>
> {
  const home = os.homedir();
  const brainRoots = [
    path.join(home, ".gemini", "antigravity", "brain"),
    path.join(home, ".gemini", "antigravity-ide", "brain"),
    path.join(home, ".gemini", "antigravity-cli", "brain"),
  ];
  const seen = new Set<string>();
  const results: Array<{ filePath: string; conversationId: string; mtimeMs: number; size: number }> = [];

  for (const root of brainRoots) {
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirs) {
      if (!dirent.isDirectory()) continue;
      const transcriptPath = path.join(
        root,
        dirent.name,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      if (seen.has(transcriptPath)) continue;
      try {
        const st = await fs.promises.stat(transcriptPath);
        if (!st.isFile() || st.size === 0) continue;
        seen.add(transcriptPath);
        results.push({
          filePath: transcriptPath,
          conversationId: dirent.name,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      } catch {
        // 跳过不存在或权限受限项
      }
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

/**
 * 线性流式解析 transcript.jsonl 文本内容：不构建全量 parsedSteps[] 数组，
 * 在 JSON.parse 前预过滤无关大行（如巨型工具输出），大幅降低 CPU 与 V8 GC 压力。
 * @param content transcript.jsonl 完整文本
 * @param conversationId 会话 UUID
 * @param mtimeMs 修改时间
 * @param size 文件字节数
 * @returns 紧凑缓存对象
 */
function parseTranscriptContent(
  content: string,
  conversationId: string,
  mtimeMs: number,
  size: number,
): CachedTranscriptFile {
  let sessionTitle = "";
  let project = "";
  let inferredSelfRole: AgentRoleType = "main";
  const spawnedSubIds: string[] = [];
  const spawnedSwarmIds: string[] = [];
  const entries: CachedTranscriptFile["entries"] = [];
  let userTurns = 0;
  let toolSteps = 0;
  let commandSteps = 0;
  let editSteps = 0;

  let lineIndex = 0;
  let pendingPlanner: { entry: CachedTranscriptFile["entries"][number]; tsParsed: number } | null = null;
  let start = 0;
  const len = content.length;

  while (start < len) {
    let end = content.indexOf("\n", start);
    if (end === -1) end = len;
    const rawLine =
      end > start && content.charCodeAt(end - 1) === 13
        ? content.slice(start, end - 1)
        : content.slice(start, end);
    start = end + 1;

    const line = rawLine.trim();
    if (!line) continue;

    // 若上一条有效记录为 PLANNER_RESPONSE，尝试用当前 MODEL 记录的 created_at 轻量回填耗时与均速（零 JSON.parse）
    if (pendingPlanner) {
      if (line.includes('"MODEL"') && /"source"\s*:\s*"MODEL"/.test(line)) {
        const tsMatch = line.match(/"created_at"\s*:\s*"([^"]+)"/);
        if (tsMatch && tsMatch[1]) {
          const nextTs = Date.parse(tsMatch[1]);
          if (Number.isFinite(nextTs)) {
            const delta = nextTs - pendingPlanner.tsParsed;
            if (delta >= 500 && delta <= 300_000) {
              pendingPlanner.entry.durationMs = delta;
              if (pendingPlanner.entry.outputTokens > 0) {
                pendingPlanner.entry.tokensPerSec =
                  Math.round((pendingPlanner.entry.outputTokens / (delta / 1000)) * 10) / 10;
              }
            }
          }
        }
      }
      pendingPlanner = null;
    }

    const currentStepIdx = lineIndex;
    lineIndex += 1;

    // 轻量行为特征计数（纯关键字扫描，同时兼容 Antigravity App 的 GENERIC 与 IDE 的具名工具类型，零额外 JSON.parse 开销）
    const isUserInput = line.includes('"USER_INPUT"');
    if (isUserInput) userTurns += 1;
    const isGenericModel = line.includes('"GENERIC"') && line.includes('"MODEL"');
    const isIdeEdit =
      line.includes('"CODE_ACTION"') ||
      line.includes('"WRITE_TO_FILE"') ||
      line.includes('"REPLACE_FILE_CONTENT"');
    const isIdeCommand = line.includes('"RUN_COMMAND"') || line.includes('"COMMAND_STATUS"');
    const isIdeReadOrSearch =
      line.includes('"VIEW_FILE"') ||
      line.includes('"GREP_SEARCH"') ||
      line.includes('"LIST_DIRECTORY"') ||
      line.includes('"FIND_BY_NAME"');

    if (isGenericModel || isIdeEdit || isIdeCommand || isIdeReadOrSearch) {
      toolSteps += 1;
      if (isIdeCommand || (isGenericModel && line.includes('"exit_code"'))) {
        commandSteps += 1;
      } else if (
        isIdeEdit ||
        (isGenericModel &&
          (line.includes("replacement in ") ||
            line.includes("Applied ") ||
            line.includes("Created file") ||
            line.includes("edit_file") ||
            line.includes("write_file")))
      ) {
        editSteps += 1;
      }
    }

    // 快速关键字预过滤：跳过对统计、标题、项目名与父子关系均无贡献的大体积行
    const isPlanner = line.includes('"PLANNER_RESPONSE"');
    const mayNeedTitle = !sessionTitle && isUserInput;
    const mayNeedProject = !project && (line.includes("/Users/") || line.includes("/home/"));
    const hasChildRef = line.includes("conversationId");
    if (!isPlanner && !mayNeedTitle && !mayNeedProject && !hasChildRef) {
      continue;
    }

    let rec: RawTranscriptLine;
    try {
      rec = JSON.parse(line) as RawTranscriptLine;
    } catch {
      // 跳过截断行
      continue;
    }

    const contentStr = typeof rec.content === "string" ? rec.content : "";

    // 提取首条用户请求作为标题，并识别是否属于蜂群/子代理视角
    if (!sessionTitle && rec.type === "USER_INPUT" && contentStr) {
      sessionTitle = extractSessionTitle(contentStr);
      if (/\b(?:swarm_board|@coordinator|swarm worker|蜂群)\b/i.test(contentStr)) {
        inferredSelfRole = "swarm";
      } else if (/subagent|Parent Conversation/i.test(contentStr)) {
        inferredSelfRole = "sub";
      }
    }

    // 尝试提取项目文件夹名
    if (!project && contentStr) {
      const p = extractProjectFromText(contentStr);
      if (p) project = p;
    }

    // 解析拉起的子代理或蜂群成员 conversationId
    if (contentStr && contentStr.includes("conversationId")) {
      const idMatches = contentStr.matchAll(/"conversationId"\s*:\s*"([a-f0-9-]{16,})"/gi);
      const isSwarmSpawn = /swarm|worker/i.test(contentStr) && !contentStr.includes("Created the following subagent");
      for (const m of idMatches) {
        const childId = m[1];
        if (!childId || childId === conversationId) continue;
        if (isSwarmSpawn) {
          if (!spawnedSwarmIds.includes(childId)) spawnedSwarmIds.push(childId);
        } else if (contentStr.includes("Created the following subagent")) {
          if (!spawnedSubIds.includes(childId)) spawnedSubIds.push(childId);
        }
      }
    }

    if (rec.type !== "PLANNER_RESPONSE") continue;
    const inputTokens = typeof rec.input_tokens === "number" ? rec.input_tokens : 0;
    const cacheReadTokens = typeof rec.cache_read_tokens === "number" ? rec.cache_read_tokens : 0;
    const outputTokens = typeof rec.output_tokens === "number" ? rec.output_tokens : 0;
    const tsParsed = rec.created_at ? Date.parse(rec.created_at) : NaN;
    const timestamp = Number.isFinite(tsParsed) ? tsParsed : mtimeMs;
    const stepIndex = typeof rec.step_index === "number" ? rec.step_index : currentStepIdx;

    const entry: CachedTranscriptFile["entries"][number] = {
      stepIndex,
      timestamp,
      model: rec.model || "未知模型",
      inputTokens,
      cacheReadTokens,
      outputTokens,
      durationMs: null,
      tokensPerSec: null,
    };
    entries.push(entry);
    if (Number.isFinite(tsParsed)) {
      pendingPlanner = { entry, tsParsed };
    }
  }

  return {
    mtimeMs,
    size,
    conversationId,
    project: project || "Antigravity",
    sessionTitle: sessionTitle || conversationId.slice(0, 8),
    spawnedSubIds,
    spawnedSwarmIds,
    inferredSelfRole,
    userTurns,
    toolSteps,
    commandSteps,
    editSteps,
    entries,
  };
}

/**
 * 异步解析单个 transcript.jsonl（使用 fs.promises.readFile，绝不阻塞主进程）。
 * @param filePath transcript 绝对路径
 * @param conversationId 会话 UUID
 * @param mtimeMs 修改时间
 * @param size 文件字节数
 * @returns Promise<紧凑缓存对象>
 */
export async function parseTranscriptEntriesAsync(
  filePath: string,
  conversationId: string,
  mtimeMs: number,
  size: number,
): Promise<CachedTranscriptFile> {
  const content = await fs.promises.readFile(filePath, "utf8");
  return parseTranscriptContent(content, conversationId, mtimeMs, size);
}

/**
 * 解析单个 transcript.jsonl：抽取调用明细、项目线索、标题及拉起的子代理/蜂群关系（同步版本，供单测调用）。
 * @param filePath transcript 绝对路径
 * @param conversationId 会话 UUID
 * @param mtimeMs 修改时间
 * @param size 文件字节数
 * @returns 紧凑缓存对象
 */
export function parseTranscriptEntries(
  filePath: string,
  conversationId: string,
  mtimeMs: number,
  size: number,
): CachedTranscriptFile {
  const content = fs.readFileSync(filePath, "utf8");
  return parseTranscriptContent(content, conversationId, mtimeMs, size);
}

/** 调用历史与多维统计聚合服务 */
export class StatsStore {
  private hookCalls: CallHistoryEntry[] = [];
  private cache: DiskTranscriptCache = { version: CACHE_VERSION, files: {} };
  private pricingMap: Map<string, ModelPricing>;
  private usdToCny: number | null;
  private lastScannedFiles = 0;
  private lastReusedFiles = 0;
  private lastScanAt = 0;
  /** 合并结果内存缓存（脏标志失效时才重建，避免每次读取 O(N) 重算全部历史） */
  private mergedMemo: {
    entries: CallHistoryEntry[];
    roleMap: Map<string, ConversationRoleInfo>;
  } | null = null;
  private roleMapMemo: Map<string, ConversationRoleInfo> | null = null;
  private growthMemo: CompanionGrowthSnapshot | null = null;
  private cacheSaveTimer: NodeJS.Timeout | null = null;
  private cacheDirty = false;
  private hookCallsSaveTimer: NodeJS.Timeout | null = null;
  private hookCallsDirty = false;
  private isScanning = false;
  private isScanningSpecific = false;

  /**
   * 构造统计存储并加载缓存与本地定价表。
   */
  constructor() {
    this.pricingMap = loadLocalPricingCatalog();
    this.usdToCny = loadLocalExchangeRate();
    this.loadHookCalls();
    this.loadTranscriptCache();
  }

  /**
   * 记录一条 Hook 实时采集的模型调用记录（自动计算费用并落盘）。
   * @param entry 单次调用记录
   * @returns 无返回值
   */
  recordHookCall(entry: CallHistoryEntry): void {
    const costUsd =
      entry.costUsd ??
      estimateCallCostUsd(
        entry.model,
        entry.inputTokens,
        entry.cacheReadTokens,
        entry.outputTokens,
        this.pricingMap,
      );
    const enriched: CallHistoryEntry = { ...entry, costUsd };

    const idx = this.hookCalls.findIndex((c) => c.id === enriched.id);
    if (idx !== -1) {
      this.hookCalls[idx] = enriched;
    } else {
      this.hookCalls.unshift(enriched);
    }
    this.hookCalls.sort((a, b) => b.timestamp - a.timestamp);
    if (this.hookCalls.length > MAX_STORED_HOOK_CALLS) {
      this.hookCalls.length = MAX_STORED_HOOK_CALLS;
    }
    this.mergedMemo = null;
    this.roleMapMemo = null;
    this.growthMemo = null;
    this.scheduleSaveHookCalls();
  }

  /**
   * 仅检查并增量刷新指定的一组活跃 transcript 路径（毫秒级非阻塞，用于高频定时同步）。
   * @param filePaths 需要检查的 transcript.jsonl 路径列表
   * @returns 是否有文件发生变动
   */
  async scanSpecificFilesAsync(filePaths: string[]): Promise<boolean> {
    if (filePaths.length === 0 || this.isScanningSpecific) return false;
    this.isScanningSpecific = true;
    let changed = false;
    try {
      for (const filePath of filePaths) {
        if (!filePath) continue;
        try {
          const st = await fs.promises.stat(filePath);
          if (!st.isFile() || st.size === 0) continue;
          const existing = this.cache.files[filePath];
          if (existing && existing.mtimeMs === st.mtimeMs && existing.size === st.size) {
            continue;
          }
          const match = filePath.match(/brain\/([^/]+)\/\.system_generated/);
          const convId = match ? match[1] : path.basename(path.dirname(filePath));
          this.cache.files[filePath] = await parseTranscriptEntriesAsync(
            filePath,
            convId,
            st.mtimeMs,
            st.size,
          );
          changed = true;
        } catch {
          // 忽略瞬时不存在或读写冲突
        }
      }
      if (changed) {
        this.mergedMemo = null;
        this.roleMapMemo = null;
        this.growthMemo = null;
        this.lastScanAt = Date.now();
        this.scheduleSaveTranscriptCache();
      }
      return changed;
    } finally {
      this.isScanningSpecific = false;
    }
  }

  /**
   * 异步增量（或全量）扫描本地 transcript.jsonl，分片让出事件循环，绝不卡死 Electron 主进程。
   * @param forceFull 是否忽略缓存全量重扫
   * @returns 扫描与复用统计
   */
  async scanTranscriptsAsync(
    forceFull = false,
  ): Promise<{ scannedFiles: number; reusedFiles: number }> {
    if (this.isScanning && !forceFull) {
      return { scannedFiles: this.lastScannedFiles, reusedFiles: this.lastReusedFiles };
    }
    this.isScanning = true;
    try {
      if (forceFull) {
        this.pricingMap = loadLocalPricingCatalog();
        this.usdToCny = loadLocalExchangeRate();
      }
      const discovered = await discoverTranscriptFilesAsync();
      const nextFiles: Record<string, CachedTranscriptFile> = {};
      let scannedFiles = 0;
      let reusedFiles = 0;

      for (let i = 0; i < discovered.length; i++) {
        const item = discovered[i];
        const existing = !forceFull ? this.cache.files[item.filePath] : undefined;
        if (existing && existing.mtimeMs === item.mtimeMs && existing.size === item.size) {
          nextFiles[item.filePath] = existing;
          reusedFiles += 1;
        } else {
          try {
            nextFiles[item.filePath] = await parseTranscriptEntriesAsync(
              item.filePath,
              item.conversationId,
              item.mtimeMs,
              item.size,
            );
            scannedFiles += 1;
          } catch {
            // 跳过瞬时读写冲突文件
          }
          // 每解析 4 个文件让出一次事件循环，保证主界面点击与切换零卡顿
          if (scannedFiles % 4 === 0) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
      }

      this.cache = { version: CACHE_VERSION, files: nextFiles };
      this.lastScannedFiles = scannedFiles;
      this.lastReusedFiles = reusedFiles;
      this.lastScanAt = Date.now();
      if (scannedFiles > 0 || forceFull) {
        this.mergedMemo = null;
        this.roleMapMemo = null;
        this.growthMemo = null;
        this.scheduleSaveTranscriptCache();
      }
      return { scannedFiles, reusedFiles };
    } finally {
      this.isScanning = false;
    }
  }

  /**
   * 扫描全部本地 transcript.jsonl（保留同步接口供单测调用）。
   * @param forceFull 是否强制忽略缓存全量重扫
   * @returns 扫描与复用统计
   */
  scanTranscripts(forceFull = false): { scannedFiles: number; reusedFiles: number } {
    if (forceFull) {
      this.pricingMap = loadLocalPricingCatalog();
      this.usdToCny = loadLocalExchangeRate();
    }
    const discovered = discoverTranscriptFiles();
    const nextFiles: Record<string, CachedTranscriptFile> = {};
    let scannedFiles = 0;
    let reusedFiles = 0;

    for (const item of discovered) {
      const existing = !forceFull ? this.cache.files[item.filePath] : undefined;
      if (existing && existing.mtimeMs === item.mtimeMs && existing.size === item.size) {
        nextFiles[item.filePath] = existing;
        reusedFiles += 1;
      } else {
        try {
          nextFiles[item.filePath] = parseTranscriptEntries(
            item.filePath,
            item.conversationId,
            item.mtimeMs,
            item.size,
          );
          scannedFiles += 1;
        } catch {
          // 跳过瞬时读写冲突文件
        }
      }
    }

    this.cache = { version: CACHE_VERSION, files: nextFiles };
    this.lastScannedFiles = scannedFiles;
    this.lastReusedFiles = reusedFiles;
    this.lastScanAt = Date.now();
    if (scannedFiles > 0 || forceFull) {
      this.mergedMemo = null;
      this.roleMapMemo = null;
      this.growthMemo = null;
      this.scheduleSaveTranscriptCache();
    }
    return { scannedFiles, reusedFiles };
  }

  /**
   * 基于所有会话的父子引用构建「主 / 子1 / 子2 / 蜂1 / 蜂2」角色映射表。
   * @returns conversationId -> 角色与归属信息
   */
  private buildRoleMap(): Map<string, ConversationRoleInfo> {
    const roleMap = new Map<string, ConversationRoleInfo>();
    const files = Object.values(this.cache.files);

    // 先建立每个会话的基础元数据
    for (const f of files) {
      const existing = roleMap.get(f.conversationId);
      if (!existing) {
        const selfRole = f.inferredSelfRole;
        roleMap.set(f.conversationId, {
          role: selfRole,
          label: selfRole === "swarm" ? "蜂1" : selfRole === "sub" ? "子1" : "主",
          rootId: f.conversationId,
          project: f.project || "Antigravity",
          title: f.sessionTitle || f.conversationId.slice(0, 8),
        });
      }
    }

    // 根据父会话记录的 spawnedSubIds / spawnedSwarmIds 精确标注 子1/子2 与 蜂1/蜂2
    for (const parent of files) {
      parent.spawnedSubIds.forEach((childId, idx) => {
        const cur = roleMap.get(childId);
        roleMap.set(childId, {
          role: "sub",
          label: `子${idx + 1}`,
          rootId: parent.conversationId,
          project: cur?.project && cur.project !== "Antigravity" ? cur.project : parent.project,
          title: cur?.title || `子代理 #${idx + 1}`,
        });
      });
      parent.spawnedSwarmIds.forEach((childId, idx) => {
        const cur = roleMap.get(childId);
        roleMap.set(childId, {
          role: "swarm",
          label: `蜂${idx + 1}`,
          rootId: parent.conversationId,
          project: cur?.project && cur.project !== "Antigravity" ? cur.project : parent.project,
          title: cur?.title || `蜂群成员 #${idx + 1}`,
        });
      });
    }

    return roleMap;
  }

  /**
   * 查询单个会话的真实标题与 主 / 子 / 蜂 角色元数据（带内存缓存，O(1) 命中）。
   * @param conversationId 会话 UUID
   * @returns 角色与标题元数据；无日志记录时返回 null
   */
  getSessionMeta(conversationId: string): ConversationRoleInfo | null {
    if (!conversationId) return null;
    if (!this.roleMapMemo) {
      this.roleMapMemo = this.mergedMemo?.roleMap ?? this.buildRoleMap();
    }
    return this.roleMapMemo.get(conversationId) ?? null;
  }

  /**
   * 合并全部 transcript 历史记录与 Hook 实时记录，并注入角色/项目/费用信息。
   * @returns 合并后的完整记录列表（按时间倒序）
   */
  private collectMergedEntries(): {
    entries: CallHistoryEntry[];
    roleMap: Map<string, ConversationRoleInfo>;
  } {
    if (this.mergedMemo) {
      return this.mergedMemo;
    }
    const roleMap = this.buildRoleMap();
    const byKey = new Map<string, CallHistoryEntry>();

    for (const file of Object.values(this.cache.files)) {
      const info = roleMap.get(file.conversationId) ?? {
        role: "main" as AgentRoleType,
        label: "主",
        rootId: file.conversationId,
        project: file.project || "Antigravity",
        title: file.sessionTitle || file.conversationId.slice(0, 8),
      };
      for (const e of file.entries) {
        const key = `${file.conversationId}:${e.stepIndex}`;
        byKey.set(key, {
          id: key,
          conversationId: file.conversationId,
          rootConversationId: info.rootId,
          stepIndex: e.stepIndex,
          agentRole: info.role,
          agentLabel: info.label,
          project: info.project,
          timestamp: e.timestamp,
          model: e.model,
          inputTokens: e.inputTokens,
          cacheReadTokens: e.cacheReadTokens,
          outputTokens: e.outputTokens,
          cacheHitRate: calcCacheHitRate(e.inputTokens, e.cacheReadTokens),
          firstResponseMs: null,
          durationMs: e.durationMs,
          tokensPerSec: e.tokensPerSec,
          costUsd: estimateCallCostUsd(
            e.model,
            e.inputTokens,
            e.cacheReadTokens,
            e.outputTokens,
            this.pricingMap,
          ),
          source: "transcript",
        });
      }
    }

    for (const h of this.hookCalls) {
      const info = roleMap.get(h.conversationId);
      const costUsd =
        h.costUsd ??
        estimateCallCostUsd(
          h.model,
          h.inputTokens,
          h.cacheReadTokens,
          h.outputTokens,
          this.pricingMap,
        );
      byKey.set(h.id, {
        ...h,
        rootConversationId: info?.rootId ?? h.rootConversationId ?? h.conversationId,
        agentRole: info?.role ?? h.agentRole ?? "main",
        agentLabel: info?.label ?? h.agentLabel ?? "主",
        project: info?.project && info.project !== "Antigravity" ? info.project : h.project || "Antigravity",
        stepIndex: typeof h.stepIndex === "number" ? h.stepIndex : 0,
        costUsd,
      });
    }

    const entries = Array.from(byKey.values());
    entries.sort((a, b) => b.timestamp - a.timestamp);
    this.mergedMemo = { entries, roleMap };
    return this.mergedMemo;
  }

  /**
   * 汇总全量历史日志与近 7 天活跃窗口，计算伴侣成长等级（全量累计）与周度习惯称号（近 7 天）。
   * @returns CompanionGrowthSnapshot
   */
  getGrowthSnapshot(): CompanionGrowthSnapshot {
    if (this.growthMemo) return this.growthMemo;
    const { entries } = this.collectMergedEntries();
    const cutoff7d = Date.now() - 7 * 24 * 60 * 60 * 1000;

    let allOut = 0;
    let allIn = 0;
    let allCache = 0;
    let allSwarm = 0;
    const allProjects = new Set<string>();

    let recOut = 0;
    let recIn = 0;
    let recCache = 0;
    let recSwarm = 0;
    let recCalls = 0;
    const recProjects = new Set<string>();

    for (const e of entries) {
      allOut += e.outputTokens;
      allIn += e.inputTokens;
      allCache += e.cacheReadTokens;
      const isSwarmOrSub = e.agentRole === "swarm" || e.agentRole === "sub";
      if (isSwarmOrSub) allSwarm += 1;
      if (e.project && e.project !== "Antigravity") allProjects.add(e.project);

      if (e.timestamp >= cutoff7d) {
        recCalls += 1;
        recOut += e.outputTokens;
        recIn += e.inputTokens;
        recCache += e.cacheReadTokens;
        if (isSwarmOrSub) recSwarm += 1;
        if (e.project && e.project !== "Antigravity") recProjects.add(e.project);
      }
    }

    let allUserTurns = 0;
    let allToolSteps = 0;
    let allCommandSteps = 0;
    let allEditSteps = 0;

    let recUserTurns = 0;
    let recToolSteps = 0;
    let recCommandSteps = 0;
    let recEditSteps = 0;

    for (const f of Object.values(this.cache.files)) {
      const fUsers = f.userTurns ?? 0;
      const fTools = f.toolSteps ?? 0;
      const fCmds = f.commandSteps ?? 0;
      const fEdits = f.editSteps ?? 0;
      allUserTurns += fUsers;
      allToolSteps += fTools;
      allCommandSteps += fCmds;
      allEditSteps += fEdits;

      if (f.mtimeMs >= cutoff7d) {
        const totalInFile = f.entries.length;
        if (totalInFile > 0) {
          let recentInFile = 0;
          for (const e of f.entries) {
            if (e.timestamp >= cutoff7d) recentInFile += 1;
          }
          if (recentInFile > 0) {
            const ratio = recentInFile / totalInFile;
            recUserTurns += Math.round(fUsers * ratio);
            recToolSteps += Math.round(fTools * ratio);
            recCommandSteps += Math.round(fCmds * ratio);
            recEditSteps += Math.round(fEdits * ratio);
          }
        }
      }
    }

    this.growthMemo = computeCompanionGrowth({
      allTime: {
        totalOutputTokens: allOut,
        totalInputTokens: allIn,
        totalCacheReadTokens: allCache,
        totalCalls: entries.length,
        swarmOrSubCalls: allSwarm,
        userTurns: allUserTurns,
        toolSteps: allToolSteps,
        commandSteps: allCommandSteps,
        editSteps: allEditSteps,
        distinctProjects: allProjects.size,
      },
      recent7d: {
        totalOutputTokens: recOut,
        totalInputTokens: recIn,
        totalCacheReadTokens: recCache,
        totalCalls: recCalls,
        swarmOrSubCalls: recSwarm,
        userTurns: recUserTurns,
        toolSteps: recToolSteps,
        commandSteps: recCommandSteps,
        editSteps: recEditSteps,
        distinctProjects: recProjects.size,
      },
    });
    return this.growthMemo;
  }

  /**
   * 获取最近 N 次调用列表（仅合并最近修改的 20 个会话 + Hook 实时记录，避免高频扫描 370 个历史文件）。
   * @param limit 条数上限
   * @returns CallHistoryEntry[]
   */
  getRecentCalls(limit: number): CallHistoryEntry[] {
    const safeLimit = Math.max(1, Math.min(500, Math.round(limit || 50)));
    if (this.mergedMemo) {
      return this.mergedMemo.entries.slice(0, safeLimit);
    }

    const roleMap = this.buildRoleMap();
    const recentFiles = Object.values(this.cache.files)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 20);
    const byKey = new Map<string, CallHistoryEntry>();

    for (const file of recentFiles) {
      const info = roleMap.get(file.conversationId) ?? {
        role: "main" as AgentRoleType,
        label: "主",
        rootId: file.conversationId,
        project: file.project || "Antigravity",
        title: file.sessionTitle || file.conversationId.slice(0, 8),
      };
      for (const e of file.entries) {
        const key = `${file.conversationId}:${e.stepIndex}`;
        byKey.set(key, {
          id: key,
          conversationId: file.conversationId,
          rootConversationId: info.rootId,
          stepIndex: e.stepIndex,
          agentRole: info.role,
          agentLabel: info.label,
          project: info.project,
          timestamp: e.timestamp,
          model: e.model,
          inputTokens: e.inputTokens,
          cacheReadTokens: e.cacheReadTokens,
          outputTokens: e.outputTokens,
          cacheHitRate: calcCacheHitRate(e.inputTokens, e.cacheReadTokens),
          firstResponseMs: null,
          durationMs: e.durationMs,
          tokensPerSec: e.tokensPerSec,
          costUsd: estimateCallCostUsd(
            e.model,
            e.inputTokens,
            e.cacheReadTokens,
            e.outputTokens,
            this.pricingMap,
          ),
          source: "transcript",
        });
      }
    }

    for (const h of this.hookCalls) {
      const info = roleMap.get(h.conversationId);
      const costUsd =
        h.costUsd ??
        estimateCallCostUsd(
          h.model,
          h.inputTokens,
          h.cacheReadTokens,
          h.outputTokens,
          this.pricingMap,
        );
      byKey.set(h.id, {
        ...h,
        rootConversationId: info?.rootId ?? h.rootConversationId ?? h.conversationId,
        agentRole: info?.role ?? h.agentRole ?? "main",
        agentLabel: info?.label ?? h.agentLabel ?? "主",
        project:
          info?.project && info.project !== "Antigravity"
            ? info.project
            : h.project || "Antigravity",
        stepIndex: typeof h.stepIndex === "number" ? h.stepIndex : 0,
        costUsd,
      });
    }

    const list = Array.from(byKey.values());
    list.sort((a, b) => b.timestamp - a.timestamp);
    return list.slice(0, safeLimit);
  }

  /**
   * 异步按指定时间窗汇总总览、按小时/按天趋势曲线、峰值、模型/项目/会话三维度排行。
   * @param window 时间窗（today / 1d / 7d / 14d / 30d / all）
   * @param forceRescan 是否强制全量重扫
   * @returns Promise<UsageStatsSnapshot>
   */
  async buildStatsSnapshotAsync(
    window: StatsWindowKey,
    forceRescan = false,
  ): Promise<UsageStatsSnapshot> {
    if (forceRescan || this.lastScanAt === 0 || Date.now() - this.lastScanAt > 15_000) {
      await this.scanTranscriptsAsync(forceRescan);
    }
    return this.buildStatsSnapshotFromCache(window);
  }

  /**
   * 同步按指定时间窗汇总统计（保留供测试调用）。
   * @param window 时间窗
   * @param forceRescan 是否强制重扫
   * @returns UsageStatsSnapshot
   */
  buildStatsSnapshot(window: StatsWindowKey, forceRescan = false): UsageStatsSnapshot {
    this.scanTranscripts(forceRescan);
    return this.buildStatsSnapshotFromCache(window);
  }

  /**
   * 基于当前已合并缓存快速汇总今日（>= 本地 00:00）的真实 Token 与调用次数（不触盘），
   * 作为浮卡、托盘与监控概览的单一事实源，与「用量统计 → 今天」严格一致。
   * @param nowMs 可选参考时间戳（默认 Date.now()）
   * @returns 今日日期键与去重后的真实用量汇总
   */
  getTodayTotals(nowMs = Date.now()): TodayUsageTotals {
    const { entries } = this.collectMergedEntries();
    return computeTodayTotalsFromEntries(entries, nowMs);
  }

  /**
   * 基于当前内存缓存快速聚合统计快照（不触盘）。
   * @param window 时间窗
   * @returns UsageStatsSnapshot
   */
  private buildStatsSnapshotFromCache(window: StatsWindowKey): UsageStatsSnapshot {
    const { entries, roleMap } = this.collectMergedEntries();
    const now = Date.now();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    let startMs = 0;
    let granularity: "hour" | "day" = "day";
    let bucketCount = 14;

    switch (window) {
      case "today":
        startMs = todayStart.getTime();
        granularity = "hour";
        bucketCount = 24;
        break;
      case "1d":
        startMs = now - 24 * 60 * 60 * 1000;
        granularity = "hour";
        bucketCount = 25;
        break;
      case "7d":
        startMs = now - 7 * 24 * 60 * 60 * 1000;
        granularity = "day";
        bucketCount = 7;
        break;
      case "14d":
        startMs = now - 14 * 24 * 60 * 60 * 1000;
        granularity = "day";
        bucketCount = 14;
        break;
      case "30d":
        startMs = now - 30 * 24 * 60 * 60 * 1000;
        granularity = "day";
        bucketCount = 30;
        break;
      case "all":
        startMs = 0;
        granularity = "day";
        bucketCount = 30;
        break;
    }

    // 预构建趋势时间点桶
    const trendMap = new Map<string, TrendPoint>();
    const trendKeys: string[] = [];
    if (granularity === "hour") {
      const endHour = new Date(now);
      endHour.setMinutes(0, 0, 0);
      const baseStart = window === "today" ? todayStart.getTime() : endHour.getTime() - 24 * 3600_000;
      const count = window === "today" ? Math.max(1, endHour.getHours() + 1) : 25;
      for (let i = 0; i < count; i++) {
        const t = baseStart + i * 3600_000;
        const d = new Date(t);
        const k = formatHourKey(t);
        const mmdd = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
        const hhmm = `${String(d.getHours()).padStart(2, "0")}:00`;
        trendKeys.push(k);
        trendMap.set(k, {
          key: k,
          label: `${mmdd} ${hhmm}`,
          fullLabel: `${mmdd} ${hhmm}`,
          totalTokens: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          calls: 0,
        });
      }
    } else {
      for (let i = bucketCount - 1; i >= 0; i--) {
        const t = now - i * 86_400_000;
        const k = formatDayKey(t);
        const short = `${k.slice(5, 7)}/${k.slice(8, 10)}`;
        trendKeys.push(k);
        trendMap.set(k, {
          key: k,
          label: short,
          fullLabel: k,
          totalTokens: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          calls: 0,
        });
      }
    }

    type RankAcc = {
      label: string;
      subLabel?: string;
      input: number;
      cache: number;
      output: number;
      calls: number;
      costUsd: number;
      speedSum: number;
      speedCount: number;
      latencySum: number;
      latencyCount: number;
    };

    const addRank = (
      map: Map<string, RankAcc>,
      key: string,
      label: string,
      entry: CallHistoryEntry,
      subLabel?: string,
    ) => {
      let acc = map.get(key);
      if (!acc) {
        acc = {
          label,
          subLabel,
          input: 0,
          cache: 0,
          output: 0,
          calls: 0,
          costUsd: 0,
          speedSum: 0,
          speedCount: 0,
          latencySum: 0,
          latencyCount: 0,
        };
        map.set(key, acc);
      }
      acc.input += entry.inputTokens;
      acc.cache += entry.cacheReadTokens;
      acc.output += entry.outputTokens;
      acc.calls += 1;
      acc.costUsd += entry.costUsd ?? 0;
      if (entry.tokensPerSec != null && entry.tokensPerSec > 0) {
        acc.speedSum += entry.tokensPerSec;
        acc.speedCount += 1;
      }
      if (entry.firstResponseMs != null && entry.firstResponseMs > 0) {
        acc.latencySum += entry.firstResponseMs;
        acc.latencyCount += 1;
      }
    };

    let totalInput = 0;
    let totalCache = 0;
    let totalOutput = 0;
    let totalCalls = 0;
    let totalCostUsd = 0;
    let speedSum = 0;
    let speedCount = 0;
    let latencySum = 0;
    let latencyCount = 0;

    const modelAcc = new Map<string, RankAcc>();
    const projectAcc = new Map<string, RankAcc>();
    const sessionAcc = new Map<string, RankAcc>();

    for (const entry of entries) {
      if (startMs > 0 && entry.timestamp < startMs) continue;

      const entryTotal = entry.inputTokens + entry.cacheReadTokens + entry.outputTokens;
      totalInput += entry.inputTokens;
      totalCache += entry.cacheReadTokens;
      totalOutput += entry.outputTokens;
      totalCalls += 1;
      totalCostUsd += entry.costUsd ?? 0;
      if (entry.tokensPerSec != null && entry.tokensPerSec > 0) {
        speedSum += entry.tokensPerSec;
        speedCount += 1;
      }
      if (entry.firstResponseMs != null && entry.firstResponseMs > 0) {
        latencySum += entry.firstResponseMs;
        latencyCount += 1;
      }

      // 趋势点累计
      const tk = granularity === "hour" ? formatHourKey(entry.timestamp) : formatDayKey(entry.timestamp);
      const pt = trendMap.get(tk);
      if (pt) {
        pt.totalTokens += entryTotal;
        pt.inputTokens += entry.inputTokens;
        pt.cacheReadTokens += entry.cacheReadTokens;
        pt.outputTokens += entry.outputTokens;
        pt.costUsd += entry.costUsd ?? 0;
        pt.calls += 1;
      }

      const modelBase = splitModelAndEffort(entry.model).base;
      addRank(modelAcc, modelBase, modelBase, entry);
      addRank(projectAcc, entry.project || "Antigravity", entry.project || "Antigravity", entry);

      const rootInfo = roleMap.get(entry.rootConversationId);
      const sessLabel = rootInfo?.title || entry.rootConversationId.slice(0, 8);
      addRank(sessionAcc, entry.rootConversationId, sessLabel, entry, entry.project);
    }

    const grandTotal = totalInput + totalCache + totalOutput;
    const finalizeRank = (map: Map<string, RankAcc>): UsageRankRow[] =>
      Array.from(map.entries())
        .map(([key, a]) => {
          const total = a.input + a.cache + a.output;
          return {
            key,
            label: a.label,
            subLabel: a.subLabel,
            inputTokens: a.input,
            cacheReadTokens: a.cache,
            outputTokens: a.output,
            totalTokens: total,
            calls: a.calls,
            cacheHitRate: calcCacheHitRate(a.input, a.cache),
            avgSpeed: a.speedCount > 0 ? Math.round((a.speedSum / a.speedCount) * 10) / 10 : null,
            avgLatencyMs: a.latencyCount > 0 ? Math.round(a.latencySum / a.latencyCount) : null,
            costUsd: Math.round(a.costUsd * 1000) / 1000,
            sharePercent: grandTotal > 0 ? Math.round((total / grandTotal) * 1000) / 10 : 0,
          };
        })
        .sort((a, b) => b.totalTokens - a.totalTokens);

    const trendPoints = trendKeys.map((k) => trendMap.get(k)!);
    let peakPoint: TrendPoint | null = null;
    for (const p of trendPoints) {
      if (p.totalTokens > 0 && (!peakPoint || p.totalTokens > peakPoint.totalTokens)) {
        peakPoint = p;
      }
    }

    const rangeLabel =
      trendPoints.length >= 2
        ? `${trendPoints[0].label} ~ ${trendPoints[trendPoints.length - 1].label}`
        : formatDayKey(now);

    return {
      window,
      rangeLabel,
      usdToCny: this.usdToCny,
      totals: {
        inputTokens: totalInput,
        cacheReadTokens: totalCache,
        outputTokens: totalOutput,
        totalTokens: grandTotal,
        calls: totalCalls,
        cacheHitRate: calcCacheHitRate(totalInput, totalCache),
        avgSpeed: speedCount > 0 ? Math.round((speedSum / speedCount) * 10) / 10 : null,
        avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
        costUsd: Math.round(totalCostUsd * 1000) / 1000,
      },
      trendGranularity: granularity,
      trendPoints,
      peakPoint,
      models: finalizeRank(modelAcc),
      projects: finalizeRank(projectAcc),
      sessions: finalizeRank(sessionAcc).slice(0, 30),
      scannedFiles: this.lastScannedFiles,
      reusedFiles: this.lastReusedFiles,
      updatedAt: this.lastScanAt || now,
    };
  }

  /**
   * 加载持久化 Hook 调用记录。
   * @returns 无返回值
   */
  private loadHookCalls(): void {
    try {
      if (!fs.existsSync(CALL_HISTORY_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(CALL_HISTORY_PATH, "utf8"));
      if (Array.isArray(raw)) {
        this.hookCalls = raw as CallHistoryEntry[];
      }
    } catch {
      this.hookCalls = [];
    }
  }

  /**
   * 防抖异步落盘 Hook 调用记录（3 秒合并一次，避免高频 Hook 同步写 300KB JSON 阻塞主线程）。
   * @returns 无返回值
   */
  private scheduleSaveHookCalls(): void {
    this.hookCallsDirty = true;
    if (this.hookCallsSaveTimer) return;
    this.hookCallsSaveTimer = setTimeout(() => {
      this.hookCallsSaveTimer = null;
      void this.flushHookCallsAsync();
    }, 3_000);
  }

  /**
   * 异步原子写入 Hook 调用记录。
   * @returns Promise<void>
   */
  private async flushHookCallsAsync(): Promise<void> {
    if (!this.hookCallsDirty) return;
    this.hookCallsDirty = false;
    try {
      await fs.promises.mkdir(APP_DATA_DIR, { recursive: true });
      const tmp = `${CALL_HISTORY_PATH}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(this.hookCalls), "utf8");
      await fs.promises.rename(tmp, CALL_HISTORY_PATH);
    } catch {
      // 忽略磁盘写入异常
    }
  }

  /**
   * 退出前同步原子写入 Hook 调用记录。
   * @returns 无返回值
   */
  private saveHookCallsSync(): void {
    if (this.hookCallsSaveTimer) {
      clearTimeout(this.hookCallsSaveTimer);
      this.hookCallsSaveTimer = null;
    }
    if (!this.hookCallsDirty) return;
    this.hookCallsDirty = false;
    try {
      fs.mkdirSync(APP_DATA_DIR, { recursive: true });
      const tmp = `${CALL_HISTORY_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.hookCalls), "utf8");
      fs.renameSync(tmp, CALL_HISTORY_PATH);
    } catch {
      // 忽略磁盘写入异常
    }
  }

  /**
   * 读取磁盘 transcript 增量缓存。
   * @returns 无返回值
   */
  private loadTranscriptCache(): void {
    try {
      if (!fs.existsSync(TRANSCRIPT_CACHE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(TRANSCRIPT_CACHE_PATH, "utf8")) as DiskTranscriptCache;
      if (raw && raw.version === CACHE_VERSION && raw.files && typeof raw.files === "object") {
        this.cache = raw;
      }
    } catch {
      this.cache = { version: CACHE_VERSION, files: {} };
    }
  }

  /**
   * 延迟防抖异步落盘 transcript 缓存（最多每 25 秒写盘一次，彻底消除高频写大文件卡顿）。
   * @returns 无返回值
   */
  private scheduleSaveTranscriptCache(): void {
    this.cacheDirty = true;
    if (this.cacheSaveTimer) return;
    this.cacheSaveTimer = setTimeout(() => {
      this.cacheSaveTimer = null;
      void this.flushCacheAsync();
    }, 25_000);
  }

  /**
   * 异步原子落盘 transcript 缓存。
   * @returns Promise<void>
   */
  async flushCacheAsync(): Promise<void> {
    if (!this.cacheDirty) return;
    this.cacheDirty = false;
    try {
      await fs.promises.mkdir(APP_DATA_DIR, { recursive: true });
      const tmp = `${TRANSCRIPT_CACHE_PATH}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(this.cache), "utf8");
      await fs.promises.rename(tmp, TRANSCRIPT_CACHE_PATH);
    } catch {
      // 忽略缓存写入异常
    }
  }

  /**
   * 退出前同步刷盘，避免丢失最新增量缓存。
   * @returns 无返回值
   */
  flushCacheSync(): void {
    this.saveHookCallsSync();
    if (this.cacheSaveTimer) {
      clearTimeout(this.cacheSaveTimer);
      this.cacheSaveTimer = null;
    }
    if (!this.cacheDirty) return;
    this.cacheDirty = false;
    try {
      fs.mkdirSync(APP_DATA_DIR, { recursive: true });
      const tmp = `${TRANSCRIPT_CACHE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.cache), "utf8");
      fs.renameSync(tmp, TRANSCRIPT_CACHE_PATH);
    } catch {
      // 忽略缓存写入异常
    }
  }
}
