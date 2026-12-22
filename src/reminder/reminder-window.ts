/**
 * 定时事件到点专属浮窗控制器
 * 展示在桌宠上方，常驻直至用户点选「知道了」或「5 分钟后」，支持多条并发队列依次处理。
 */

import { getBridge, installRendererErrorReporter } from "../shared/bridge";
import type { ActiveReminderAlert, ReminderRepeat } from "../shared/protocol";

const bridge = getBridge();
installRendererErrorReporter("reminder");

const cardEl = document.getElementById("rem-card") as HTMLDivElement;
const countPillEl = document.getElementById("rem-count-pill") as HTMLSpanElement;
const tagPillEl = document.getElementById("rem-tag-pill") as HTMLSpanElement;
const timeEl = document.getElementById("rem-time") as HTMLSpanElement;
const titleEl = document.getElementById("rem-title") as HTMLDivElement;
const noteEl = document.getElementById("rem-note") as HTMLDivElement;
const repeatEl = document.getElementById("rem-repeat") as HTMLSpanElement;
const subEl = document.getElementById("rem-sub") as HTMLSpanElement;
const btnSnooze = document.getElementById("btn-snooze") as HTMLButtonElement;
const btnAck = document.getElementById("btn-ack") as HTMLButtonElement;
const btnClose = document.getElementById("btn-close") as HTMLButtonElement;

const REPEAT_LABELS: Record<ReminderRepeat, string> = {
  none: "单次提醒",
  daily: "每天重复",
  weekdays: "工作日重复",
  weekly: "每周重复",
};

let activeAlerts: ActiveReminderAlert[] = [];

/**
 * 格式化时间戳为紧凑 HH:mm（跨天附带 M/D）。
 * @param ts 时间戳（ms）
 * @returns 格式化时间字符串
 */
function formatScheduledTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/**
 * 按当前卡片真实高度请求主进程动态调整浮窗尺寸。
 * @returns 无返回值
 */
function syncWindowHeight(): void {
  requestAnimationFrame(() => {
    const h = Math.ceil(cardEl.getBoundingClientRect().height) + 12;
    void bridge.resizeReminderWindow(h);
  });
}

/**
 * 渲染当前队列首条待处理的到点提醒。
 * @param alerts 当前活跃提醒数组
 * @returns 无返回值
 */
function renderAlerts(alerts: ActiveReminderAlert[]): void {
  activeAlerts = Array.isArray(alerts) ? alerts : [];
  const head = activeAlerts[0];
  if (!head) return;

  if (activeAlerts.length > 1) {
    countPillEl.hidden = false;
    countPillEl.textContent = `1 / ${activeAlerts.length}`;
  } else {
    countPillEl.hidden = true;
  }

  if (head.isPreview) {
    tagPillEl.hidden = false;
    tagPillEl.className = "pill preview";
    tagPillEl.textContent = "预览";
  } else if (head.missedMinutes && head.missedMinutes > 0) {
    tagPillEl.hidden = false;
    tagPillEl.className = "pill missed";
    tagPillEl.textContent = `合盖错过 ${head.missedMinutes} 分钟`;
  } else {
    tagPillEl.hidden = true;
  }

  timeEl.textContent = formatScheduledTime(head.scheduledAt);
  titleEl.textContent = head.title;
  noteEl.textContent = head.note || "";
  repeatEl.textContent = REPEAT_LABELS[head.repeat] || "单次提醒";
  subEl.textContent = head.isPreview ? "试看效果 · 点选任意按钮关闭" : "准点提醒 · 点选后收起";

  syncWindowHeight();
}

/**
 * 响应用户点击「知道了」或关闭按钮。
 * @returns Promise<void>
 */
async function handleDismiss(): Promise<void> {
  const head = activeAlerts[0];
  if (!head) return;
  await bridge.dismissReminderAlert(head.id);
}

/**
 * 响应用户点击「5 分钟后」延后提醒。
 * @returns Promise<void>
 */
async function handleSnooze(): Promise<void> {
  const head = activeAlerts[0];
  if (!head) return;
  await bridge.snoozeReminderAlert(head.id, 5);
}

/**
 * 初始化浮窗事件监听与首帧拉取。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  btnAck.addEventListener("click", () => void handleDismiss());
  btnClose.addEventListener("click", () => void handleDismiss());
  btnSnooze.addEventListener("click", () => void handleSnooze());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      void handleDismiss();
    } else if (e.key === "Enter") {
      e.preventDefault();
      void handleDismiss();
    }
  });

  bridge.onReminderAlertsUpdate((alerts) => {
    renderAlerts(alerts);
  });

  const initial = await bridge.getActiveReminderAlerts();
  renderAlerts(initial);
}

void bootstrap();
