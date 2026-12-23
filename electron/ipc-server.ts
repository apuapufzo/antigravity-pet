/**
 * Antigravity Hook IPC 服务与多会话状态机
 *
 * 双通道接收事件：
 * 1. Unix Domain Socket（~/.antigravity-pet/ipc.sock）：实时毫秒级推送
 * 2. 状态目录扫描（~/.antigravity-pet/sessions/*.json）：应用启动时恢复最近活跃会话
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type {
  AttentionDecision,
  AttentionQuestionItem,
  HostClientType,
  HostScope,
  PendingAttentionPayload,
  PetStateName,
  SessionSnapshot,
} from "../src/shared/protocol";
import { mapToolCallToPetState, STATE_LABELS, truncateText } from "../src/shared/tool-labels";
import { APP_DATA_DIR, IPC_SOCKET_PATH, SESSIONS_DIR } from "./config";

/** 来自 hook-bridge.mjs 的标准化原始事件 */
export interface IncomingHookEvent {
  hookEventName: string;
  conversationId: string;
  client?: HostClientType;
  workspacePaths?: string[];
  transcriptPath?: string;
  modelName?: string;
  lastUserInput?: string;
  cwd?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  } | null;
  stepIdx?: number | null;
  invocationNum?: number | null;
  terminationReason?: string;
  error?: string;
  fullyIdle?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  approvalTimeoutMs?: number;
  ts: number;
}

/** 状态机事件回调接口 */
export interface StateStoreCallbacks {
  onStateChanged: () => void;
  onSessionMetaUpdate: (params: {
    conversationId: string;
    modelName?: string;
    transcriptPath?: string;
  }) => void;
  onTranscriptUpdate: (params: {
    conversationId: string;
    transcriptPath?: string;
    modelName?: string;
    firstResponseMs?: number;
    turnDurationMs?: number;
  }) => { tokensPerSec?: number; tokens?: SessionSnapshot["tokens"] };
  onAttentionRequired: (payload: PendingAttentionPayload) => void;
  onAttentionCleared: (conversationId: string) => void;
}

/** 活跃工作态集合（不参与空闲衰减） */
const BUSY_STATES = new Set<PetStateName>([
  "thinking",
  "reading",
  "coding",
  "command",
  "searching",
  "subagent",
  "running",
  "needs_input",
]);

/**
 * 计算某个会话在当前时刻经过空闲衰减后的有效状态。
 * @param rawState 会话记录的原始状态
 * @param updatedAtMs 最近更新时间戳（ms）
 * @param nowMs 当前时间戳（ms）
 * @param idleFadeSeconds 空闲变淡延迟秒数（0 表示永不自动休眠）
 * @returns 有效展示状态
 */
export function computeEffectiveState(
  rawState: PetStateName,
  updatedAtMs: number,
  nowMs: number,
  idleFadeSeconds: number,
): PetStateName {
  const ageSec = Math.max(0, (nowMs - updatedAtMs) / 1000);
  // 工作态若超过 15 分钟没有任何后续事件（例如宿主异常退出），回落为 idle 避免卡死
  if (BUSY_STATES.has(rawState) && ageSec > 900) {
    return idleFadeSeconds > 0 ? "sleep" : "idle";
  }
  if (BUSY_STATES.has(rawState)) {
    return rawState;
  }
  if (rawState === "blocked" && ageSec > 120) {
    return idleFadeSeconds > 0 && ageSec >= idleFadeSeconds ? "sleep" : "idle";
  }
  if (idleFadeSeconds > 0 && ageSec >= idleFadeSeconds) {
    return "sleep";
  }
  return rawState;
}

/**
 * 从路径列表提取简短项目名。
 * @param workspacePaths 工作区路径列表
 * @param cwd 当前工作目录
 * @returns 项目文件夹名
 */
function inferProjectName(workspacePaths?: string[], cwd?: string): string {
  const target = (workspacePaths && workspacePaths[0]) || cwd || "";
  if (!target) return "Antigravity";
  return path.basename(target.replace(/\/+$/, "")) || target;
}

/**
 * 从 ask_question 参数中提取结构化问题与选项预览列表。
 * @param args 工具参数
 * @returns 结构化问题列表（含可选选项数组与多选标记）
 */
export function extractStructuredQuestions(args?: Record<string, unknown>): AttentionQuestionItem[] {
  if (!args || !Array.isArray(args.questions)) return [];
  const items: AttentionQuestionItem[] = [];
  for (const raw of args.questions) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as {
      question?: unknown;
      options?: unknown;
      is_multi_select?: unknown;
      multiSelect?: unknown;
    };
    const question = typeof obj.question === "string" ? obj.question.trim() : "";
    if (!question) continue;
    const options = Array.isArray(obj.options)
      ? obj.options
          .map((opt) => (typeof opt === "string" ? opt.trim() : ""))
          .filter(Boolean)
      : [];
    const multiSelect = Boolean(obj.is_multi_select ?? obj.multiSelect);
    items.push({ question, options, multiSelect });
  }
  return items;
}

/**
 * 从工具调用入参提取精准的命令/目标路径预览文本（供工具审批弹窗展示）。
 * @param toolName 工具名称
 * @param args 工具参数
 * @returns 展示用的命令或路径摘要
 */
export function extractToolCommandPreview(toolName: string, args?: Record<string, unknown>): string {
  if (!args) return toolName;
  if (typeof args.CommandLine === "string" && args.CommandLine.trim()) {
    return args.CommandLine.trim();
  }
  if (typeof args.Path === "string" && args.Path.trim()) {
    return args.Path.trim();
  }
  if (typeof args.TargetFile === "string" && args.TargetFile.trim()) {
    return args.TargetFile.trim();
  }
  if (typeof args.AbsolutePath === "string" && args.AbsolutePath.trim()) {
    return args.AbsolutePath.trim();
  }
  return toolName;
}

/**
 * 将耗时毫秒数格式化为紧凑人类可读时长（<60s 显示如 11.2s，1m~59m 显示如 3m 12s，≥1h 显示如 1h 5m）。
 * @param ms 耗时毫秒数
 * @returns 紧凑时长字符串
 */
export function formatDurationCompact(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 60_000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }
  const totalSec = Math.round(safeMs / 1000);
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/** 挂起中的同步工具审批会话项 */
interface PendingApprovalEntry {
  socket: net.Socket;
  payload: PendingAttentionPayload;
  timer: NodeJS.Timeout;
}

/** 多会话实时状态中心 */
export class SessionStateServer {
  private server: net.Server | null = null;
  private sessions = new Map<string, SessionSnapshot>();
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private activeConversationId: string | null = null;
  private decayTimer: NodeJS.Timeout | null = null;
  private idleFadeSeconds: number;
  private callbacks: StateStoreCallbacks;

  /**
   * 构造会话状态中心。
   * @param idleFadeSeconds 空闲衰减秒数
   * @param callbacks 状态变更与指标回调
   */
  constructor(idleFadeSeconds: number, callbacks: StateStoreCallbacks) {
    this.idleFadeSeconds = idleFadeSeconds;
    this.callbacks = callbacks;
  }

  /**
   * 更新空闲衰减时长配置。
   * @param seconds 新的衰减秒数
   * @returns 无返回值
   */
  setIdleFadeSeconds(seconds: number): void {
    this.idleFadeSeconds = seconds;
    this.refreshEffectiveStates();
  }

  /**
   * 启动 Unix Socket 监听、恢复磁盘会话并开启衰减定时器。
   * @returns 无返回值
   */
  start(): void {
    fs.mkdirSync(APP_DATA_DIR, { recursive: true });
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    this.restoreFromDisk();

    if (fs.existsSync(IPC_SOCKET_PATH)) {
      try {
        fs.unlinkSync(IPC_SOCKET_PATH);
      } catch {
        // 忽略陈旧 socket 清理失败
      }
    }

    this.server = net.createServer((socket) => {
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buffer += chunk;
        let idx = buffer.indexOf("\n");
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) {
            try {
              const evt = JSON.parse(line) as IncomingHookEvent;
              this.handleEvent(evt, socket);
            } catch {
              // 忽略畸形事件行
            }
          }
          idx = buffer.indexOf("\n");
        }
      });
    });

    this.server.on("error", (err) => {
      console.error("[antigravity-pet] IPC socket 监听异常:", err.message);
    });
    this.server.listen(IPC_SOCKET_PATH);

    this.decayTimer = setInterval(() => {
      this.refreshEffectiveStates();
    }, 5000);
  }

  /**
   * 关闭 Unix Socket 服务与定时器。
   * @returns 无返回值
   */
  stop(): void {
    // 退出前先把所有等待中的工具审批交还给宿主，避免阻塞 Hook 进程
    for (const id of [...this.pendingApprovals.keys()]) {
      this.resolveApproval(id, "ask", "Antigravity Pet 已退出，转交宿主确认");
    }
    if (this.decayTimer) {
      clearInterval(this.decayTimer);
      this.decayTimer = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // 忽略关闭异常
      }
      this.server = null;
    }
    if (fs.existsSync(IPC_SOCKET_PATH)) {
      try {
        fs.unlinkSync(IPC_SOCKET_PATH);
      } catch {
        // 忽略清理异常
      }
    }
  }

  /**
   * 响应用户在桌宠弹窗点击的「允许 / 拒绝 / 交给宿主」工具审批决策。
   * @param id 待确认载荷 ID（即 approvalId）
   * @param decision 决策值（allow / deny / ask）
   * @param reason 可选说明文案
   * @returns 是否成功找到并写回对应 Hook 连接
   */
  resolveApproval(id: string, decision: AttentionDecision, reason?: string): boolean {
    const entry = this.pendingApprovals.get(id);
    if (!entry) return false;
    this.pendingApprovals.delete(id);
    clearTimeout(entry.timer);

    const responseObj: { decision: AttentionDecision; reason?: string } = { decision };
    if (reason && reason.trim()) {
      responseObj.reason = reason.trim();
    }
    try {
      if (!entry.socket.destroyed) {
        entry.socket.end(`${JSON.stringify(responseObj)}\n`);
      }
    } catch {
      // 忽略已断开连接
    }

    const session = this.sessions.get(entry.payload.conversationId);
    if (session) {
      const mapped = mapToolCallToPetState(entry.payload.toolName);
      session.state = decision === "allow" ? mapped.state : decision === "deny" ? "idle" : "needs_input";
      session.effectiveState = session.state;
      session.toolDetail =
        decision === "allow"
          ? `已允许: ${truncateText(entry.payload.toolName, 16)}`
          : decision === "deny"
            ? "已拒绝执行"
            : "已转交宿主确认";
      session.updatedAt = Date.now();
    }
    this.callbacks.onAttentionCleared(entry.payload.conversationId);
    this.callbacks.onStateChanged();
    return true;
  }

  /**
   * 处理一条 Antigravity Hook 事件并更新对应会话状态。
   * @param evt 标准化钩子事件
   * @param socket 可选来源 Unix Socket（用于同步工具审批回写决策）
   * @returns 更新后的会话快照
   */
  handleEvent(evt: IncomingHookEvent, socket?: net.Socket): SessionSnapshot {
    const convId = evt.conversationId || "default";
    const now = evt.ts || Date.now();
    const prev = this.sessions.get(convId);
    const client: HostClientType = evt.client || prev?.client || "antigravity";
    const project = inferProjectName(evt.workspacePaths, evt.cwd) || prev?.project || "Antigravity";
    const transcriptPath = evt.transcriptPath || prev?.transcriptPath;
    const modelName = evt.modelName && evt.modelName !== "auto" ? evt.modelName : prev?.modelName;

    let nextState: PetStateName = prev?.state ?? "idle";
    let toolName: string | undefined = prev?.toolName;
    let toolDetail: string | undefined = prev?.toolDetail;
    let invocationStartedAt = prev?.invocationStartedAt;
    let turnStartedAt = prev?.turnStartedAt;
    let hasBackgroundTasks = prev?.hasBackgroundTasks ?? false;
    let firstResponseMs = prev?.firstResponseMs;
    let lastTurnDurationMs = prev?.lastTurnDurationMs;
    let lastTokensPerSec = prev?.lastTokensPerSec;
    let tokens = prev?.tokens;
    let errorText: string | undefined;

    switch (evt.hookEventName) {
      case "SessionStart": {
        nextState = "idle";
        toolName = undefined;
        toolDetail = "会话已就绪";
        turnStartedAt = undefined;
        hasBackgroundTasks = false;
        this.callbacks.onSessionMetaUpdate({
          conversationId: convId,
          modelName,
          transcriptPath,
        });
        break;
      }
      case "PreInvocation": {
        const incomingInput = (evt.lastUserInput || "").trim();
        const prevInput = (prev?.lastUserInput || "").trim();
        const samePromptOrWakeup = !incomingInput || incomingInput === prevInput;
        const isContinuation = Boolean(
          turnStartedAt &&
            samePromptOrWakeup &&
            (hasBackgroundTasks ||
              (prev?.state &&
                prev.state !== "ready" &&
                prev.state !== "idle" &&
                prev.state !== "sleep" &&
                prev.state !== "blocked")),
        );
        if (!isContinuation) {
          turnStartedAt = now;
        }
        hasBackgroundTasks = false;
        nextState = "thinking";
        toolName = undefined;
        toolDetail = "思考中…";
        invocationStartedAt = now;
        firstResponseMs = undefined;
        this.callbacks.onAttentionCleared(convId);
        this.callbacks.onSessionMetaUpdate({
          conversationId: convId,
          modelName,
          transcriptPath,
        });
        break;
      }
      case "PreToolUse": {
        const name = evt.toolCall?.name || "";
        const mapped = mapToolCallToPetState(name, evt.toolCall?.args);
        nextState = mapped.state;
        toolName = name || undefined;
        toolDetail = mapped.detail;
        if (invocationStartedAt && firstResponseMs === undefined) {
          firstResponseMs = Math.max(1, now - invocationStartedAt);
        }

        if (evt.requiresApproval && evt.approvalId && socket && !socket.destroyed) {
          const timeoutMs = Math.max(10_000, Math.min(240_000, evt.approvalTimeoutMs ?? 60_000));
          const preview = extractToolCommandPreview(name, evt.toolCall?.args);
          nextState = "needs_input";
          toolDetail = `待审批: ${truncateText(preview, 16)}`;

          const approvalPayload: PendingAttentionPayload = {
            id: evt.approvalId,
            mode: "approval",
            conversationId: convId,
            client,
            project,
            toolName: name || "run_command",
            summary: `请求执行 ${name || "工具"}，请选择是否放行：`,
            commandPreview: preview,
            cwd: evt.cwd || prev?.cwd,
            expiresAt: Date.now() + timeoutMs,
            ts: now,
          };

          const timer = setTimeout(() => {
            this.resolveApproval(evt.approvalId!, "ask", "桌宠审批超时，转交宿主确认");
          }, timeoutMs);
          timer.unref();

          this.pendingApprovals.set(evt.approvalId, { socket, payload: approvalPayload, timer });
          socket.once("close", () => {
            const stale = this.pendingApprovals.get(evt.approvalId!);
            if (stale) {
              this.pendingApprovals.delete(evt.approvalId!);
              clearTimeout(stale.timer);
              this.callbacks.onAttentionCleared(convId);
            }
          });
          this.callbacks.onAttentionRequired(approvalPayload);
        } else if (mapped.needsAttention) {
          const questionItems = extractStructuredQuestions(evt.toolCall?.args);
          const questions = questionItems.map((q) => q.question);
          this.callbacks.onAttentionRequired({
            id: `${convId}-${evt.stepIdx ?? now}`,
            mode: "question",
            conversationId: convId,
            client,
            project,
            toolName: name || "ask_question",
            summary: questions[0] || "Antigravity 正在等待你的回复或确认",
            questions,
            questionItems,
            ts: now,
          });
        }
        break;
      }
      case "PostToolUse": {
        this.callbacks.onAttentionCleared(convId);
        if (evt.error) {
          nextState = "blocked";
          errorText = evt.error;
          toolDetail = `失败: ${truncateText(evt.error, 16)}`;
        } else {
          nextState = "thinking";
          toolDetail = "整理结果中…";
        }
        break;
      }
      case "PostInvocation": {
        const turnDurationMs = invocationStartedAt ? Math.max(1, now - invocationStartedAt) : undefined;
        if (invocationStartedAt && firstResponseMs === undefined) {
          firstResponseMs = turnDurationMs;
        }
        lastTurnDurationMs = turnDurationMs ?? lastTurnDurationMs;
        const metricRes = this.callbacks.onTranscriptUpdate({
          conversationId: convId,
          transcriptPath,
          modelName,
          firstResponseMs,
          turnDurationMs,
        });
        if (metricRes.tokens) tokens = metricRes.tokens;
        if (metricRes.tokensPerSec !== undefined) lastTokensPerSec = metricRes.tokensPerSec;
        break;
      }
      case "Stop": {
        this.callbacks.onAttentionCleared(convId);
        const singleInvocationMs = invocationStartedAt
          ? Math.max(1, now - invocationStartedAt)
          : undefined;
        const totalTurnMs = turnStartedAt
          ? Math.max(1, now - turnStartedAt)
          : singleInvocationMs;
        if (invocationStartedAt && firstResponseMs === undefined) {
          firstResponseMs = singleInvocationMs;
        }
        lastTurnDurationMs = totalTurnMs ?? lastTurnDurationMs;
        // 传递给指标层的 turnDurationMs 保持单次唤醒耗时，避免被后台上传/构建等待拉低生成均速
        const metricRes = this.callbacks.onTranscriptUpdate({
          conversationId: convId,
          transcriptPath,
          modelName,
          firstResponseMs,
          turnDurationMs: singleInvocationMs,
        });
        if (metricRes.tokens) tokens = metricRes.tokens;
        if (metricRes.tokensPerSec !== undefined) lastTokensPerSec = metricRes.tokensPerSec;

        const reason = (evt.terminationReason || "").toUpperCase();
        if (reason === "ERROR" || Boolean(evt.error)) {
          nextState = "blocked";
          errorText = evt.error || reason;
          toolDetail = evt.error ? `出错: ${truncateText(evt.error, 16)}` : "执行出错";
          turnStartedAt = undefined;
          hasBackgroundTasks = false;
        } else if (reason === "USER_CANCELED") {
          nextState = "idle";
          toolDetail = "已取消";
          turnStartedAt = undefined;
          hasBackgroundTasks = false;
        } else if (reason === "MAX_TOKEN_BUDGET_EXCEEDED") {
          nextState = "sleep";
          toolDetail = "达到上下文上限";
          turnStartedAt = undefined;
          hasBackgroundTasks = false;
        } else if (evt.fullyIdle === false) {
          // 仍有后台命令或子代理在执行中：保持工作态并保留 turnStartedAt，待最终 fullyIdle 再播报完整耗时
          nextState = "running";
          toolDetail = "后台任务运行中…";
          hasBackgroundTasks = true;
        } else {
          nextState = "ready";
          const durLabel = totalTurnMs ? ` (${formatDurationCompact(totalTurnMs)})` : "";
          toolDetail = `已完成${durLabel}`;
          turnStartedAt = undefined;
          hasBackgroundTasks = false;
        }
        invocationStartedAt = undefined;
        break;
      }
      default:
        break;
    }

    const effectiveState = computeEffectiveState(nextState, now, Date.now(), this.idleFadeSeconds);
    const snapshot: SessionSnapshot = {
      conversationId: convId,
      client,
      state: nextState,
      effectiveState,
      event: evt.hookEventName,
      toolName,
      toolDetail: toolDetail ?? STATE_LABELS[effectiveState],
      project,
      cwd: evt.cwd || prev?.cwd,
      modelName: tokens?.model || modelName,
      transcriptPath,
      lastUserInput: evt.lastUserInput || prev?.lastUserInput,
      error: errorText,
      invocationStartedAt,
      turnStartedAt,
      hasBackgroundTasks,
      firstResponseMs,
      lastTurnDurationMs,
      lastTokensPerSec,
      tokens,
      updatedAt: now,
    };

    this.sessions.set(convId, snapshot);
    this.activeConversationId = convId;
    this.callbacks.onStateChanged();
    return snapshot;
  }

  /**
   * 汇总所有会话得到当前主展示会话（按宿主范围过滤后，优先选择 needs_input > 工作态 > 最近活跃会话）。
   * @param scope 目标宿主范围过滤（both=全部，antigravity=仅 App，antigravity-ide=仅 IDE）
   * @returns 当前主导会话快照，无会话时返回 null
   */
  getPrimarySession(scope: HostScope = "both"): SessionSnapshot | null {
    const rawAll = this.listSessions();
    const all =
      scope === "both"
        ? rawAll
        : rawAll.filter((s) => s.client === scope);
    if (all.length === 0) return null;

    const attention = all.find((s) => s.effectiveState === "needs_input");
    if (attention) return attention;

    const busy = all.find((s) => BUSY_STATES.has(s.effectiveState));
    if (busy) return busy;

    if (this.activeConversationId) {
      const active = all.find((s) => s.conversationId === this.activeConversationId);
      if (active) return active;
    }
    return all[0];
  }

  /**
   * 按最近更新时间倒序返回所有未过期的会话列表。
   * @returns 会话快照数组
   */
  listSessions(): SessionSnapshot[] {
    const now = Date.now();
    const list: SessionSnapshot[] = [];
    for (const [id, session] of this.sessions.entries()) {
      // 超过 24 小时的历史会话自动清理
      if (now - session.updatedAt > 24 * 60 * 60 * 1000) {
        this.sessions.delete(id);
        continue;
      }
      const eff = computeEffectiveState(session.state, session.updatedAt, now, this.idleFadeSeconds);
      session.effectiveState = eff;
      list.push({ ...session });
    }
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    return list;
  }

  /**
   * 清理所有已进入休眠（sleep）状态的历史会话（同时移除对应磁盘快照，避免重启后再次恢复）。
   * @returns 清理的会话条数
   */
  clearSleepingSessions(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, session] of [...this.sessions.entries()]) {
      const eff = computeEffectiveState(session.state, session.updatedAt, now, this.idleFadeSeconds);
      if (eff === "sleep") {
        this.sessions.delete(id);
        if (this.activeConversationId === id) {
          this.activeConversationId = null;
        }
        try {
          const diskPath = path.join(SESSIONS_DIR, `${id}.json`);
          if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
        } catch {
          // 忽略删除异常
        }
        removed += 1;
      }
    }
    if (removed > 0) {
      this.callbacks.onStateChanged();
    }
    return removed;
  }

  /**
   * 定时重算衰减状态；若有变化则触发广播。
   * @returns 无返回值
   */
  private refreshEffectiveStates(): void {
    const now = Date.now();
    let changed = false;
    for (const session of this.sessions.values()) {
      const next = computeEffectiveState(session.state, session.updatedAt, now, this.idleFadeSeconds);
      if (next !== session.effectiveState) {
        session.effectiveState = next;
        changed = true;
      }
    }
    if (changed) {
      this.callbacks.onStateChanged();
    }
  }

  /**
   * 应用启动时扫描 ~/.antigravity-pet/sessions/ 恢复近期的会话记录。
   * @returns 无返回值
   */
  private restoreFromDisk(): void {
    try {
      const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".json"));
      const now = Date.now();
      for (const file of files) {
        const full = path.join(SESSIONS_DIR, file);
        try {
          const evt = JSON.parse(fs.readFileSync(full, "utf8")) as IncomingHookEvent;
          if (!evt.ts || now - evt.ts > 6 * 60 * 60 * 1000) continue;
          this.handleEvent(evt);
        } catch {
          // 忽略损坏文件
        }
      }
    } catch {
      // 目录不存在时跳过
    }
  }
}
