/**
 * 快捷任务派发器 + 本机工程列表与官方模型列表读取
 *
 * 数据来源（全部为官方文档化本地文件与 CLI）：
 * 1. 本机工程：~/.gemini/config/projects/*.json
 * 2. 官方模型列表：~/.gemini/bin/agy models（带 ~/.antigravity-pet/models-cache.json 本地缓存）
 * 3. 任务派发：~/.gemini/bin/agy -p <prompt> [--project <id>] [--model <id>]
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AvailableModelItem,
  DispatchTaskRequest,
  DispatchTaskResult,
  LocalProjectItem,
} from "../src/shared/protocol";
import { APP_DATA_DIR } from "./config";
import { resolveAgyCliPath } from "./metrics";

const PROJECTS_DIR = path.join(os.homedir(), ".gemini", "config", "projects");
const MODELS_CACHE_PATH = path.join(APP_DATA_DIR, "models-cache.json");

let cachedModels: AvailableModelItem[] = [];
let modelsFetchPromise: Promise<AvailableModelItem[]> | null = null;

/**
 * 解析 agy models 文本输出为模型 ID + 原名数组。
 * @param stdout agy models 命令标准输出
 * @returns AvailableModelItem[]
 */
export function parseAgyModelsOutput(stdout: string): AvailableModelItem[] {
  const items: AvailableModelItem[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Fetching")) continue;
    const cols = trimmed.split("\t").map((s) => s.trim());
    if (cols.length >= 2 && cols[0] && cols[1]) {
      items.push({ id: cols[0], name: cols[1] });
    } else {
      const m = trimmed.match(/^([a-z0-9._-]+)\s+(.+)$/i);
      if (m && m[1] && m[2]) {
        items.push({ id: m[1], name: m[2].trim() });
      }
    }
  }
  return items;
}

/**
 * 扫描 ~/.gemini/config/projects/*.json 列出本机 Antigravity 工程（按最近更新时间倒序）。
 * @returns LocalProjectItem[]
 */
export function listLocalProjects(): LocalProjectItem[] {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  const list: LocalProjectItem[] = [];

  for (const file of fs.readdirSync(PROJECTS_DIR)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, file), "utf8")) as {
        id?: string;
        name?: string;
        updatedAt?: string;
        projectResources?: {
          resources?: Array<{
            folderUri?: string;
            gitFolder?: { folderUri?: string };
          }>;
        };
      };
      const id = raw.id || file.slice(0, -5);
      const name = (raw.name || "").trim();
      const firstRes = raw.projectResources?.resources?.[0];
      const uri = firstRes?.gitFolder?.folderUri || firstRes?.folderUri || "";
      let fsPath = "";
      if (uri.startsWith("file://")) {
        try {
          fsPath = fileURLToPath(uri);
        } catch {
          fsPath = decodeURIComponent(uri.replace(/^file:\/\//, ""));
        }
      }
      if (!name && !fsPath) continue;
      const updatedMs = raw.updatedAt ? Date.parse(raw.updatedAt) : 0;
      list.push({
        id,
        name: name || path.basename(fsPath),
        path: fsPath,
        updatedAt: Number.isFinite(updatedMs) ? updatedMs : 0,
      });
    } catch {
      // 跳过格式异常文件
    }
  }

  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list;
}

/**
 * 从磁盘加载模型列表缓存。
 * @returns 缓存的模型列表
 */
function loadModelsCache(): AvailableModelItem[] {
  if (cachedModels.length > 0) return cachedModels;
  try {
    if (!fs.existsSync(MODELS_CACHE_PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(MODELS_CACHE_PATH, "utf8"));
    if (Array.isArray(raw)) {
      cachedModels = raw as AvailableModelItem[];
      return cachedModels;
    }
  } catch {
    // 忽略损坏缓存
  }
  return [];
}

/**
 * 持久化模型列表缓存到磁盘。
 * @param items 模型列表
 * @returns 无返回值
 */
function saveModelsCache(items: AvailableModelItem[]): void {
  try {
    fs.mkdirSync(APP_DATA_DIR, { recursive: true });
    const tmp = `${MODELS_CACHE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, MODELS_CACHE_PATH);
  } catch {
    // 忽略写入异常
  }
}

/**
 * 获取官方可用模型原名列表（优先返回本地缓存，支持后台或手动强制刷新）。
 * @param forceRefresh 是否强制调用 agy models 重新拉取
 * @returns Promise<AvailableModelItem[]>
 */
export async function getAvailableModels(forceRefresh = false): Promise<AvailableModelItem[]> {
  const existing = loadModelsCache();
  if (!forceRefresh && existing.length > 0) {
    return existing;
  }
  if (modelsFetchPromise) {
    return modelsFetchPromise;
  }
  const agyPath = resolveAgyCliPath();
  if (!agyPath) {
    return existing;
  }

  modelsFetchPromise = new Promise<AvailableModelItem[]>((resolve) => {
    execFile(agyPath, ["models"], { timeout: 25000 }, (err, stdout) => {
      modelsFetchPromise = null;
      if (err) {
        resolve(existing);
        return;
      }
      const parsed = parseAgyModelsOutput(stdout);
      if (parsed.length > 0) {
        cachedModels = parsed;
        saveModelsCache(parsed);
        resolve(parsed);
      } else {
        resolve(existing);
      }
    });
  });

  return modelsFetchPromise;
}

/**
 * 调用官方 agy CLI 以非交互模式启动一条后台任务。
 * @param req 任务派发请求（提示词、可选工程 ID、工作目录与原名模型 ID）
 * @returns 派发结果（含后台进程 PID）
 */
export function dispatchTaskViaAgy(req: DispatchTaskRequest): DispatchTaskResult {
  const prompt = (req.prompt || "").trim();
  if (!prompt) {
    return { ok: false, message: "任务内容不能为空" };
  }

  const agyPath = resolveAgyCliPath();
  if (!agyPath) {
    return { ok: false, message: "未找到 ~/.gemini/bin/agy，请先确认 Antigravity CLI 已安装" };
  }

  const args: string[] = ["-p", prompt];
  if (req.projectId && req.projectId.trim()) {
    args.push("--project", req.projectId.trim());
  }
  if (req.model && req.model.trim()) {
    args.push("--model", req.model.trim());
  }

  const cwd = req.cwd && fs.existsSync(req.cwd) ? req.cwd : process.env.HOME;
  try {
    const child = spawn(agyPath, args, {
      cwd,
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();
    return {
      ok: true,
      pid: child.pid,
      message: "已通过 agy CLI 派发任务，宠物将同步展示实时进度",
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "派发任务失败",
    };
  }
}
