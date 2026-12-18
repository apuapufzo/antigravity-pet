/**
 * Antigravity 全局 ~/.gemini/config/hooks.json 安全安装、检测与卸载模块
 * 严格保留用户现有的其他钩子，仅维护 "antigravity-pet" 命名节点。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOOK_KEY = "antigravity-pet";
export const GLOBAL_HOOKS_PATH = path.join(os.homedir(), ".gemini", "config", "hooks.json");

/**
 * 解析当前环境中可用的 node 绝对路径，避免非登录 shell 找不到 nvm/Homebrew node。
 * 优先使用环境变量 AGY_PET_NODE_BIN，其次扫描 ~/.nvm/versions/node 下最新版本，再回退常见系统路径。
 * @returns node 可执行路径
 */
export function resolveNodeBinary(): string {
  const nvmCandidates: string[] = [];
  const nvmRoot = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    if (fs.existsSync(nvmRoot)) {
      const versions = fs
        .readdirSync(nvmRoot)
        .filter((name) => /^v?\d+/.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const ver of versions) {
        nvmCandidates.push(path.join(nvmRoot, ver, "bin", "node"));
      }
    }
  } catch {
    // 忽略目录扫描异常
  }

  const candidates = [
    process.env.AGY_PET_NODE_BIN,
    ...nvmCandidates,
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
  ].filter((v): v is string => Boolean(v));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "node";
}

/**
 * 生成写入 hooks.json 的 antigravity-pet 钩子配置块。
 * @param hookScriptPath hook-bridge.mjs 的绝对路径
 * @param nodeBin node 可执行文件路径
 * @param preToolUseTimeoutSeconds PreToolUse 超时秒数（开启桌宠审批时需大于审批倒计时）
 * @returns 符合 Antigravity 官方规范的钩子对象
 */
export function buildHookSpec(
  hookScriptPath: string,
  nodeBin = resolveNodeBinary(),
  preToolUseTimeoutSeconds = 5,
): Record<string, unknown> {
  const quotedNode = `"${nodeBin}"`;
  const quotedScript = `"${hookScriptPath}"`;
  const fastHandler = {
    type: "command",
    command: `${quotedNode} ${quotedScript}`,
    timeout: 5,
  };
  const preToolHandler = {
    type: "command",
    command: `${quotedNode} ${quotedScript}`,
    timeout: Math.max(5, Math.round(preToolUseTimeoutSeconds)),
  };

  return {
    enabled: true,
    SessionStart: [fastHandler],
    PreInvocation: [fastHandler],
    PreToolUse: [
      {
        matcher: "*",
        hooks: [preToolHandler],
      },
    ],
    PostToolUse: [
      {
        matcher: "*",
        hooks: [fastHandler],
      },
    ],
    PostInvocation: [fastHandler],
    Stop: [fastHandler],
  };
}

/**
 * 读取现有 hooks.json 内容（若不存在返回空对象）。
 * @param hooksPath 目标 hooks.json 路径
 * @returns 解析后的顶层对象
 */
export function readHooksJson(hooksPath = GLOBAL_HOOKS_PATH): Record<string, unknown> {
  if (!fs.existsSync(hooksPath)) {
    return {};
  }
  const raw = fs.readFileSync(hooksPath, "utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`hooks.json 格式异常（非 JSON 对象）: ${hooksPath}`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * 将 antigravity-pet 钩子合并安装到 hooks.json（保留其他已有钩子）。
 * @param hookScriptPath hook-bridge.mjs 的绝对路径
 * @param hooksPath 目标 hooks.json 路径（默认 ~/.gemini/config/hooks.json）
 * @param preToolUseTimeoutSeconds PreToolUse 超时秒数（开启桌宠审批时同步延长）
 * @returns 安装结果说明
 */
export function installHooks(
  hookScriptPath: string,
  hooksPath = GLOBAL_HOOKS_PATH,
  preToolUseTimeoutSeconds = 5,
): { ok: boolean; path: string; command: string } {
  const existing = readHooksJson(hooksPath);
  const spec = buildHookSpec(hookScriptPath, resolveNodeBinary(), preToolUseTimeoutSeconds);
  existing[HOOK_KEY] = spec;

  fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
  const tmp = `${hooksPath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, hooksPath);

  const sessionStart = spec.SessionStart as Array<{ command: string }>;
  return {
    ok: true,
    path: hooksPath,
    command: sessionStart[0]?.command ?? "",
  };
}

/**
 * 从 hooks.json 移除 antigravity-pet 节点（保留其他已有钩子）。
 * @param hooksPath 目标 hooks.json 路径
 * @returns 是否移除成功
 */
export function uninstallHooks(hooksPath = GLOBAL_HOOKS_PATH): boolean {
  if (!fs.existsSync(hooksPath)) return true;
  const existing = readHooksJson(hooksPath);
  if (!(HOOK_KEY in existing)) return true;
  delete existing[HOOK_KEY];
  const tmp = `${hooksPath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, hooksPath);
  return true;
}

/**
 * 检查 antigravity-pet 钩子是否已安装且指向真实存在的桥接脚本。
 * @param expectedScriptPath 期望的 hook-bridge.mjs 路径
 * @param hooksPath 目标 hooks.json 路径
 * @returns 检测状态
 */
export function inspectHooksStatus(
  expectedScriptPath: string,
  hooksPath = GLOBAL_HOOKS_PATH,
): { installed: boolean; valid: boolean } {
  try {
    const existing = readHooksJson(hooksPath);
    const entry = existing[HOOK_KEY] as Record<string, unknown> | undefined;
    if (!entry || entry.enabled === false) {
      return { installed: false, valid: false };
    }
    const startList = entry.SessionStart as Array<{ command?: string }> | undefined;
    const cmd = startList?.[0]?.command ?? "";
    const valid = Boolean(cmd) && cmd.includes(expectedScriptPath) && fs.existsSync(expectedScriptPath);
    return { installed: true, valid };
  } catch {
    return { installed: false, valid: false };
  }
}
