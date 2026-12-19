/**
 * 应用版本更新检查与 macOS DMG 下载器（零第三方依赖）
 *
 * 混合方案 A + B：
 * - 方案 A：通过 GitHub Releases 公开只读 API 比对语义化版本号，配合 ETag 与 12 小时冷却避免触发限流；
 * - 方案 B：支持在应用内直接流式下载适配当前芯片架构的 .dmg 到下载目录（带进度与取消），完成后自动挂载打开安装。
 */

import fs from "node:fs";
import path from "node:path";
import type {
  UpdateConfig,
  UpdateReleaseInfo,
  UpdateStatusSnapshot,
} from "../src/shared/protocol";

export const GITHUB_OWNER = "apuapufzo";
export const GITHUB_REPO = "antigravity-pet";
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_LATEST_WEB_URL = `${GITHUB_RELEASES_PAGE_URL}/latest`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

/** 自动检查冷却周期（12 小时，手动点击「立即检查」不受限制） */
export const AUTO_CHECK_COOLDOWN_MS = 12 * 60 * 60 * 1000;

/** 版本检查请求超时时间（8 秒，避免离线/弱网阻塞） */
const CHECK_TIMEOUT_MS = 8_000;

/** 下载进度 IPC 推送节流间隔（ms） */
const PROGRESS_EMIT_INTERVAL_MS = 120;

export interface GitHubReleaseAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface UpdateCacheFile {
  etag?: string;
  lastCheckedAt?: number;
  cachedRelease?: UpdateReleaseInfo | null;
}

export interface AppUpdaterOptions {
  currentVersion: string;
  cachePath: string;
  downloadsDir: string;
  arch?: string;
  getConfig: () => UpdateConfig;
  onStatusChange: (snapshot: UpdateStatusSnapshot) => void;
  openPath: (filePath: string) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
}

/**
 * 规整版本号字符串（移除前导 v/V 及首尾空格）。
 * @param raw 原始版本号（如 "v1.0.2"）
 * @returns 规范化后的版本号（如 "1.0.2"）
 */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^[vV]+/, "");
}

/**
 * 严格比对两个语义化版本号（支持主.次.补丁与预发布标识）。
 * @param a 版本号 A
 * @param b 版本号 B
 * @returns A > B 返回 1，A < B 返回 -1，相等返回 0
 */
export function compareSemver(a: string, b: string): number {
  const parse = (ver: string) => {
    const cleaned = normalizeVersion(ver);
    const [corePart, prePart = ""] = cleaned.split("-", 2);
    const core = corePart.split(".").map((n) => {
      const parsed = Number.parseInt(n, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    });
    while (core.length < 3) core.push(0);
    return { core: core.slice(0, 3), pre: prePart.trim() };
  };

  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) {
      return pa.core[i] > pb.core[i] ? 1 : -1;
    }
  }
  // 无预发布后缀的正式版高于带预发布后缀的版本（如 1.0.2 > 1.0.2-beta.1）
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre > pb.pre ? 1 : -1;
}

/**
 * 校验外部链接是否来自可信 GitHub HTTPS 域名，防止恶意重定向或非法协议。
 * @param rawUrl 待校验链接
 * @returns 是否为合法可信 GitHub HTTPS 链接
 */
export function isTrustedGitHubUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return (
      host === "github.com" ||
      host === "api.github.com" ||
      host.endsWith(".githubusercontent.com")
    );
  } catch {
    return false;
  }
}

/**
 * 清洗下载文件名，彻底剔除路径穿越字符，确保仅写入目标下载目录。
 * @param name 原始文件名
 * @returns 安全文件名
 */
export function sanitizeDownloadFilename(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._\-\s()]/g, "_").trim();
  if (!base || base === "." || base === "..") {
    return "Antigravity-Pet-update.dmg";
  }
  return base.endsWith(".dmg") ? base : `${base}.dmg`;
}

/**
 * 从 GitHub Release 资产列表中筛选最适配当前 macOS 芯片架构的 .dmg 安装包。
 * @param assets Release 资产列表
 * @param arch 目标 CPU 架构（默认当前进程 process.arch）
 * @returns 最匹配的 DMG 资产信息，若无则返回 null
 */
export function selectBestMacDmgAsset(
  assets: GitHubReleaseAssetLike[],
  arch: string = process.arch,
): UpdateReleaseInfo["dmgAsset"] {
  const dmgList = assets
    .map((item) => {
      const name = typeof item?.name === "string" ? item.name.trim() : "";
      const downloadUrl =
        typeof item?.browser_download_url === "string" ? item.browser_download_url.trim() : "";
      const size = typeof item?.size === "number" && Number.isFinite(item.size) ? item.size : 0;
      return { name, downloadUrl, size };
    })
    .filter((a) => a.name.toLowerCase().endsWith(".dmg") && isTrustedGitHubUrl(a.downloadUrl));

  if (dmgList.length === 0) return null;

  const isArm = arch === "arm64";
  const scoreAsset = (name: string): number => {
    const lower = name.toLowerCase();
    if (isArm) {
      if (lower.includes("arm64") || lower.includes("apple-silicon")) return 30;
      if (lower.includes("universal")) return 20;
      if (lower.includes("x64") || lower.includes("intel") || lower.includes("x86_64")) return 5;
      return 15;
    }
    if (lower.includes("x64") || lower.includes("intel") || lower.includes("x86_64")) return 30;
    if (lower.includes("universal")) return 20;
    if (lower.includes("arm64")) return 5;
    return 15;
  };

  dmgList.sort((a, b) => scoreAsset(b.name) - scoreAsset(a.name));
  return dmgList[0];
}

/**
 * 从 GitHub `/releases/latest` 的 302 Location 跳转地址中提取最新 tagName。
 * @param locationHeader HTTP Location 响应头（如 https://github.com/owner/repo/releases/tag/v1.0.2）
 * @returns 提取到的 tagName，无法识别时返回 null
 */
export function parseTagFromReleaseRedirect(locationHeader: string): string | null {
  if (!locationHeader) return null;
  try {
    const u = new URL(locationHeader, "https://github.com");
    if (!isTrustedGitHubUrl(u.toString())) return null;
    const match = u.pathname.match(/\/releases\/tag\/([^/?#]+)/i);
    if (!match?.[1]) return null;
    return decodeURIComponent(match[1]).trim() || null;
  } catch {
    return null;
  }
}

/**
 * 从 GitHub `/releases/expanded_assets/<tag>` 公开页面片段中提取匹配架构的 .dmg 下载资产。
 * @param html expanded_assets HTML 文本
 * @param arch 目标 CPU 架构
 * @returns 最佳匹配 DMG 资产或 null
 */
export function parseDmgAssetsFromExpandedHtml(
  html: string,
  arch: string = process.arch,
): UpdateReleaseInfo["dmgAsset"] {
  if (!html) return null;
  const hrefRe = /href="(\/[^"]+\/releases\/download\/[^"]+\.dmg)"/gi;
  const assets: GitHubReleaseAssetLike[] = [];
  let m: RegExpExecArray | null = null;
  while ((m = hrefRe.exec(html)) !== null) {
    const relHref = m[1];
    const fullUrl = `https://github.com${relHref}`;
    const rawName = decodeURIComponent(relHref.split("/").pop() || "");
    if (rawName) {
      assets.push({ name: rawName, browser_download_url: fullUrl, size: 0 });
    }
  }
  return selectBestMacDmgAsset(assets, arch);
}

/**
 * 解析并校验 GitHub `/releases/latest` 响应体。
 * @param raw 原始 JSON 对象
 * @param arch 目标芯片架构
 * @returns 规范化的新版本信息，若不合法返回 null
 */
export function parseGitHubReleasePayload(
  raw: unknown,
  arch: string = process.arch,
): UpdateReleaseInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.draft === true || obj.prerelease === true) return null;

  const tagName = typeof obj.tag_name === "string" ? obj.tag_name.trim() : "";
  const version = normalizeVersion(tagName);
  if (!version) return null;

  const htmlUrlRaw = typeof obj.html_url === "string" ? obj.html_url.trim() : "";
  const htmlUrl = isTrustedGitHubUrl(htmlUrlRaw) ? htmlUrlRaw : GITHUB_RELEASES_PAGE_URL;
  const name =
    typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : `v${version}`;
  const notes = typeof obj.body === "string" ? obj.body.trim() : "";
  const publishedAt = typeof obj.published_at === "string" ? obj.published_at : "";
  const assets = Array.isArray(obj.assets) ? (obj.assets as GitHubReleaseAssetLike[]) : [];

  return {
    version,
    tagName: tagName || `v${version}`,
    name,
    notes,
    publishedAt,
    htmlUrl,
    dmgAsset: selectBestMacDmgAsset(assets, arch),
  };
}

/**
 * 应用更新管理器：负责检查新版本、缓存 ETag、应用内下载 DMG 与挂载安装。
 */
export class AppUpdater {
  private readonly opts: AppUpdaterOptions;
  private snapshot: UpdateStatusSnapshot;
  private etag = "";
  private checkInFlight: Promise<UpdateStatusSnapshot> | null = null;
  private downloadAbort: AbortController | null = null;

  /**
   * 构造更新管理器并加载本地上次检查缓存。
   * @param opts 配置选项
   */
  constructor(opts: AppUpdaterOptions) {
    this.opts = opts;
    this.snapshot = {
      currentVersion: normalizeVersion(opts.currentVersion),
      checkState: "idle",
      lastCheckedAt: null,
      release: null,
      hasUpdate: false,
      isIgnored: false,
      download: {
        state: "idle",
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
      },
    };
    this.loadCache();
  }

  /**
   * 获取当前更新状态快照的浅拷贝。
   * @returns UpdateStatusSnapshot
   */
  getSnapshot(): UpdateStatusSnapshot {
    return {
      ...this.snapshot,
      release: this.snapshot.release
        ? {
            ...this.snapshot.release,
            dmgAsset: this.snapshot.release.dmgAsset
              ? { ...this.snapshot.release.dmgAsset }
              : null,
          }
        : null,
      download: { ...this.snapshot.download },
    };
  }

  /**
   * 当用户配置中的 ignoredVersion 变化时，即时重算 hasUpdate 与 isIgnored 状态。
   * @param ignoredVersion 新忽略的版本号
   * @returns 更新后的快照
   */
  syncIgnoredVersion(ignoredVersion: string): UpdateStatusSnapshot {
    this.recomputeFlags(ignoredVersion);
    this.emit();
    return this.getSnapshot();
  }

  /**
   * 检查 GitHub Releases 是否有新版本。
   * 自动检查受 12 小时冷却与 autoCheck 开关约束；手动检查始终立即请求。
   * @param options 检查选项（manual=是否用户手动触发）
   * @returns 更新后的状态快照
   */
  async checkForUpdates(options: { manual?: boolean } = {}): Promise<UpdateStatusSnapshot> {
    const manual = Boolean(options.manual);
    const cfg = this.opts.getConfig();

    if (!manual && !cfg.autoCheck) {
      return this.getSnapshot();
    }

    if (this.checkInFlight) {
      return this.checkInFlight;
    }

    const now = Date.now();
    // 自动检查在冷却期内且已有缓存时，直接基于缓存重算，避免重复请求消耗 GitHub 限额
    if (
      !manual &&
      this.snapshot.lastCheckedAt !== null &&
      now - this.snapshot.lastCheckedAt < AUTO_CHECK_COOLDOWN_MS
    ) {
      this.recomputeFlags(cfg.ignoredVersion);
      if (this.snapshot.release) {
        this.snapshot.checkState =
          compareSemver(this.snapshot.release.version, this.snapshot.currentVersion) > 0
            ? "available"
            : "up_to_date";
      }
      this.emit();
      return this.getSnapshot();
    }

    this.checkInFlight = this.runCheckRequest(manual).finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  /**
   * 在应用内直接下载当前新版本匹配的 .dmg 到系统下载目录，并在完成后自动打开挂载。
   * @returns 更新后的状态快照
   */
  async downloadDmg(): Promise<UpdateStatusSnapshot> {
    const release = this.snapshot.release;
    const asset = release?.dmgAsset;
    if (!release || !asset) {
      this.snapshot.download = {
        state: "error",
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        error: "当前发布版本未附带适配本机的 DMG 安装包，请点击前往浏览器下载。",
      };
      this.emit();
      return this.getSnapshot();
    }

    if (!isTrustedGitHubUrl(asset.downloadUrl)) {
      this.snapshot.download = {
        state: "error",
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        error: "下载地址未通过安全校验，已中止下载。",
      };
      this.emit();
      return this.getSnapshot();
    }

    if (this.downloadAbort) {
      return this.getSnapshot();
    }

    const safeName = sanitizeDownloadFilename(asset.name);
    const destPath = path.join(this.opts.downloadsDir, safeName);
    const partPath = `${destPath}.part`;

    // 若本地下载目录已存在完整同尺寸安装包，直接打开挂载，避免重复下载
    try {
      if (fs.existsSync(destPath)) {
        const st = fs.statSync(destPath);
        if (st.isFile() && st.size > 0 && (asset.size === 0 || st.size === asset.size)) {
          this.snapshot.download = {
            state: "downloaded",
            receivedBytes: st.size,
            totalBytes: st.size,
            percent: 100,
            filePath: destPath,
          };
          this.emit();
          await this.openDownloadedDmg();
          return this.getSnapshot();
        }
      }
    } catch {
      // 忽略已有文件探测失败，继续正常重新下载
    }

    const controller = new AbortController();
    this.downloadAbort = controller;
    this.snapshot.download = {
      state: "downloading",
      receivedBytes: 0,
      totalBytes: asset.size,
      percent: 0,
    };
    this.emit();

    let writer: fs.WriteStream | null = null;
    try {
      fs.mkdirSync(this.opts.downloadsDir, { recursive: true });
      const res = await fetch(asset.downloadUrl, {
        redirect: "follow",
        headers: {
          "User-Agent": `Antigravity-Pet/${this.snapshot.currentVersion}`,
          Accept: "application/octet-stream",
        },
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`下载响应异常（HTTP ${res.status}）`);
      }

      const contentLen = Number.parseInt(res.headers.get("content-length") || "0", 10);
      const totalBytes = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : asset.size;
      let receivedBytes = 0;
      let lastEmitAt = 0;

      writer = fs.createWriteStream(partPath);
      const bodyStream = res.body as unknown as AsyncIterable<Uint8Array>;

      for await (const chunk of bodyStream) {
        if (controller.signal.aborted) {
          throw new DOMException("下载已取消", "AbortError");
        }
        const buf = Buffer.from(chunk);
        receivedBytes += buf.length;
        if (!writer.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            writer?.once("drain", resolve);
            writer?.once("error", reject);
          });
        }
        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
          lastEmitAt = now;
          const percent =
            totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0;
          this.snapshot.download = {
            state: "downloading",
            receivedBytes,
            totalBytes,
            percent,
          };
          this.emit();
        }
      }

      await new Promise<void>((resolve, reject) => {
        if (!writer) {
          resolve();
          return;
        }
        writer.end(() => resolve());
        writer.once("error", reject);
      });
      writer = null;

      if (receivedBytes <= 0) {
        throw new Error("下载文件为空，请重试或改用浏览器下载");
      }

      fs.renameSync(partPath, destPath);
      this.snapshot.download = {
        state: "downloaded",
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        percent: 100,
        filePath: destPath,
      };
      this.emit();

      // 下载完成后自动弹出 DMG 挂载窗口，用户直接拖入 Applications 即可覆盖安装
      const openErr = await this.opts.openPath(destPath);
      if (openErr) {
        this.snapshot.download.error = `安装包已保存至下载目录，但自动打开失败（${openErr}），请手动双击安装。`;
        this.emit();
      }
      return this.getSnapshot();
    } catch (err) {
      this.cleanupStreamAndPart(writer, partPath);
      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError");
      if (isAbort) {
        this.snapshot.download = {
          state: "cancelled",
          receivedBytes: 0,
          totalBytes: asset.size,
          percent: 0,
        };
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.snapshot.download = {
          state: "error",
          receivedBytes: 0,
          totalBytes: asset.size,
          percent: 0,
          error: `应用内下载失败：${msg}。可点击重试或改用浏览器下载。`,
        };
      }
      this.emit();
      return this.getSnapshot();
    } finally {
      if (this.downloadAbort === controller) {
        this.downloadAbort = null;
      }
    }
  }

  /**
   * 取消正在进行中的应用内 DMG 下载并清理临时分片文件。
   * @returns 更新后的状态快照
   */
  cancelDownload(): UpdateStatusSnapshot {
    if (this.downloadAbort) {
      this.downloadAbort.abort();
    }
    return this.getSnapshot();
  }

  /**
   * 打开已下载完成的 DMG 文件（自动挂载并弹出安装窗口）。
   * @returns 是否成功唤起系统打开
   */
  async openDownloadedDmg(): Promise<{ ok: boolean; error?: string }> {
    const filePath = this.snapshot.download.filePath;
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: "安装包文件不存在，请重新下载" };
    }
    const err = await this.opts.openPath(filePath);
    if (err) {
      return { ok: false, error: err };
    }
    return { ok: true };
  }

  /**
   * 在系统默认浏览器中打开 GitHub 最新 Release 页面（始终指向 /releases/latest，避免本地旧缓存导致跳到旧版 tag）。
   * @returns Promise<void>
   */
  async openReleasePage(): Promise<void> {
    await this.opts.openExternal(GITHUB_LATEST_WEB_URL);
  }

  /**
   * 执行实际的 GitHub Releases API 检查请求。
   * @param manual 是否用户手动触发
   * @returns 最新状态快照
   */
  private async runCheckRequest(manual: boolean): Promise<UpdateStatusSnapshot> {
    this.snapshot.checkState = "checking";
    this.snapshot.error = undefined;
    this.emit();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);

    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": `Antigravity-Pet/${this.snapshot.currentVersion}`,
      };
      if (this.etag) {
        headers["If-None-Match"] = this.etag;
      }

      const res = await fetch(GITHUB_LATEST_RELEASE_API, {
        headers,
        signal: controller.signal,
      });

      const checkedAt = Date.now();
      this.snapshot.lastCheckedAt = checkedAt;

      if (res.status === 304) {
        this.applyReleaseAndPersist(this.snapshot.release, checkedAt);
        return this.getSnapshot();
      }

      if (res.status === 404) {
        // 仓库尚未发布正式 Release 时视为已是最新，避免误报错
        this.applyReleaseAndPersist(null, checkedAt);
        return this.getSnapshot();
      }

      if (res.status === 403 || res.status === 429) {
        // 共享出口 IP 命中 api.github.com 匿名限流时，自动降级到无 API 配额限制的 github.com/releases/latest 跳转探测
        const fallback = await this.fetchLatestReleaseViaWebRedirect(controller.signal);
        if (fallback) {
          this.applyReleaseAndPersist(fallback, checkedAt);
          return this.getSnapshot();
        }
        throw new Error("GitHub API 暂时达到匿名频率上限，可直接点击下方链接前往手动下载");
      }

      if (!res.ok) {
        throw new Error(`检查服务返回 HTTP ${res.status}`);
      }

      const nextEtag = res.headers.get("etag");
      if (nextEtag) {
        this.etag = nextEtag;
      }

      const data = (await res.json()) as unknown;
      const parsed = parseGitHubReleasePayload(data, this.opts.arch);
      this.applyReleaseAndPersist(parsed, checkedAt);
      return this.getSnapshot();
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "AbortError";
      const errMsg = isTimeout
        ? "连接 GitHub 超时，请检查网络或代理后重试"
        : err instanceof Error
          ? err.message
          : String(err);

      if (manual) {
        this.snapshot.checkState = "error";
        this.snapshot.error = errMsg;
      } else {
        // 后台自动检查遇到离线或弱网时静默保持原状态，绝不打扰用户
        this.snapshot.checkState = this.snapshot.hasUpdate ? "available" : "idle";
        this.snapshot.error = undefined;
      }
      this.emit();
      return this.getSnapshot();
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * 当 api.github.com 命中共享 IP 匿名限流时，通过 github.com/releases/latest 302 跳转获取最新版本号与 DMG 链接（不消耗 API 配额）。
   * @param signal 中止信号
   * @returns 解析后的 UpdateReleaseInfo，失败返回 null
   */
  private async fetchLatestReleaseViaWebRedirect(
    signal: AbortSignal,
  ): Promise<UpdateReleaseInfo | null> {
    try {
      const headRes = await fetch(GITHUB_LATEST_WEB_URL, {
        method: "HEAD",
        redirect: "manual",
        headers: {
          "User-Agent": `Antigravity-Pet/${this.snapshot.currentVersion}`,
        },
        signal,
      });
      const loc = headRes.headers.get("location") || "";
      const tagName = parseTagFromReleaseRedirect(loc);
      if (!tagName) return null;

      const version = normalizeVersion(tagName);
      if (!version) return null;

      const htmlUrl = `${GITHUB_RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`;
      let dmgAsset: UpdateReleaseInfo["dmgAsset"] = null;

      // 仅在检测到更新版本时额外拉取公开附件片段，尽量减少请求
      if (compareSemver(version, this.snapshot.currentVersion) > 0) {
        try {
          const assetsUrl = `${GITHUB_RELEASES_PAGE_URL}/expanded_assets/${encodeURIComponent(tagName)}`;
          const assetsRes = await fetch(assetsUrl, {
            headers: {
              "User-Agent": `Antigravity-Pet/${this.snapshot.currentVersion}`,
            },
            signal,
          });
          if (assetsRes.ok) {
            const html = await assetsRes.text();
            dmgAsset = parseDmgAssetsFromExpandedHtml(html, this.opts.arch);
          }
        } catch {
          // 附件探测失败不影响新版本提示与浏览器跳转下载
        }
      }

      return {
        version,
        tagName,
        name: `v${version}`,
        notes: "",
        publishedAt: "",
        htmlUrl,
        dmgAsset,
      };
    } catch {
      return null;
    }
  }

  /**
   * 写入最新检查结果、重算可用标记并持久化缓存文件。
   * @param release 解析后的最新 Release（或 null）
   * @param checkedAt 检查时间戳
   * @returns 无返回值
   */
  private applyReleaseAndPersist(release: UpdateReleaseInfo | null, checkedAt: number): void {
    const prevVersion = this.snapshot.release?.version;
    this.snapshot.release = release;
    this.snapshot.lastCheckedAt = checkedAt;
    this.snapshot.error = undefined;

    // 若远程切换到更新的版本，重置旧版本的下载进度状态
    if (release && prevVersion && release.version !== prevVersion && !this.downloadAbort) {
      this.snapshot.download = {
        state: "idle",
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
      };
    }

    this.recomputeFlags(this.opts.getConfig().ignoredVersion);
    this.snapshot.checkState =
      release && compareSemver(release.version, this.snapshot.currentVersion) > 0
        ? "available"
        : "up_to_date";

    this.saveCache();
    this.emit();
  }

  /**
   * 按当前版本号与 ignoredVersion 重算 hasUpdate 和 isIgnored。
   * @param ignoredVersion 被忽略的版本号
   * @returns 无返回值
   */
  private recomputeFlags(ignoredVersion: string): void {
    const rel = this.snapshot.release;
    if (!rel) {
      this.snapshot.hasUpdate = false;
      this.snapshot.isIgnored = false;
      return;
    }
    const isNewer = compareSemver(rel.version, this.snapshot.currentVersion) > 0;
    const isIgnored =
      Boolean(ignoredVersion) &&
      normalizeVersion(ignoredVersion) === normalizeVersion(rel.version);
    this.snapshot.isIgnored = isNewer && isIgnored;
    this.snapshot.hasUpdate = isNewer && !isIgnored;
  }

  /**
   * 加载本地更新缓存（ETag + 上次检查时间 + Release 概要）。
   * @returns 无返回值
   */
  private loadCache(): void {
    try {
      if (!fs.existsSync(this.opts.cachePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.opts.cachePath, "utf8")) as UpdateCacheFile;
      if (raw.cachedRelease && typeof raw.cachedRelease.version === "string") {
        // 若应用已升级到高于缓存版本的版本，丢弃过期缓存与冷却，避免残留旧版 Release 信息
        if (compareSemver(raw.cachedRelease.version, this.snapshot.currentVersion) < 0) {
          return;
        }
        this.snapshot.release = raw.cachedRelease;
        this.recomputeFlags(this.opts.getConfig().ignoredVersion);
        if (compareSemver(raw.cachedRelease.version, this.snapshot.currentVersion) > 0) {
          this.snapshot.checkState = "available";
        }
      }
      if (typeof raw.etag === "string") {
        this.etag = raw.etag;
      }
      if (typeof raw.lastCheckedAt === "number" && Number.isFinite(raw.lastCheckedAt)) {
        this.snapshot.lastCheckedAt = raw.lastCheckedAt;
      }
    } catch {
      // 缓存损坏时静默忽略，下次请求会重新生成
    }
  }

  /**
   * 原子持久化更新检查缓存。
   * @returns 无返回值
   */
  private saveCache(): void {
    try {
      fs.mkdirSync(path.dirname(this.opts.cachePath), { recursive: true });
      const payload: UpdateCacheFile = {
        etag: this.etag,
        lastCheckedAt: this.snapshot.lastCheckedAt ?? undefined,
        cachedRelease: this.snapshot.release,
      };
      const tmp = `${this.opts.cachePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, this.opts.cachePath);
    } catch {
      // 忽略缓存写入异常
    }
  }

  /**
   * 清理未完成的写入流与 .part 临时文件。
   * @param writer 文件写入流
   * @param partPath 临时文件路径
   * @returns 无返回值
   */
  private cleanupStreamAndPart(writer: fs.WriteStream | null, partPath: string): void {
    try {
      writer?.destroy();
    } catch {
      // 忽略流销毁异常
    }
    try {
      if (fs.existsSync(partPath)) {
        fs.unlinkSync(partPath);
      }
    } catch {
      // 忽略临时文件清理异常
    }
  }

  /**
   * 向外部广播最新状态快照。
   * @returns 无返回值
   */
  private emit(): void {
    this.opts.onStatusChange(this.getSnapshot());
  }
}
