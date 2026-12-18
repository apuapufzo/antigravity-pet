/**
 * Antigravity 工具名与参数到细化宠物状态及中文气泡文案的映射模块
 */

import type { PetStateName } from "./protocol";

/** 工具解析结果 */
export interface ToolMappingResult {
  state: PetStateName;
  detail: string;
  needsAttention: boolean;
}

/** 各状态的默认中文标题 */
export const STATE_LABELS: Record<PetStateName, string> = {
  idle: "空闲",
  thinking: "思考中",
  reading: "阅读代码",
  coding: "编写代码",
  command: "运行命令",
  searching: "检索资料",
  subagent: "协作调度",
  running: "执行中",
  needs_input: "等待确认",
  ready: "已完成",
  happy: "开心互动",
  blocked: "执行出错",
  sleep: "休眠中",
};

/** 各状态对应的像素风标识色 */
export const STATE_COLORS: Record<PetStateName, string> = {
  idle: "#8e8e93",
  thinking: "#0ba5c4",
  reading: "#38bdf8",
  coding: "#5b7cfa",
  command: "#7c5cfa",
  searching: "#14b8a6",
  subagent: "#6366f1",
  running: "#5b7cfa",
  needs_input: "#f5a623",
  ready: "#34c759",
  happy: "#ff6b9d",
  blocked: "#ff3b30",
  sleep: "#af52de",
};

/**
 * 提取路径末段文件名，避免气泡文案过长。
 * @param rawPath 完整文件或目录路径
 * @returns 精简文件名
 */
function basenameOf(rawPath: unknown): string {
  if (typeof rawPath !== "string" || !rawPath.trim()) return "";
  const cleaned = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

/**
 * 截断过长文本并附加省略号。
 * @param text 原始文本
 * @param maxLen 允许的最大字符数
 * @returns 截断后的文本
 */
export function truncateText(text: string, maxLen = 22): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1)}…`;
}

/**
 * 将 Antigravity 的 toolCall 名称和参数映射为细化状态与直观中文明细。
 * @param toolName 工具名（小写下划线格式，如 read_file / run_command）
 * @param args 工具调用参数对象
 * @returns 状态、明细文案与是否需用户确认标记
 */
export function mapToolCallToPetState(
  toolName: string,
  args?: Record<string, unknown>,
): ToolMappingResult {
  const name = (toolName || "").toLowerCase();
  const safeArgs = args ?? {};

  // 需要用户回答或确认的工具
  if (name === "ask_question" || name.includes("ask_user")) {
    return {
      state: "needs_input",
      detail: "等待回复问题",
      needsAttention: true,
    };
  }

  // 读取 / 查看类工具
  if (
    name === "read_file" ||
    name === "view_file" ||
    name === "view_file_outline" ||
    name === "view_code_item" ||
    name === "read_resource"
  ) {
    const file = basenameOf(safeArgs.Path ?? safeArgs.AbsolutePath ?? safeArgs.path);
    return {
      state: "reading",
      detail: file ? `读取 ${truncateText(file, 18)}` : "读取文件",
      needsAttention: false,
    };
  }

  // 编写 / 修改类工具
  if (
    name === "edit_file" ||
    name === "write_file" ||
    name === "write_to_file" ||
    name === "replace_file_content" ||
    name === "multi_replace_file_content"
  ) {
    const file = basenameOf(safeArgs.Path ?? safeArgs.TargetFile ?? safeArgs.path);
    const verb = name.startsWith("write") ? "写入" : "编辑";
    return {
      state: "coding",
      detail: file ? `${verb} ${truncateText(file, 18)}` : `${verb}代码`,
      needsAttention: false,
    };
  }

  // 终端命令执行类工具
  if (name === "run_command" || name === "send_command_input") {
    const summary =
      typeof safeArgs.toolSummary === "string" && safeArgs.toolSummary.trim()
        ? safeArgs.toolSummary.trim()
        : typeof safeArgs.CommandLine === "string"
          ? safeArgs.CommandLine.trim()
          : "";
    return {
      state: "command",
      detail: summary ? `运行 ${truncateText(summary, 18)}` : "运行终端命令",
      needsAttention: false,
    };
  }

  // 搜索 / 浏览器 / 检索类工具
  if (
    name === "search_web" ||
    name === "grep_search" ||
    name === "find_by_name" ||
    name === "list_dir" ||
    name.startsWith("browser_") ||
    name.includes("search")
  ) {
    const query =
      typeof safeArgs.query === "string"
        ? safeArgs.query
        : typeof safeArgs.Query === "string"
          ? safeArgs.Query
          : "";
    return {
      state: "searching",
      detail: query ? `搜索 ${truncateText(query, 18)}` : "检索信息",
      needsAttention: false,
    };
  }

  // 子代理 / 工作流调度
  if (name === "invoke_subagent" || name === "run_workflow" || name === "swarm") {
    const role =
      typeof safeArgs.Role === "string"
        ? safeArgs.Role
        : typeof safeArgs.TypeName === "string"
          ? safeArgs.TypeName
          : "";
    return {
      state: "subagent",
      detail: role ? `调度 ${truncateText(role, 16)}` : "子代理协作中",
      needsAttention: false,
    };
  }

  return {
    state: "running",
    detail: name ? `执行 ${truncateText(name, 18)}` : "执行任务中",
    needsAttention: false,
  };
}
