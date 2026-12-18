/**
 * 等待确认与工具审批弹窗控制器（request.html）
 * 支持双模式：
 * 1. question 模式：采用单题分页预览（‹ 1 / N ›）展示 ask_question 问题及全部选项，
 *    翻页不触发跳转，点击问题/选项或底部按钮一键切到宿主窗口提交；
 * 2. approval 模式：展示 PreToolUse 命令/文件路径及倒计时，支持直接点选「允许执行 / 拒绝 / 交给宿主」。
 */

import { getBridge } from "../shared/bridge";
import type { AttentionQuestionItem, PendingAttentionPayload } from "../shared/protocol";

const bridge = getBridge();
const cardEl = document.getElementById("req-card") as HTMLDivElement;
const badgeEl = document.getElementById("req-badge") as HTMLSpanElement;
const previewTagEl = document.getElementById("req-preview-tag") as HTMLSpanElement;
const countdownEl = document.getElementById("req-countdown") as HTMLSpanElement;
const projEl = document.getElementById("req-proj") as HTMLSpanElement;
const pagerEl = document.getElementById("q-pager") as HTMLDivElement;
const pagerTotalEl = document.getElementById("q-pager-total") as HTMLSpanElement;
const pageIndEl = document.getElementById("q-page-ind") as HTMLSpanElement;
const prevBtn = document.getElementById("btn-q-prev") as HTMLButtonElement;
const nextBtn = document.getElementById("btn-q-next") as HTMLButtonElement;
const bodyEl = document.getElementById("req-body") as HTMLDivElement;
const actionsQuestionEl = document.getElementById("actions-question") as HTMLDivElement;
const actionsApprovalEl = document.getElementById("actions-approval") as HTMLDivElement;

let currentPayload: PendingAttentionPayload | null = null;
let currentQuestionItems: AttentionQuestionItem[] = [];
let currentQuestionIdx = 0;
let countdownTimer: number | null = null;

/**
 * 转义 HTML 特殊字符，防止工具入参或命令中的尖括号破坏 DOM。
 * @param text 原始文本
 * @returns 安全 HTML 字符串
 */
function escHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 清理倒计时定时器。
 * @returns 无返回值
 */
function stopCountdown(): void {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  countdownEl.classList.remove("visible");
  countdownEl.textContent = "";
}

/**
 * 启动工具审批倒计时显示。
 * @param expiresAt 截止时间戳（ms）
 * @returns 无返回值
 */
function startCountdown(expiresAt: number): void {
  stopCountdown();
  const update = () => {
    const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    countdownEl.textContent = `${left}s`;
    countdownEl.classList.add("visible");
    if (left <= 0) {
      stopCountdown();
    }
  };
  update();
  countdownTimer = window.setInterval(update, 1000);
}

/**
 * 按渲染后的内容高度通知主进程精准调整窗口尺寸。
 * @returns 无返回值
 */
function syncWindowHeight(): void {
  requestAnimationFrame(() => {
    const h = Math.ceil(cardEl.getBoundingClientRect().height) + 12;
    void bridge.resizeAttentionWindow(h);
  });
}

/**
 * 渲染当前分页指向的单道提问与全部选项（方案 A：单题分页预览）。
 * @returns 无返回值
 */
function renderActiveQuestionPage(): void {
  const total = currentQuestionItems.length;
  if (total === 0) return;
  currentQuestionIdx = Math.max(0, Math.min(total - 1, currentQuestionIdx));
  const item = currentQuestionItems[currentQuestionIdx];

  if (total > 1) {
    pagerEl.classList.add("visible");
    pagerTotalEl.textContent = `共 ${total} 个待选问题`;
    pageIndEl.textContent = `${currentQuestionIdx + 1} / ${total}`;
    prevBtn.disabled = currentQuestionIdx <= 0;
    nextBtn.disabled = currentQuestionIdx >= total - 1;
  } else {
    pagerEl.classList.remove("visible");
  }

  const multiBadge = item.multiSelect ? `<span class="q-multi">多选</span>` : "";
  const optsHtml =
    item.options.length > 0
      ? `<div class="q-options">${item.options
          .map((opt, idx) => {
            const isRec = /\(recommended\)|推荐/i.test(opt);
            return `<div class="q-opt${isRec ? " recommended" : ""}"><span class="q-opt-idx">${idx + 1}.</span><span>${escHtml(opt)}</span></div>`;
          })
          .join("")}</div>`
      : "";

  bodyEl.innerHTML = `
    <div class="q-block">
      <div class="q-title">${escHtml(item.question)}${multiBadge}</div>
      ${optsHtml}
    </div>
    <div class="q-hint">点击上方内容或按钮将切回宿主窗口提交</div>
  `;
  syncWindowHeight();
}

/**
 * 渲染待确认 / 工具审批内容。
 * @param payload 待确认载荷
 * @returns 无返回值
 */
function render(payload: PendingAttentionPayload | null): void {
  const isNewId = payload?.id !== currentPayload?.id;
  currentPayload = payload;
  stopCountdown();
  if (!payload) return;

  const isApproval = payload.mode === "approval";
  cardEl.classList.toggle("mode-approval", isApproval);
  previewTagEl.style.display = payload.isPreview ? "inline-block" : "none";
  projEl.textContent = payload.project || "Antigravity";
  actionsQuestionEl.style.display = isApproval ? "none" : "flex";
  actionsApprovalEl.style.display = isApproval ? "flex" : "none";

  if (isApproval) {
    pagerEl.classList.remove("visible");
    currentQuestionItems = [];
    badgeEl.innerHTML = `<span class="dot"></span>工具审批 · ${escHtml(payload.toolName)}`;
    bodyEl.classList.remove("clickable");
    bodyEl.title = "";
    const cwdHtml = payload.cwd
      ? `<div class="cwd-line" title="${escHtml(payload.cwd)}">目录：${escHtml(payload.cwd)}</div>`
      : "";
    bodyEl.innerHTML = `
      <div class="q-title">${escHtml(payload.summary)}</div>
      <div class="cmd-box">${escHtml(payload.commandPreview || payload.toolName)}</div>
      ${cwdHtml}
    `;
    if (payload.expiresAt) {
      startCountdown(payload.expiresAt);
    }
    syncWindowHeight();
  } else {
    badgeEl.innerHTML = `<span class="dot"></span>等待你的选择 / 回复`;
    bodyEl.classList.add("clickable");
    bodyEl.title = "点击直接切到 Antigravity 窗口提交";

    currentQuestionItems =
      payload.questionItems && payload.questionItems.length > 0
        ? payload.questionItems
        : payload.questions && payload.questions.length > 0
          ? payload.questions.map((q) => ({ question: q, options: [] as string[] }))
          : [{ question: payload.summary || "Antigravity 正在等待你的回复或确认", options: [] as string[] }];

    if (isNewId) {
      currentQuestionIdx = 0;
    }
    renderActiveQuestionPage();
  }
}

/**
 * 切回宿主窗口处理提问并关闭提醒卡。
 * @returns Promise<void>
 */
async function jumpToHost(): Promise<void> {
  if (!currentPayload) return;
  if (!currentPayload.isPreview) {
    await bridge.activateHost(currentPayload.client);
  }
  await bridge.dismissAttention();
}

prevBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (currentQuestionIdx > 0) {
    currentQuestionIdx -= 1;
    renderActiveQuestionPage();
  }
});

nextBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (currentQuestionIdx < currentQuestionItems.length - 1) {
    currentQuestionIdx += 1;
    renderActiveQuestionPage();
  }
});

window.addEventListener("keydown", (e) => {
  if (!currentPayload || currentPayload.mode !== "question" || currentQuestionItems.length <= 1) return;
  if (e.key === "ArrowLeft" && currentQuestionIdx > 0) {
    currentQuestionIdx -= 1;
    renderActiveQuestionPage();
  } else if (e.key === "ArrowRight" && currentQuestionIdx < currentQuestionItems.length - 1) {
    currentQuestionIdx += 1;
    renderActiveQuestionPage();
  }
});

bodyEl.addEventListener("click", () => {
  if (currentPayload && currentPayload.mode === "question") {
    void jumpToHost();
  }
});

document.getElementById("btn-go")?.addEventListener("click", () => {
  void jumpToHost();
});

document.getElementById("btn-later")?.addEventListener("click", () => {
  void bridge.dismissAttention();
});

document.getElementById("btn-allow")?.addEventListener("click", () => {
  if (!currentPayload) return;
  void bridge.decideAttention(currentPayload.id, "allow");
});

document.getElementById("btn-deny")?.addEventListener("click", () => {
  if (!currentPayload) return;
  void bridge.decideAttention(currentPayload.id, "deny", "用户在桌宠弹窗拒绝执行");
});

document.getElementById("btn-ask-host")?.addEventListener("click", () => {
  if (!currentPayload) return;
  void bridge.decideAttention(currentPayload.id, "ask", "转交宿主窗口确认");
});

/**
 * 初始化读取当前待确认项并订阅后续更新。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  const pending = await bridge.getPendingAttention();
  render(pending);
  bridge.onAttentionUpdate((next) => render(next));
}

void bootstrap();
