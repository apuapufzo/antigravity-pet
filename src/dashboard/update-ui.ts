/**
 * 主界面版本更新 UI 控制器（左上角更新提醒胶囊 + 设置页开关与状态 + 混合 A/B 更新弹窗）
 *
 * 混合方案 A + B：
 * - A：展示版本号对比与更新日志，支持一键跳转浏览器打开 GitHub Release 页面下载；
 * - B：支持应用内直接下载匹配当前架构的 .dmg 到下载目录，实时展示进度/支持取消，下完自动挂载打开安装。
 */

import { getBridge } from "../shared/bridge";
import type { UpdateStatusSnapshot } from "../shared/protocol";

const bridge = getBridge();

/**
 * 格式化字节大小为人类可读文本。
 * @param bytes 字节数
 * @returns 如 "96.4 MB" 或 "512 KB"
 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * 格式化 ISO 发布时间为简明本地日期。
 * @param iso ISO 时间字符串
 * @returns 如 "2026/12/19"
 */
function formatPublishDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

/**
 * 格式化上次检查时间为 HH:mm。
 * @param ts 毫秒时间戳
 * @returns 如 "15:24"
 */
function formatCheckClock(ts: number | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 以纯文本 DOM 安全渲染 Release 更新日志（拒绝 innerHTML 注入风险）。
 * @param container 日志容器
 * @param notes GitHub Release body 原始文本
 * @returns 无返回值
 */
function renderReleaseNotes(container: HTMLElement, notes: string): void {
  container.textContent = "";
  const raw = notes.trim();
  if (!raw) {
    const empty = document.createElement("p");
    empty.className = "upd-note-p muted";
    empty.textContent = "本次版本包含功能优化与问题修复，完整变更可前往 GitHub Release 页面查看。";
    container.appendChild(empty);
    return;
  }

  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#{1,4}\s+/.test(line)) {
      const heading = document.createElement("div");
      heading.className = "upd-note-h";
      heading.textContent = line.replace(/^#{1,4}\s+/, "");
      container.appendChild(heading);
      continue;
    }

    if (/^[-*•]\s+/.test(line)) {
      const item = document.createElement("div");
      item.className = "upd-note-li";
      item.textContent = `· ${line.replace(/^[-*•]\s+/, "").replace(/\*\*(.*?)\*\*/g, "$1")}`;
      container.appendChild(item);
      continue;
    }

    const p = document.createElement("p");
    p.className = "upd-note-p";
    p.textContent = line.replace(/\*\*(.*?)\*\*/g, "$1");
    container.appendChild(p);
  }
}

export interface UpdateUiController {
  syncAutoCheckToggle: (autoCheck: boolean) => void;
}

/**
 * 初始化主界面的版本更新入口、设置开关与更新详情弹窗。
 * @param opts 回调配置（自动检查开关变更时写回 AppConfig）
 * @returns 控制器实例
 */
export function initUpdateUi(opts: {
  onAutoCheckChange: (autoCheck: boolean) => void;
}): UpdateUiController {
  const sidebarBtn = document.getElementById("sidebar-update-btn") as HTMLButtonElement | null;
  const sidebarLabel = document.getElementById("sidebar-update-label");
  const versionBadge = document.getElementById("ui-app-version");
  const autoCheckEl = document.getElementById("ui-update-auto-check") as HTMLInputElement | null;
  const statusTextEl = document.getElementById("ui-update-status-text");
  const btnCheck = document.getElementById("btn-check-update") as HTMLButtonElement | null;
  const btnOpenModal = document.getElementById("btn-open-update-modal") as HTMLButtonElement | null;
  const btnManualDownload = document.getElementById(
    "btn-manual-download-release",
  ) as HTMLButtonElement | null;
  const btnErrorManualDownload = document.getElementById(
    "btn-error-manual-download",
  ) as HTMLButtonElement | null;

  const backdrop = document.getElementById("upd-backdrop");
  const titleEl = document.getElementById("upd-title");
  const metaEl = document.getElementById("upd-meta");
  const pubDateEl = document.getElementById("upd-pub-date");
  const notesBodyEl = document.getElementById("upd-notes-body");
  const dlBoxEl = document.getElementById("upd-dl-box");
  const dlStatusEl = document.getElementById("upd-dl-status");
  const dlBytesEl = document.getElementById("upd-dl-bytes");
  const progressFillEl = document.getElementById("upd-progress-fill") as HTMLElement | null;
  const dlTipEl = document.getElementById("upd-dl-tip");
  const btnClose = document.getElementById("upd-btn-close") as HTMLButtonElement | null;
  const btnIgnore = document.getElementById("upd-btn-ignore") as HTMLButtonElement | null;
  const btnBrowser = document.getElementById("upd-btn-browser") as HTMLButtonElement | null;
  const btnDownload = document.getElementById("upd-btn-download") as HTMLButtonElement | null;

  let currentStatus: UpdateStatusSnapshot | null = null;
  let lastRenderedNotesTag = "";

  const openModal = (): void => {
    if (!backdrop || !currentStatus?.release) return;
    backdrop.hidden = false;
    renderModal(currentStatus);
  };

  const closeModal = (): void => {
    if (!backdrop) return;
    backdrop.hidden = true;
  };

  const renderModal = (snap: UpdateStatusSnapshot): void => {
    const rel = snap.release;
    if (!rel) return;

    if (titleEl) {
      titleEl.textContent = rel.name && rel.name !== rel.tagName ? rel.name : `发现新版本 v${rel.version}`;
    }
    if (metaEl) {
      const sizeStr = rel.dmgAsset?.size ? ` · DMG ${formatBytes(rel.dmgAsset.size)}` : "";
      metaEl.textContent = `当前 v${snap.currentVersion} → 最新 v${rel.version}${sizeStr}`;
    }
    if (pubDateEl) {
      pubDateEl.textContent = formatPublishDate(rel.publishedAt);
    }
    if (notesBodyEl && lastRenderedNotesTag !== `${rel.tagName}:${rel.notes.length}`) {
      lastRenderedNotesTag = `${rel.tagName}:${rel.notes.length}`;
      renderReleaseNotes(notesBodyEl, rel.notes);
    }

    const dl = snap.download;
    if (dlBoxEl && dlStatusEl && dlBytesEl && progressFillEl && dlTipEl) {
      const showDlBox = dl.state !== "idle";
      dlBoxEl.hidden = !showDlBox;
      dlBoxEl.dataset.state = dl.state;

      if (dl.state === "downloading") {
        dlStatusEl.textContent = "正在下载 DMG 安装包…";
        dlBytesEl.textContent =
          dl.totalBytes > 0
            ? `${formatBytes(dl.receivedBytes)} / ${formatBytes(dl.totalBytes)} (${dl.percent}%)`
            : formatBytes(dl.receivedBytes);
        progressFillEl.style.width = `${Math.max(2, Math.min(100, dl.percent))}%`;
        dlTipEl.hidden = true;
        dlTipEl.textContent = "";
      } else if (dl.state === "downloaded") {
        dlStatusEl.textContent = "下载完成，已自动挂载打开安装包";
        dlBytesEl.textContent = dl.totalBytes > 0 ? formatBytes(dl.totalBytes) : "100%";
        progressFillEl.style.width = "100%";
        dlTipEl.hidden = false;
        dlTipEl.textContent =
          dl.error ||
          "将窗口中的 Antigravity Pet 拖入「应用程序」覆盖即可完成升级；若系统首次提示无法验证开发者，可右键打开或参阅仓库说明。";
      } else if (dl.state === "cancelled") {
        dlStatusEl.textContent = "已取消应用内下载";
        dlBytesEl.textContent = "—";
        progressFillEl.style.width = "0%";
        dlTipEl.hidden = true;
      } else if (dl.state === "error") {
        dlStatusEl.textContent = "下载未完成";
        dlBytesEl.textContent = "失败";
        progressFillEl.style.width = "0%";
        dlTipEl.hidden = false;
        dlTipEl.textContent = dl.error || "网络连接异常，可点击重试或改用浏览器下载。";
      }
    }

    if (btnDownload) {
      if (!rel.dmgAsset) {
        btnDownload.hidden = true;
      } else {
        btnDownload.hidden = false;
        if (dl.state === "downloading") {
          btnDownload.textContent = "取消下载";
          btnDownload.className = "btn-secondary upd-cancel-btn";
        } else if (dl.state === "downloaded") {
          btnDownload.textContent = "重新打开 DMG";
          btnDownload.className = "btn-primary";
        } else {
          btnDownload.textContent =
            dl.state === "error" ? "重试下载 DMG" : "直接下载 DMG 安装";
          btnDownload.className = "btn-primary";
        }
      }
    }

    if (btnIgnore) {
      btnIgnore.hidden = dl.state === "downloading" || snap.isIgnored;
    }
  };

  const renderAll = (snap: UpdateStatusSnapshot): void => {
    currentStatus = snap;

    if (versionBadge) {
      versionBadge.textContent = `v${snap.currentVersion}`;
    }

    // 1. 左上角更新提醒按钮（无更新或已忽略时彻底隐藏，零占位）
    if (sidebarBtn && sidebarLabel) {
      const isDlActive = snap.download.state === "downloading";
      const isDlReady = snap.download.state === "downloaded";
      const shouldShow = Boolean(snap.release) && (snap.hasUpdate || isDlActive || isDlReady);
      sidebarBtn.hidden = !shouldShow;
      sidebarBtn.classList.toggle("is-downloading", isDlActive);
      sidebarBtn.classList.toggle("is-ready", isDlReady);

      if (shouldShow && snap.release) {
        if (isDlActive) {
          sidebarLabel.textContent = `下载中 ${snap.download.percent}%`;
          sidebarBtn.title = `正在下载 v${snap.release.version}（点击查看进度）`;
        } else if (isDlReady) {
          sidebarLabel.textContent = `安装 v${snap.release.version}`;
          sidebarBtn.title = `v${snap.release.version} 已下载就绪，点击打开安装`;
        } else {
          sidebarLabel.textContent = `发现新版 v${snap.release.version}`;
          sidebarBtn.title = `发现新版本 v${snap.release.version}，点击查看更新日志并下载`;
        }
      }
    }

    // 2. 设置页「应用版本与更新」状态条
    if (statusTextEl) {
      statusTextEl.className = "update-status-text";
      const clock = formatCheckClock(snap.lastCheckedAt);
      const clockSuffix = clock ? `（上次检查 ${clock}）` : "";

      if (snap.checkState === "checking") {
        statusTextEl.textContent = "正在连接 GitHub 检查新版本…";
      } else if (snap.checkState === "available" && snap.release) {
        statusTextEl.classList.add("has-update");
        statusTextEl.textContent = snap.isIgnored
          ? `发现新版本 v${snap.release.version}（已忽略，仍可点击查看）`
          : `发现新版本 v${snap.release.version}${clockSuffix}`;
      } else if (snap.checkState === "up_to_date") {
        statusTextEl.classList.add("ok");
        statusTextEl.textContent = `当前已是最新版本${clockSuffix}`;
      } else if (snap.checkState === "error") {
        statusTextEl.classList.add("err");
        statusTextEl.textContent = snap.error || "检查更新失败，请稍后重试";
      } else {
        statusTextEl.textContent = clock ? `上次检查：${clock}` : "启动时将自动静默检查新版本";
      }
    }

    if (btnCheck) {
      btnCheck.disabled = snap.checkState === "checking";
      btnCheck.textContent = snap.checkState === "checking" ? "检查中…" : "立即检查更新";
    }

    if (btnOpenModal) {
      btnOpenModal.hidden = !(snap.checkState === "available" && Boolean(snap.release));
    }

    if (btnErrorManualDownload) {
      btnErrorManualDownload.hidden = snap.checkState !== "error";
    }

    // 3. 若更新弹窗正在打开，同步刷新进度与按钮态
    if (backdrop && !backdrop.hidden && snap.release) {
      renderModal(snap);
    }
  };

  // ── 绑定交互事件 ──
  sidebarBtn?.addEventListener("click", () => openModal());
  btnOpenModal?.addEventListener("click", () => openModal());

  btnCheck?.addEventListener("click", async () => {
    const res = await bridge.checkForUpdates();
    renderAll(res);
    if (res.checkState === "available" && res.release) {
      openModal();
    }
  });

  autoCheckEl?.addEventListener("change", () => {
    opts.onAutoCheckChange(autoCheckEl.checked);
  });

  btnClose?.addEventListener("click", () => closeModal());
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && backdrop && !backdrop.hidden) {
      closeModal();
    }
  });

  btnBrowser?.addEventListener("click", () => {
    void bridge.openUpdateReleasePage();
  });
  btnManualDownload?.addEventListener("click", () => {
    void bridge.openUpdateReleasePage();
  });
  btnErrorManualDownload?.addEventListener("click", () => {
    void bridge.openUpdateReleasePage();
  });

  btnDownload?.addEventListener("click", async () => {
    if (!currentStatus) return;
    const state = currentStatus.download.state;
    if (state === "downloading") {
      await bridge.cancelUpdateDownload();
    } else if (state === "downloaded") {
      await bridge.openDownloadedUpdateDmg();
    } else {
      await bridge.downloadUpdateDmg();
    }
  });

  btnIgnore?.addEventListener("click", async () => {
    const ver = currentStatus?.release?.version;
    if (!ver) return;
    const next = await bridge.ignoreUpdateVersion(ver);
    renderAll(next);
    closeModal();
  });

  // 订阅主进程更新广播并拉取初始快照
  bridge.onUpdateStatus((snap) => renderAll(snap));
  void bridge.getUpdateStatus().then((snap) => renderAll(snap));

  return {
    syncAutoCheckToggle(autoCheck: boolean): void {
      if (autoCheckEl) {
        autoCheckEl.checked = autoCheck;
      }
    },
  };
}
