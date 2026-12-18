/**
 * 本机 Antigravity 当前登录账号与订阅状态读取模块
 * 严格仅读取非敏感的应用偏好/配额元数据文件（绝不访问 OAuth 凭证、Cookie 或钥匙串）。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AccountPlanTier,
  AccountProfile,
  AccountProfileOverride,
  MetricsSnapshot,
} from "../src/shared/protocol";

/** quota-cache.json 中精确匹配当前邮箱后可提取的非敏感账号缓存 */
interface CachedAccountExtra {
  name?: string;
  avatarUrl?: string;
  tierName?: string;
  tierCode?: string;
}

/**
 * 将订阅名称/代码映射为统一档位标识与是否订阅。
 * @param tierName 套餐名称（如 Google AI Pro / Google AI Ultra）
 * @param tierCode 套餐代号（如 g1-pro-tier / g1-ultra-tier）
 * @returns 归一化档位信息
 */
function normalizePlanTier(
  tierName?: string,
  tierCode?: string,
): { hasSubscription: boolean; planTier: AccountPlanTier; planLabel: string } {
  const combined = `${tierName ?? ""} ${tierCode ?? ""}`.toLowerCase();
  if (/ultra/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "ultra",
      planLabel: "Ultra",
    };
  }
  if (/\bpro\b|g1-pro|teams_tier_pro/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "pro",
      planLabel: "Pro",
    };
  }
  if (/enterprise/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "paid",
      planLabel: "Enterprise",
    };
  }
  if (/team/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "paid",
      planLabel: "Team",
    };
  }
  if (/plus/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "paid",
      planLabel: "Plus",
    };
  }
  if (/paid/.test(combined)) {
    return {
      hasSubscription: true,
      planTier: "paid",
      planLabel: "Pro / Ultra",
    };
  }
  if (/free|starter/.test(combined)) {
    return {
      hasSubscription: false,
      planTier: "free",
      planLabel: "Free",
    };
  }
  return {
    hasSubscription: false,
    planTier: "unknown",
    planLabel: tierName?.trim() || "待同步",
  };
}

/**
 * 根据官方 agy usage 返回的已解锁模型清单和配额分组，推断是否存在付费订阅（绝不伪造具体 Pro/Ultra 档位）。
 * 依据 antigravity.google/docs/models.md：
 * - Free / Plus / 试用版仅解锁 Gemini 4 Hydrogen；
 * - 付费订阅（Google AI Pro / Ultra / Enterprise）才解锁 Gemini 4 Neon / Carbon / Claude 5.5。
 * @param quotaSnapshot 当前配额快照
 * @returns 订阅判定结果
 */
export function inferSubscriptionFromQuota(
  quotaSnapshot?: MetricsSnapshot["quota"] | null,
): { hasSubscription: boolean; planTier: AccountPlanTier; planLabel: string; planHint?: string } {
  if (!quotaSnapshot) {
    return { hasSubscription: false, planTier: "unknown", planLabel: "待同步" };
  }
  const unlocked = (quotaSnapshot.unlockedModels ?? []).map((m) => m.toLowerCase());
  const groups = quotaSnapshot.items.map((it) => it.group.toLowerCase());

  const hasPaidModel =
    unlocked.some((m) => /neon|carbon|claude|opus|sonnet|orchestrator/.test(m)) ||
    groups.some((g) => /claude|gpt/.test(g));

  if (hasPaidModel) {
    return {
      hasSubscription: true,
      planTier: "paid",
      planLabel: "Pro / Ultra",
      planHint:
        "依据官方 agy usage 已解锁付费模型（Gemini 4 Neon / Claude 5.5）确认处于有效订阅态；官方 CLI 未单独区分 Pro 与 Ultra 档位",
    };
  }

  if (quotaSnapshot.items.length > 0) {
    return {
      hasSubscription: false,
      planTier: "free",
      planLabel: "Free",
      planHint: "当前配额仅包含免费模型（Gemini 4 Hydrogen），未检测到付费订阅",
    };
  }

  return { hasSubscription: false, planTier: "unknown", planLabel: "待同步" };
}

/**
 * 仅在本地 ~/.gemini/antigravity/quota-cache.json 中存在与当前登录邮箱完全一致的记录时，
 * 提取该账号的真实展示名、头像与精确套餐名（避免串用历史切换过的旧账号数据）。
 * @param targetEmail 当前登录邮箱
 * @returns 匹配到的扩展信息；无同邮箱记录时返回 null
 */
function readMatchedQuotaCacheExtra(targetEmail: string): CachedAccountExtra | null {
  const normalizedTarget = targetEmail.trim().toLowerCase();
  if (!normalizedTarget) return null;
  const cachePath = path.join(os.homedir(), ".gemini", "antigravity", "quota-cache.json");
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
      localData?: {
        userStatus?: {
          email?: string;
          name?: string;
          profilePictureUrl?: string;
          userTier?: { name?: string };
          planStatus?: { planInfo?: { planName?: string; teamsTier?: string } };
        };
      };
      trackedQuotas?: Array<{
        account?: { email?: string; name?: string };
        tier?: string;
        tierName?: string;
      }>;
    };

    const us = raw.localData?.userStatus;
    if (us?.email && us.email.trim().toLowerCase() === normalizedTarget) {
      return {
        name: typeof us.name === "string" && us.name.trim() ? us.name.trim() : undefined,
        avatarUrl:
          typeof us.profilePictureUrl === "string" && us.profilePictureUrl.startsWith("data:image/")
            ? us.profilePictureUrl
            : undefined,
        tierName:
          us.userTier?.name?.trim() || us.planStatus?.planInfo?.planName?.trim() || undefined,
        tierCode: us.planStatus?.planInfo?.teamsTier?.trim() || undefined,
      };
    }

    if (Array.isArray(raw.trackedQuotas)) {
      for (const entry of raw.trackedQuotas) {
        if (entry?.account?.email && entry.account.email.trim().toLowerCase() === normalizedTarget) {
          return {
            name:
              typeof entry.account.name === "string" && entry.account.name.trim()
                ? entry.account.name.trim()
                : undefined,
            tierName: entry.tierName?.trim() || undefined,
            tierCode: entry.tier?.trim() || undefined,
          };
        }
      }
    }
  } catch {
    // 忽略缓存解析异常
  }
  return null;
}

/**
 * 由邮箱（及可选的真实昵称与订阅状态）构造标准化账号概要对象。
 * @param email 登录邮箱
 * @param source 数据来源标识
 * @param extra 可选的精确扩展信息与配额快照
 * @returns 标准化账号概要对象
 */
export function buildAccountProfileFromEmail(
  email: string,
  source: string,
  extra?: {
    cached?: CachedAccountExtra | null;
    quota?: MetricsSnapshot["quota"] | null;
    override?: AccountProfileOverride | null;
  },
): AccountProfile {
  const cleanEmail = email.trim();
  const localPart = cleanEmail.split("@")[0] || cleanEmail;
  const overrideName = extra?.override?.displayName?.trim();
  const realName = extra?.cached?.name?.trim();
  const displayName = overrideName || realName || localPart;
  const firstChar =
    displayName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, "").charAt(0) ||
    displayName.charAt(0) ||
    "A";

  let plan =
    extra?.cached?.tierName || extra?.cached?.tierCode
      ? {
          ...normalizePlanTier(extra.cached.tierName, extra.cached.tierCode),
          planHint: `来自本机 Antigravity 账号缓存（${extra.cached.tierName || extra.cached.tierCode}）`,
        }
      : inferSubscriptionFromQuota(extra?.quota);

  // 若缓存未判定出订阅，再尝试用最新 agy usage 配额补齐
  if (plan.planTier === "unknown" && extra?.quota) {
    plan = inferSubscriptionFromQuota(extra.quota);
  }

  // 若用户按当前邮箱设置了手动套餐档位（pro / ultra / free），优先覆盖展示
  const overrideTier = extra?.override?.planTier;
  if (overrideTier === "pro") {
    plan = {
      hasSubscription: true,
      planTier: "pro",
      planLabel: "Pro",
      planHint: "已按当前邮箱本地指定为 Pro 套餐",
    };
  } else if (overrideTier === "ultra") {
    plan = {
      hasSubscription: true,
      planTier: "ultra",
      planLabel: "Ultra",
      planHint: "已按当前邮箱本地指定为 Ultra 套餐",
    };
  } else if (overrideTier === "free") {
    plan = {
      hasSubscription: false,
      planTier: "free",
      planLabel: "Free",
      planHint: "已按当前邮箱本地指定为 Free",
    };
  }

  const hasManualOverride = Boolean(
    overrideName || (overrideTier && overrideTier !== "auto"),
  );

  return {
    displayName,
    email: cleanEmail,
    initial: firstChar.toUpperCase(),
    isRealName: Boolean(overrideName || realName),
    hasManualOverride,
    avatarUrl: extra?.cached?.avatarUrl,
    hasSubscription: plan.hasSubscription,
    planTier: plan.planTier,
    planLabel: plan.planLabel,
    planHint: plan.planHint,
    source,
  };
}

/**
 * 读取本机 Antigravity 当前激活账号的邮箱、展示名与订阅套餐状态。
 * 优先级：
 * 1. ~/Library/Application Support/Antigravity/app_storage.json → agy.onboarding.lastLoginUsername
 * 2. ~/.gemini/antigravity/active-account.json → email
 * 3. ~/.gemini/google_accounts.json → active
 * @param quotaSnapshot 可选的最新官方配额快照（用于通过已解锁模型识别有效订阅态）
 * @param overrides 可选的按邮箱本地保存的展示名/套餐微调字典
 * @returns 当前账号概要，若均未登录则返回 null
 */
export function readActiveAccountProfile(
  quotaSnapshot?: MetricsSnapshot["quota"] | null,
  overrides?: Record<string, AccountProfileOverride> | null,
): AccountProfile | null {
  const home = os.homedir();
  let email: string | null = null;
  let source = "";

  // 1. Antigravity.app 当前登录用户名（随登录切换实时更新）
  const appStoragePath = path.join(
    home,
    "Library",
    "Application Support",
    "Antigravity",
    "app_storage.json",
  );
  try {
    if (fs.existsSync(appStoragePath)) {
      const parsed = JSON.parse(fs.readFileSync(appStoragePath, "utf8")) as Record<string, unknown>;
      const raw = parsed["agy.onboarding.lastLoginUsername"];
      if (typeof raw === "string" && raw.includes("@")) {
        email = raw;
        source = "antigravity-app";
      }
    }
  } catch {
    // 忽略读取异常并继续回退
  }

  // 2. ~/.gemini/antigravity/active-account.json
  if (!email) {
    const activeAccountPath = path.join(home, ".gemini", "antigravity", "active-account.json");
    try {
      if (fs.existsSync(activeAccountPath)) {
        const parsed = JSON.parse(fs.readFileSync(activeAccountPath, "utf8")) as { email?: unknown };
        if (typeof parsed.email === "string" && parsed.email.includes("@")) {
          email = parsed.email;
          source = "active-account";
        }
      }
    } catch {
      // 忽略读取异常
    }
  }

  // 3. ~/.gemini/google_accounts.json
  if (!email) {
    const googleAccountsPath = path.join(home, ".gemini", "google_accounts.json");
    try {
      if (fs.existsSync(googleAccountsPath)) {
        const parsed = JSON.parse(fs.readFileSync(googleAccountsPath, "utf8")) as { active?: unknown };
        if (typeof parsed.active === "string" && parsed.active.includes("@")) {
          email = parsed.active;
          source = "google-accounts";
        }
      }
    } catch {
      // 忽略读取异常
    }
  }

  if (!email) return null;
  const cached = readMatchedQuotaCacheExtra(email);
  const override = overrides?.[email.trim().toLowerCase()] ?? null;
  return buildAccountProfileFromEmail(email, source, {
    cached,
    quota: quotaSnapshot,
    override,
  });
}
