#!/usr/bin/env node
/**
 * Antigravity Lifecycle Hook 轻量桥接脚本
 *
 * 运行约束：
 * 1. 零第三方依赖，仅用 Node 内置模块，确保启动耗时最小化（~15ms）。
 * 2. 读取 stdin 中的 camelCase JSON 钩子载荷，写入本地会话状态文件并尝试通知 Unix Socket。
 * 3. 无论主应用是否运行、是否发生异常，必须向 stdout 输出合法 "{}" 并以退出码 0 结束，
 *    严禁阻塞或中断 Antigravity 执行流。
 */

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const APP_DIR = path.join(os.homedir(), ".antigravity-pet");
const CONFIG_PATH = path.join(APP_DIR, "config.json");
const SESSIONS_DIR = path.join(APP_DIR, "sessions");
const SOCKET_PATH = path.join(APP_DIR, "ipc.sock");

/**
 * 读取用户配置的桌宠工具审批策略（默认关闭，仅当用户主动开启时生效）。
 * @returns 审批开关、拦截工具集合与超时毫秒数
 */
function readApprovalPolicy() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return { enabled: false, tools: [], timeoutMs: 60000 };
    }
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    const ap = cfg && typeof cfg === "object" ? cfg.approval : null;
    if (!ap || ap.enabled !== true || !Array.isArray(ap.tools)) {
      return { enabled: false, tools: [], timeoutMs: 60000 };
    }
    const tools = ap.tools
      .filter((t) => typeof t === "string" && t.trim().length > 0)
      .map((t) => t.trim().toLowerCase());
    const sec = Number(ap.timeoutSeconds);
    const timeoutSec = Number.isFinite(sec) ? Math.max(10, Math.min(240, sec)) : 60;
    return { enabled: tools.length > 0, tools, timeoutMs: timeoutSec * 1000 };
  } catch {
    return { enabled: false, tools: [], timeoutMs: 60000 };
  }
}

/**
 * 读取全部 stdin 内容。
 * @returns stdin 原始字符串
 */
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
    // 防止意外挂起，500ms 后强制继续
    setTimeout(() => resolve(data), 500).unref();
  });
}

/**
 * 根据 transcriptPath 推断来源宿主客户端类型。
 * @param transcriptPath 对话日志文件路径
 * @returns 来源客户端标识
 */
function detectClient(transcriptPath) {
  if (typeof transcriptPath !== "string") return "antigravity";
  if (transcriptPath.includes("antigravity-ide")) return "antigravity-ide";
  if (transcriptPath.includes("antigravity-cli")) return "cli";
  return "antigravity";
}

/**
 * 将事件原子落盘到 ~/.antigravity-pet/sessions/<conversationId>.json。
 * @param eventObj 标准化事件载荷
 * @returns 无返回值
 */
function persistEvent(eventObj) {
  try {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    const safeId = String(eventObj.conversationId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
    const target = path.join(SESSIONS_DIR, `${safeId}.json`);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(eventObj), "utf8");
    fs.renameSync(tmp, target);
  } catch {
    // 落盘失败不阻塞宿主
  }
}

/**
 * 尝试向主应用的 Unix Domain Socket 发送实时事件（非阻塞通知，200ms 超时）。
 * @param eventObj 标准化事件载荷
 * @returns 异步完成 Promise
 */
function notifySocket(eventObj) {
  return new Promise((resolve) => {
    if (!fs.existsSync(SOCKET_PATH)) {
      resolve();
      return;
    }
    const client = net.createConnection(SOCKET_PATH);
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        client.destroy();
      } catch {
        // 忽略销毁异常
      }
      resolve();
    };
    const timer = setTimeout(finish, 200);
    timer.unref();
    client.on("connect", () => {
      client.end(`${JSON.stringify(eventObj)}\n`, () => finish());
    });
    client.on("error", finish);
    client.on("close", finish);
  });
}

/**
 * 通过 Unix Socket 向主应用发起同步工具审批请求，等待用户点击 允许 / 拒绝 / 交给宿主。
 * @param eventObj 包含 requiresApproval 的标准化事件载荷
 * @param timeoutMs 最大等待毫秒数
 * @returns 返回符合 Antigravity PreToolUse 契约的 JSON 决策对象
 */
function requestApprovalOverSocket(eventObj, timeoutMs) {
  return new Promise((resolve) => {
    if (!fs.existsSync(SOCKET_PATH)) {
      // 主应用未运行时保持 fail-open，交由宿主原生权限策略处理
      resolve({});
      return;
    }
    const client = net.createConnection(SOCKET_PATH);
    let settled = false;
    let connected = false;
    let buf = "";

    const finish = (decisionObj) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.destroy();
      } catch {
        // 忽略销毁异常
      }
      resolve(decisionObj);
    };

    const timer = setTimeout(() => {
      // 超时时转交宿主弹窗确认，绝不静默误放行
      finish(
        connected
          ? { decision: "ask", reason: "桌宠审批超时，转交宿主确认" }
          : {},
      );
    }, timeoutMs);
    timer.unref();

    client.setEncoding("utf8");
    client.on("connect", () => {
      connected = true;
      client.write(`${JSON.stringify(eventObj)}\n`);
    });
    client.on("data", (chunk) => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      const line = buf.slice(0, idx).trim();
      try {
        const parsed = JSON.parse(line);
        if (
          parsed &&
          typeof parsed === "object" &&
          (parsed.decision === "allow" || parsed.decision === "deny" || parsed.decision === "ask")
        ) {
          const out = { decision: parsed.decision };
          if (typeof parsed.reason === "string" && parsed.reason.trim()) {
            out.reason = parsed.reason.trim();
          }
          finish(out);
          return;
        }
      } catch {
        // 畸形响应回落到空对象
      }
      finish({});
    });
    client.on("error", () => finish({}));
    client.on("close", () => finish({}));
  });
}

/**
 * 主入口：解析 Hook 载荷并分发事件（按配置决定非阻塞上报或同步工具审批）。
 * @returns Promise<void>
 */
async function main() {
  let hookOutput = {};
  try {
    const raw = await readStdin();
    if (raw && raw.trim()) {
      const payload = JSON.parse(raw);
      const toolName = String(payload.toolCall?.name || "").trim();
      const eventObj = {
        hookEventName: payload.hookEventName || "",
        conversationId: payload.conversationId || "",
        client: detectClient(payload.transcriptPath),
        workspacePaths: Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [],
        transcriptPath: payload.transcriptPath || "",
        modelName: payload.modelName || "",
        lastUserInput: payload.lastUserInput || "",
        cwd: payload.cwd || "",
        toolCall: payload.toolCall || null,
        stepIdx: typeof payload.stepIdx === "number" ? payload.stepIdx : null,
        invocationNum: typeof payload.invocationNum === "number" ? payload.invocationNum : null,
        terminationReason: payload.terminationReason || "",
        error: payload.error || "",
        fullyIdle: typeof payload.fullyIdle === "boolean" ? payload.fullyIdle : undefined,
        ts: Date.now(),
      };
      persistEvent(eventObj);

      const policy = readApprovalPolicy();
      const shouldApprove =
        eventObj.hookEventName === "PreToolUse" &&
        policy.enabled &&
        toolName &&
        policy.tools.includes(toolName.toLowerCase());

      if (shouldApprove) {
        eventObj.requiresApproval = true;
        eventObj.approvalId = `${eventObj.conversationId || "conv"}-${eventObj.stepIdx ?? "s"}-${eventObj.ts}`;
        eventObj.approvalTimeoutMs = policy.timeoutMs;
        hookOutput = await requestApprovalOverSocket(eventObj, policy.timeoutMs);
      } else {
        await notifySocket(eventObj);
      }
    }
  } catch {
    // 任何异常均 fail-open，绝不影响宿主执行
    hookOutput = {};
  }
  process.stdout.write(`${JSON.stringify(hookOutput)}\n`);
  process.exit(0);
}

main();
