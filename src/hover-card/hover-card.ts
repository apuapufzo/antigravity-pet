/**
 * 悬停指标浮卡渲染器（hover-card.html）
 * 按用户在主界面勾选的开关动态呈现配额、响应耗时、均速、Token 用量与模型，
 * 并自动根据实际渲染高度通知主进程调整窗口尺寸，保证所有条目完整对齐展示。
 */

import { getBridge, installRendererErrorReporter } from "../shared/bridge";
import type {
  AppConfig,
  CompanionGrowthSnapshot,
  MetricsSnapshot,
  PetStatePayload,
} from "../shared/protocol";
import { STATE_COLORS, STATE_LABELS } from "../shared/tool-labels";

const bridge = getBridge();
installRendererErrorReporter("hover-card");
const cardEl = document.getElementById("hover-card") as HTMLDivElement;
const dotEl = document.getElementById("hc-dot") as HTMLSpanElement;
const stateEl = document.getElementById("hc-state") as HTMLSpanElement;
const modelEl = document.getElementById("hc-model") as HTMLSpanElement;
const rowsEl = document.getElementById("hc-rows") as HTMLDivElement;

let config: AppConfig | null = null;
let metrics: MetricsSnapshot | null = null;
let growth: CompanionGrowthSnapshot | null = null;
let petState: PetStatePayload | null = null;
let lastRowsHtml: string | null = null;

/**
 * 格式化数字为紧凑 Token 文本。
 * @param n Token 数
 * @returns 格式化字符串
 */
function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * 测量浮卡真实内容高度并同步主进程调整浮窗尺寸。
 * @returns 无返回值
 */
function syncWindowHeight(): void {
  window.requestAnimationFrame(() => {
    const rect = cardEl.getBoundingClientRect();
    if (rect.height > 0) {
      // 上下 margin 共 8px + 阴影安全余量 6px
      void bridge.resizeHoverCard(rect.height + 14);
    }
  });
}

/**
 * 将配额重置 ISO 时间格式化为“多久后重置 · 具体时刻”（如 1h40m 后重置 · 15:13）。
 * @param resetAt ISO 时间字符串
 * @returns 紧凑重置提示，无有效时间时返回空串
 */
function fmtResetSub(resetAt?: string): string {
  if (!resetAt) return "";
  const ts = Date.parse(resetAt);
  if (!Number.isFinite(ts)) return "";
  const now = new Date();
  const target = new Date(ts);
  const diffMin = Math.ceil((ts - now.getTime()) / 60000);
  let rel = "即将重置";
  if (diffMin > 0 && diffMin < 60) {
    rel = `${diffMin}m 后重置`;
  } else if (diffMin >= 60 && diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    rel = m > 0 ? `${h}h${m}m 后重置` : `${h}h 后重置`;
  } else if (diffMin >= 24 * 60) {
    const d = Math.floor(diffMin / (24 * 60));
    const h = Math.floor((diffMin % (24 * 60)) / 60);
    rel = h > 0 ? `${d}d${h}h 后重置` : `${d}d 后重置`;
  }
  const sameDay =
    now.getFullYear() === target.getFullYear() &&
    now.getMonth() === target.getMonth() &&
    now.getDate() === target.getDate();
  const hh = String(target.getHours()).padStart(2, "0");
  const mm = String(target.getMinutes()).padStart(2, "0");
  const clock = sameDay
    ? `${hh}:${mm}`
    : `${String(target.getMonth() + 1).padStart(2, "0")}/${String(target.getDate()).padStart(2, "0")} ${hh}:${mm}`;
  return `${rel} · ${clock}`;
}

/**
 * 根据当前指标与配置重绘浮卡内容。
 * @param force 是否忽略隐藏状态强制渲染（用于首次加载预填充，避免首帧闪烁）
 * @returns 无返回值
 */
function render(force = false): void {
  if (!config || (!force && document.hidden)) return;
  const st = petState?.state ?? "idle";
  dotEl.style.background = STATE_COLORS[st] || "#8e8e93";
  stateEl.textContent = petState?.detailText || STATE_LABELS[st];

  const mCfg = config.metrics;
  const model = metrics?.currentSession.model;
  modelEl.style.display = mCfg.showModelInHover ? "inline-block" : "none";
  modelEl.textContent = model || "暂无模型";
  modelEl.title = model || "";

  const quotaRows: string[] = [];
  const metricRows: string[] = [];

  if (mCfg.showQuotaInHover) {
    const hiddenGroups = new Set(mCfg.hiddenQuotaGroups ?? []);
    const visibleItems = (metrics?.quota.items ?? []).filter((item) => !hiddenGroups.has(item.group));
    if (metrics?.quota.loading && visibleItems.length === 0) {
      quotaRows.push(
        `<div class="row"><span class="row-label">账号配额</span><span class="row-val">刷新中…</span></div>`,
      );
    } else if (visibleItems.length > 0) {
      for (const item of visibleItems) {
        const g = /gemini/i.test(item.group)
          ? "Gemini"
          : /claude|gpt/i.test(item.group)
            ? "Claude / GPT"
            : item.group.replace(/\s+models$/i, "").trim();
        const w = /five\s*hour|5\s*h/i.test(item.label)
          ? "5h 配额"
          : /week/i.test(item.label)
            ? "周配额"
            : /day|24\s*h|daily/i.test(item.label)
              ? "日配额"
              : item.label.replace(/\s*limit\s*remaining/i, "").trim();
        const cls = item.remainingPercent <= 15 ? "danger" : item.remainingPercent <= 40 ? "warn" : "";
        const resetSub = fmtResetSub(item.resetAt);
        quotaRows.push(`
          <div class="quota-block">
            <div class="row">
              <span class="row-label">${g} ${w}</span>
              <div class="quota-bar-wrap">
                <div class="quota-bar"><div class="quota-fill ${cls}" style="width:${item.remainingPercent}%"></div></div>
                <span class="row-val quota-pct">${item.remainingPercent}%</span>
              </div>
            </div>
            ${resetSub ? `<div class="quota-reset-sub">${resetSub}</div>` : ""}
          </div>
        `);
      }
    } else if (metrics && metrics.quota.items.length > 0 && visibleItems.length === 0) {
      quotaRows.push(
        `<div class="row"><span class="row-label">账号配额</span><span class="row-val">已全部隐藏</span></div>`,
      );
    } else {
      quotaRows.push(
        `<div class="row"><span class="row-label">账号配额</span><span class="row-val">${metrics?.quota.error ? "获取失败" : "暂无数据"}</span></div>`,
      );
    }
  }

  if (mCfg.showContextInHover !== false) {
    const cs = metrics?.currentSession;
    const used = cs?.contextUsedTokens;
    const limit = cs?.contextLimitTokens;
    const pct = cs?.contextUsagePercent;
    if (used != null && used > 0 && limit != null && limit > 0 && pct != null) {
      const cls = pct >= 85 ? "danger" : pct >= 60 ? "warn" : "";
      metricRows.push(`
        <div class="row">
          <span class="row-label">当前上下文</span>
          <div class="quota-bar-wrap">
            <div class="quota-bar"><div class="quota-fill ${cls}" style="width:${Math.min(100, pct)}%"></div></div>
            <span class="row-val" style="min-width:82px;">${fmtTok(used)} (${pct.toFixed(1)}%)</span>
          </div>
        </div>
      `);
    } else if (used != null && used > 0) {
      metricRows.push(
        `<div class="row"><span class="row-label">当前上下文</span><span class="row-val">${fmtTok(used)}</span></div>`,
      );
    } else {
      metricRows.push(
        `<div class="row"><span class="row-label">当前上下文</span><span class="row-val">—</span></div>`,
      );
    }
  }

  if (mCfg.showLatencyInHover) {
    const ms = metrics?.currentSession.firstResponseMs;
    const val = ms != null ? `${(ms / 1000).toFixed(2)}s` : "—";
    metricRows.push(
      `<div class="row"><span class="row-label">响应耗时</span><span class="row-val">${val}</span></div>`,
    );
  }

  if (mCfg.showSpeedInHover) {
    const spd = metrics?.currentSession.lastTokensPerSec;
    const val = spd != null ? `${spd} tok/s` : "—";
    metricRows.push(
      `<div class="row"><span class="row-label">生成均速</span><span class="row-val">${val}</span></div>`,
    );
  }

  if (mCfg.showTokensInHover) {
    const cs = metrics?.currentSession.tokens;
    const csTotal = cs ? cs.inputTokens + cs.cacheReadTokens + cs.outputTokens : 0;
    const csText = cs ? `${fmtTok(csTotal)} (缓存 ${cs.cacheHitRate}%)` : "—";
    metricRows.push(
      `<div class="row"><span class="row-label">会话用量</span><span class="row-val">${csText}</span></div>`,
    );
    const td = metrics?.today;
    const tdTotal = td ? td.inputTokens + td.cacheReadTokens + td.outputTokens : 0;
    const tdText = td ? `${fmtTok(tdTotal)} (${td.turns} 次)` : "0";
    metricRows.push(
      `<div class="row"><span class="row-label">今日累计</span><span class="row-val">${tdText}</span></div>`,
    );
  }

  if (config.growth?.enabled && config.growth?.showInHoverCard && growth) {
    const safeTip = growth.titleReason.replace(/"/g, "&quot;");
    metricRows.push(`
      <div class="row" title="${safeTip}">
        <span class="row-label">伴侣成长</span>
        <div class="quota-bar-wrap">
          <div class="growth-badge-wrap">
            <span class="growth-lv-mini">Lv.${growth.level}</span>
            <span class="growth-title-mini">${growth.title}</span>
          </div>
          <div class="quota-bar mini"><div class="quota-fill growth" style="width:${Math.min(100, growth.progressPercent)}%"></div></div>
        </div>
      </div>
    `);
  }

  const allParts: string[] = [];
  if (quotaRows.length > 0) allParts.push(...quotaRows);
  if (quotaRows.length > 0 && metricRows.length > 0) {
    allParts.push(`<div class="rows-divider"></div>`);
  }
  if (metricRows.length > 0) allParts.push(...metricRows);

  if (allParts.length === 0) {
    allParts.push(
      `<div class="row"><span class="row-label">提示</span><span class="row-val">已在设置中关闭指标显示</span></div>`,
    );
  }

  const nextHtml = allParts.join("");
  if (nextHtml !== lastRowsHtml) {
    lastRowsHtml = nextHtml;
    rowsEl.innerHTML = nextHtml;
    syncWindowHeight();
  }
}

document.getElementById("btn-host")?.addEventListener("click", () => {
  void bridge.activateHost();
});
document.getElementById("btn-refresh")?.addEventListener("click", () => {
  void bridge.refreshQuota();
});
document.getElementById("btn-main")?.addEventListener("click", () => {
  void bridge.showMainWindow();
});
window.addEventListener("focus", () => {
  render(true);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) render();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    void bridge.closeCurrentWindow();
  }
});

/**
 * 初始化悬停指标浮卡并监听实时数据。
 * @returns Promise<void>
 */
async function bootstrap(): Promise<void> {
  [config, metrics, petState, growth] = await Promise.all([
    bridge.getConfig(),
    bridge.getMetrics(),
    bridge.getPetState(),
    bridge.getGrowth(),
  ]);
  render(true);

  bridge.onConfigUpdate((next) => {
    config = next;
    render();
  });
  bridge.onMetricsUpdate((next) => {
    metrics = next;
    render();
  });
  bridge.onGrowthUpdate((next) => {
    growth = next;
    render();
  });
  bridge.onStateUpdate((next) => {
    petState = next;
    render();
  });
}

void bootstrap();
