/**
 * Antigravity Pet 核心模块单元测试
 * 覆盖：宠物清单兼容层、动画交替算法、工具状态映射、配额与 transcript 解析、Hooks 合并安装、窗口锚点反推。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAccountProfileFromEmail } from "../electron/account";
import { adaptAccentForTheme, extractPaletteFromPixels } from "../src/dashboard/color-extract";
import {
  classifyCompanionTitle,
  computeCompanionGrowth,
  resolveLevelFromXp,
  xpRequiredForLevel,
} from "../electron/growth";
import {
  buildHookSpec,
  inspectHooksStatus,
  installHooks,
  uninstallHooks,
} from "../electron/hooks-installer";
import {
  computeEffectiveState,
  extractStructuredQuestions,
  extractToolCommandPreview,
  formatDurationCompact,
  SessionStateServer,
} from "../electron/ipc-server";
import {
  computeContextMetrics,
  MetricsManager,
  parseAgyUsageOutput,
  parseTranscriptMetrics,
} from "../electron/metrics";
import {
  calcCacheHitRate,
  computeTodayTotalsFromEntries,
  estimateCallCostUsd,
  parseTranscriptEntries,
  parseTranscriptEntriesAsync,
  splitModelAndEffort,
} from "../electron/stats-store";
import { parseAgyModelsOutput } from "../electron/task-dispatcher";
import { groupAvailableModels } from "../src/dispatch/dispatch-window";
import { createDefaultConfig, mergeConfig } from "../electron/config";
import { DiagnosticsLogger, sanitizeDiagnosticText } from "../electron/diagnostics";
import { computeNextTriggerAt, MAX_CATCHUP_DELAY_MS, ReminderStore } from "../electron/reminders";
import {
  buildLiquidGlassSvg,
  buildStarlightSvg,
  calibrateAccentForMode,
  contrastRatio,
  HOST_THEME_PLUGIN_DIR_NAME,
  HOST_THEME_PRESET_LABEL,
  inspectHostThemePlugin,
  removeHostThemePlugin,
  syncHostThemePlugin,
} from "../electron/theme-sync";
import {
  AppUpdater,
  compareSemver,
  isTrustedGitHubUrl,
  parseDmgAssetsFromExpandedHtml,
  parseGitHubReleasePayload,
  parseTagFromReleaseRedirect,
  sanitizeDownloadFilename,
  selectBestMacDmgAsset,
} from "../electron/updater";
import {
  isWithinAnyQuietRange,
  isWithinQuietHours,
  NATURAL_BREAK_MS,
  pickWellnessMessage,
  WellnessScheduler,
} from "../electron/wellness";
import {
  computeAnchorOffsetFromScreen,
  computeMascotPosition,
  selectTrackedHostWindow,
} from "../electron/window-tracker";
import { pickFrameSpec } from "../src/shared/animator";
import { isCodexFormat, normalizePetManifest } from "../src/shared/compat";
import { mapToolCallToPetState } from "../src/shared/tool-labels";

describe("compat 宠物清单兼容层", () => {
  it("应正确识别并转换 Codex 精简格式（wali）并补齐全部细分状态", () => {
    const raw = {
      id: "tiko",
      displayName: "Tiko",
      description: "tiny yellow robot",
      spritesheetPath: "spritesheet.webp",
    };
    expect(isCodexFormat(raw)).toBe(true);
    const manifest = normalizePetManifest(raw, "wali");
    expect(manifest.frame).toEqual([192, 208]);
    expect(manifest.display_name).toBe("Tiko");
    expect(manifest.states.thinking.row).toBe(8);
    expect(manifest.states.coding.row).toBe(7);
    expect(manifest.states.command.alt?.row).toBe(2);
    expect(manifest.states.needs_input.row).toBe(6);
  });

  it("应保留扩展格式（atom-bot）的自定义帧尺寸", () => {
    const raw = {
      version: 2,
      id: "atom-bot",
      display_name: "星核机灵",
      frame: [96, 96] as [number, number],
      cols: 8,
      rows: 9,
      sheet: "spritesheet.png",
      states: {
        idle: { row: 0, frames: 6, fps: 6 },
      },
    };
    expect(isCodexFormat(raw)).toBe(false);
    const manifest = normalizePetManifest(raw, "atom-bot");
    expect(manifest.frame).toEqual([96, 96]);
    expect(manifest.sheet).toBe("spritesheet.png");
  });
});

describe("animator 交替行选择", () => {
  it("应按 altEverySeconds 周期在主行与备选行之间交替", () => {
    const base = {
      row: 1,
      frames: 8,
      fps: 10,
      alt: { row: 2, frames: 8, fps: 12 },
      altEverySeconds: 3,
    };
    expect(pickFrameSpec(base, 0).spec.row).toBe(1);
    expect(pickFrameSpec(base, 2999).spec.row).toBe(1);
    expect(pickFrameSpec(base, 3000).spec.row).toBe(2);
    expect(pickFrameSpec(base, 6000).spec.row).toBe(1);
  });
});

describe("tool-labels 工具明细映射", () => {
  it("应准确区分读取、编写、命令与提问工具", () => {
    const read = mapToolCallToPetState("read_file", { Path: "/a/b/main.ts" });
    expect(read.state).toBe("reading");
    expect(read.detail).toContain("main.ts");

    const edit = mapToolCallToPetState("edit_file", { Path: "/a/b/pet.ts" });
    expect(edit.state).toBe("coding");
    expect(edit.detail).toContain("编辑");

    const cmd = mapToolCallToPetState("run_command", { toolSummary: "执行单元测试" });
    expect(cmd.state).toBe("command");
    expect(cmd.detail).toContain("执行单元测试");

    const ask = mapToolCallToPetState("ask_question", {});
    expect(ask.state).toBe("needs_input");
    expect(ask.needsAttention).toBe(true);
  });
});

describe("metrics 配额与 transcript 解析", () => {
  it("应正确解析 agy usage 制表符文本输出", () => {
    const sample = [
      "Gemini Models\tWeekly Limit Remaining\t58%\t2026-12-18T07:13:35Z",
      "Gemini Models\tFive Hour Limit Remaining\t97%\t2026-12-17T11:07:02Z",
      "Claude and GPT models\tFive Hour Limit Remaining\t100%\t",
    ].join("\n");
    const parsed = parseAgyUsageOutput(sample);
    expect(parsed).toHaveLength(3);
    expect(parsed[0].remainingPercent).toBe(58);
    expect(parsed[1].remainingPercent).toBe(97);
    expect(parsed[1].resetAt).toBe("2026-12-17T11:07:02Z");
  });

  it("应精确计算 transcript.jsonl 累计 Token 与缓存命中率", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-test-"));
    const file = path.join(tmpDir, "transcript.jsonl");
    const lines = [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        cache_read_tokens: 3000,
        output_tokens: 200,
        created_at: "2026-12-17T06:00:00Z",
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 500,
        cache_read_tokens: 1500,
        output_tokens: 300,
        created_at: "2026-12-17T06:00:10Z",
      }),
    ];
    fs.writeFileSync(file, lines.join("\n"), "utf8");
    const res = parseTranscriptMetrics(file);
    expect(res).not.toBeNull();
    expect(res!.summary.inputTokens).toBe(1500);
    expect(res!.summary.cacheReadTokens).toBe(4500);
    expect(res!.summary.outputTokens).toBe(500);
    expect(res!.summary.cacheHitRate).toBe(75);
    expect(res!.summary.turns).toBe(2);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("应支持 transcript.jsonl 增量追加解析、无换行尾行补齐与截断重置", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-inc-"));
    const file = path.join(tmpDir, "transcript.jsonl");
    const line1 = JSON.stringify({
      type: "PLANNER_RESPONSE",
      model: "gemini-4-neon-high",
      step_index: 1,
      input_tokens: 100,
      cache_read_tokens: 900,
      output_tokens: 50,
      created_at: "2026-12-18T06:00:00Z",
    });
    const line2 = JSON.stringify({
      type: "PLANNER_RESPONSE",
      model: "gemini-4-neon-high",
      step_index: 2,
      input_tokens: 200,
      cache_read_tokens: 800,
      output_tokens: 80,
      created_at: "2026-12-18T06:00:05Z",
    });
    // 1. 首次写入（line2 末尾故意不带换行符）
    fs.writeFileSync(file, `${line1}\n${line2}`, "utf8");
    const r1 = parseTranscriptMetrics(file);
    expect(r1?.summary.turns).toBe(2);
    expect(r1?.summary.inputTokens).toBe(300);
    expect(r1?.summary.outputTokens).toBe(130);

    // 2. 追加换行 + 大体积 GENERIC 干扰行 + 第 3 轮记录，验证增量计算无重复累加
    const noiseLine = JSON.stringify({
      type: "GENERIC",
      source: "MODEL",
      created_at: "2026-12-18T06:00:10Z",
      content: "x".repeat(4096),
    });
    const line3 = JSON.stringify({
      type: "PLANNER_RESPONSE",
      model: "gemini-4-neon-high",
      step_index: 4,
      input_tokens: 400,
      cache_read_tokens: 600,
      output_tokens: 120,
      created_at: "2026-12-18T06:00:15Z",
    });
    fs.appendFileSync(file, `\n${noiseLine}\n${line3}\n`, "utf8");
    const r2 = parseTranscriptMetrics(file);
    expect(r2?.summary.turns).toBe(3);
    expect(r2?.summary.inputTokens).toBe(700);
    expect(r2?.summary.outputTokens).toBe(250);
    expect(r2?.lastStepIndex).toBe(4);

    // 验证异步流式解析同样准确计算第 2 轮耗时（5s -> 80/5 = 16 tok/s）
    const st = fs.statSync(file);
    const asyncEntries = await parseTranscriptEntriesAsync(file, "conv-inc", st.mtimeMs, st.size);
    expect(asyncEntries.entries).toHaveLength(3);
    expect(asyncEntries.entries[1].durationMs).toBe(5000);
    expect(asyncEntries.entries[1].tokensPerSec).toBe(16);

    // 3. 文件被截断重写后应自动重置缓存，不残留旧累计
    fs.writeFileSync(file, `${line1}\n`, "utf8");
    const r3 = parseTranscriptMetrics(file);
    expect(r3?.summary.turns).toBe(1);
    expect(r3?.summary.inputTokens).toBe(100);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("hooks-installer 合并安装与卸载", () => {
  it("应安全合并 antigravity-pet 钩子且不破坏已有自定义钩子", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-hooks-test-"));
    const hooksFile = path.join(tmpDir, "hooks.json");
    const fakeScript = path.join(tmpDir, "hook-bridge.mjs");
    fs.writeFileSync(fakeScript, "// mock", "utf8");
    fs.writeFileSync(hooksFile, JSON.stringify({ "existing-hook": { enabled: true } }), "utf8");

    installHooks(fakeScript, hooksFile);
    const status = inspectHooksStatus(fakeScript, hooksFile);
    expect(status.installed).toBe(true);
    expect(status.valid).toBe(true);

    const content = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    expect(content["existing-hook"]).toEqual({ enabled: true });
    expect(content["antigravity-pet"].PreToolUse[0].matcher).toBe("*");

    uninstallHooks(hooksFile);
    const after = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    expect(after["existing-hook"]).toEqual({ enabled: true });
    expect(after["antigravity-pet"]).toBeUndefined();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("状态衰减与窗口锚点往返计算", () => {
  it("工作态不因空闲衰减变休眠，空闲态超过阈值后应转 sleep", () => {
    const now = 1_000_000;
    expect(computeEffectiveState("coding", now - 400_000, now, 300)).toBe("coding");
    expect(computeEffectiveState("idle", now - 400_000, now, 300)).toBe("sleep");
    expect(computeEffectiveState("idle", now - 100_000, now, 300)).toBe("idle");
  });

  it("窗口锚点坐标与拖拽反推偏移应精确往返一致", () => {
    const host = {
      bundleId: "com.google.antigravity",
      client: "antigravity" as const,
      frontmost: true,
      visible: true,
      minimized: false,
      x: 100,
      y: 50,
      width: 1200,
      height: 800,
    };
    const picked = selectTrackedHostWindow(
      { accessibilityGranted: true, frontmostBundleId: host.bundleId, windows: [host] },
      "both",
    );
    expect(picked?.bundleId).toBe(host.bundleId);

    const anchor = { preset: "bottom-center" as const, offsetX: -120, offsetY: -140 };
    const pos = computeMascotPosition(host, anchor, 200, 80);
    const recovered = computeAnchorOffsetFromScreen(host, anchor.preset, pos.x, pos.y, 200, 80);
    expect(recovered).toEqual(anchor);
  });
});

describe("stats-store 调用明细与模型思考强度解析", () => {
  it("应正确拆分模型基础名与思考强度徽章", () => {
    expect(splitModelAndEffort("gemini-4-neon-high")).toEqual({
      base: "gemini-4-neon",
      effort: "high",
    });
    expect(splitModelAndEffort("Gemini 4 Hydrogen (Medium)")).toEqual({
      base: "Gemini 4 Hydrogen",
      effort: "medium",
    });
    expect(splitModelAndEffort("claude-sonnet-4")).toEqual({
      base: "claude-sonnet-4",
      effort: null,
    });
  });

  it("应从 transcript.jsonl 提取单次调用明细、缓存命中率与同轮吞吐均速", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-stats-test-"));
    const file = path.join(tmpDir, "transcript.jsonl");
    const lines = [
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 400,
        created_at: "2026-12-16T07:56:00Z",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        created_at: "2026-12-16T07:56:08Z",
      }),
    ];
    fs.writeFileSync(file, lines.join("\n"), "utf8");
    const st = fs.statSync(file);
    const parsed = parseTranscriptEntries(file, "conv-1", st.mtimeMs, st.size);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].durationMs).toBe(8000);
    expect(parsed.entries[0].tokensPerSec).toBe(50);
    expect(calcCacheHitRate(1000, 9000)).toBe(90);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("应正确识别 subagent 拉起关系、估算模型费用并解析 agy models 输出", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sub-test-"));
    const file = path.join(tmpDir, "transcript.jsonl");
    const lines = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        content: "<USER_REQUEST>测试项目</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "GENERIC",
        content: 'Created the following subagent:\n{"conversationId": "2cca861d-95a9-4648-b3a1-bad7ca713fd1"}',
      }),
    ];
    fs.writeFileSync(file, lines.join("\n"), "utf8");
    const st = fs.statSync(file);
    const parsed = parseTranscriptEntries(file, "parent-1", st.mtimeMs, st.size);
    expect(parsed.spawnedSubIds).toEqual(["2cca861d-95a9-4648-b3a1-bad7ca713fd1"]);
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const pricing = new Map([["gemini-4-neon", { input: 3, output: 15, cacheRead: 0.15 }]]);
    // 1M input ($3) + 2M cache ($0.30) + 0.1M output ($1.50) = $4.80
    expect(estimateCallCostUsd("gemini-4-neon-high", 1_000_000, 2_000_000, 100_000, pricing)).toBe(
      4.8,
    );

    const models = parseAgyModelsOutput(
      "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n",
    );
    expect(models).toEqual([
      { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
    ]);

    const grouped = groupAvailableModels([
      { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      { id: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
      { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].family).toBe("Gemini 4 Neon");
    expect(grouped[0].variants.map((v) => v.label)).toEqual(["Low", "Medium", "High"]);
    expect(grouped[1].vendor).toBe("claude");
  });
});

describe("待确认选项预览与工具审批 Hook 超时配置", () => {
  it("应正确解析 ask_question 结构化选项与工具命令预览", () => {
    const items = extractStructuredQuestions({
      questions: [
        {
          question: "选择部署方式",
          options: ["(Recommended) 自动打包", "仅编译"],
          is_multi_select: true,
        },
      ],
    });
    expect(items).toEqual([
      {
        question: "选择部署方式",
        options: ["(Recommended) 自动打包", "仅编译"],
        multiSelect: true,
      },
    ]);
    expect(extractToolCommandPreview("run_command", { CommandLine: "npm test" })).toBe("npm test");
    expect(extractToolCommandPreview("write_file", { Path: "/tmp/demo.ts" })).toBe("/tmp/demo.ts");
  });

  it("开启审批延长 PreToolUse 超时时应仅延长 PreToolUse 而保持其余 Hook 为 5s", () => {
    const spec = buildHookSpec("/tmp/hook-bridge.mjs", "/usr/bin/node", 70) as {
      SessionStart: Array<{ timeout: number }>;
      PreToolUse: Array<{ hooks: Array<{ timeout: number }> }>;
      Stop: Array<{ timeout: number }>;
    };
    expect(spec.SessionStart[0].timeout).toBe(5);
    expect(spec.Stop[0].timeout).toBe(5);
    expect(spec.PreToolUse[0].hooks[0].timeout).toBe(70);
  });

  it("应正确由邮箱构造左下角账号概要、首字母头像与 Free / 订阅态识别", () => {
    const paidProfile = buildAccountProfileFromEmail("demo.user@example.com", "antigravity-app", {
      quota: {
        items: [{ group: "Gemini Models", label: "Weekly Limit Remaining", remainingPercent: 30 }],
        unlockedModels: ["Gemini 4 Neon", "Claude Opus 5.5"],
        updatedAt: Date.now(),
        loading: false,
        error: null,
      },
    });
    expect(paidProfile.displayName).toBe("demo.user");
    expect(paidProfile.email).toBe("demo.user@example.com");
    expect(paidProfile.initial).toBe("D");
    expect(paidProfile.hasSubscription).toBe(true);
    expect(paidProfile.planLabel).toBe("Pro / Ultra");

    const freeProfile = buildAccountProfileFromEmail("free.user@example.com", "antigravity-app", {
      quota: {
        items: [{ group: "Gemini Models", label: "Weekly Limit Remaining", remainingPercent: 100 }],
        unlockedModels: ["Gemini 4 Hydrogen"],
        updatedAt: Date.now(),
        loading: false,
        error: null,
      },
    });
    expect(freeProfile.hasSubscription).toBe(false);
    expect(freeProfile.planTier).toBe("free");
    expect(freeProfile.planLabel).toBe("Free");

    const customProfile = buildAccountProfileFromEmail("demo.user@example.com", "antigravity-app", {
      override: { displayName: "Alex Chen", planTier: "ultra" },
    });
    expect(customProfile.displayName).toBe("Alex Chen");
    expect(customProfile.initial).toBe("A");
    expect(customProfile.hasSubscription).toBe(true);
    expect(customProfile.planTier).toBe("ultra");
    expect(customProfile.planLabel).toBe("Ultra");
    expect(customProfile.hasManualOverride).toBe(true);
  });

  it("应从壁纸像素数据提取高饱和主题主色并按明暗主题自适应亮度", () => {
    // 构造 20 个橙色像素 + 10 个灰色背景像素
    const pixels = new Uint8ClampedArray(30 * 4);
    for (let i = 0; i < 20; i++) {
      pixels[i * 4] = 240;
      pixels[i * 4 + 1] = 110;
      pixels[i * 4 + 2] = 30;
      pixels[i * 4 + 3] = 255;
    }
    for (let i = 20; i < 30; i++) {
      pixels[i * 4] = 245;
      pixels[i * 4 + 1] = 245;
      pixels[i * 4 + 2] = 245;
      pixels[i * 4 + 3] = 255;
    }
    const palette = extractPaletteFromPixels(pixels);
    expect(palette.length).toBeGreaterThanOrEqual(1);
    expect(palette[0]).toMatch(/^#[0-9a-f]{6}$/);
    const darkAdapted = adaptAccentForTheme(palette[0], true);
    expect(darkAdapted).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("应正确计算当前会话上下文窗口占用与模型上限", () => {
    const res = computeContextMetrics(217_500, "gemini-4-neon-high");
    expect(res.contextUsedTokens).toBe(217_500);
    // Antigravity 宿主对 Gemini 4 系列生效 512K 上下文窗口，217.5k / 512k ≈ 42.5%
    expect(res.contextLimitTokens).toBe(512_000);
    expect(res.contextUsagePercent).toBe(42.5);
  });

  it("伴侣成长引擎应剔除缓存膨胀并准确区分纯对话与工程开发等习惯称号", () => {
    // 1. 等级门槛与反推往返一致
    expect(xpRequiredForLevel(1)).toBe(0);
    expect(xpRequiredForLevel(2)).toBe(150);
    expect(resolveLevelFromXp(0).level).toBe(1);
    expect(resolveLevelFromXp(149).level).toBe(1);
    expect(resolveLevelFromXp(150).level).toBe(2);
    expect(resolveLevelFromXp(xpRequiredForLevel(12)).level).toBe(12);

    // 2. 缓存读取 Token 不参与经验值膨胀（1亿缓存读与0缓存读算出同 XP）
    const baseInput = {
      totalOutputTokens: 40_000,
      totalInputTokens: 20_000,
      totalCacheReadTokens: 0,
      totalCalls: 40,
      swarmOrSubCalls: 0,
      userTurns: 38,
      toolSteps: 2,
      commandSteps: 0,
      editSteps: 0,
      distinctProjects: 1,
    };
    const g1 = computeCompanionGrowth(baseInput);
    const g2 = computeCompanionGrowth({ ...baseInput, totalCacheReadTokens: 100_000_000 });
    expect(g1.xp).toBe(g2.xp);
    expect(g1.level).toBe(g2.level);

    // 3. 纯对话聊天用户 -> 灵感对话家
    expect(g1.titleKey).toBe("chat_companion");
    expect(g1.title).toBe("灵感对话家");

    // 4. 蜂群/子代理重度调度 -> 蜂群指挥官
    expect(
      classifyCompanionTitle({
        ...baseInput,
        totalCalls: 100,
        swarmOrSubCalls: 30,
        toolSteps: 90,
      }).titleKey,
    ).toBe("swarm_commander");

    // 5. 高频命令行 -> 终端极客
    expect(
      classifyCompanionTitle({
        ...baseInput,
        totalCalls: 100,
        toolSteps: 110,
        commandSteps: 35,
      }).titleKey,
    ).toBe("terminal_hacker");

    // 6. 高频代码读写 -> 代码工匠
    expect(
      classifyCompanionTitle({
        ...baseInput,
        totalCalls: 100,
        toolSteps: 140,
        commandSteps: 10,
        editSteps: 25,
      }).titleKey,
    ).toBe("code_craftsman");

    // 7. 高缓存命中率 -> 缓存炼金师
    expect(
      classifyCompanionTitle({
        ...baseInput,
        totalCalls: 100,
        toolSteps: 60,
        commandSteps: 5,
        editSteps: 4,
        totalInputTokens: 50_000,
        totalCacheReadTokens: 2_000_000,
      }).titleKey,
    ).toBe("cache_alchemist");

    // 8. 老搭档（全量 500 轮）本周少用（近 7 天 3 轮）-> 本周充电中（不回退全量，也不误标为初遇搭档）
    const rechargingSnap = computeCompanionGrowth({
      allTime: { ...baseInput, totalCalls: 500, totalOutputTokens: 200_000 },
      recent7d: { ...baseInput, totalCalls: 3, totalOutputTokens: 1_200 },
    });
    expect(rechargingSnap.level).toBeGreaterThan(5);
    expect(rechargingSnap.titleKey).toBe("recharging");
    expect(rechargingSnap.title).toBe("本周充电中");

    // 9. 真新手（全量与近 7 天均 < 15 轮）-> 初遇搭档
    const starterSnap = computeCompanionGrowth({
      allTime: { ...baseInput, totalCalls: 5, totalOutputTokens: 2_000 },
      recent7d: { ...baseInput, totalCalls: 5, totalOutputTokens: 2_000 },
    });
    expect(starterSnap.titleKey).toBe("starter");
    expect(starterSnap.title).toBe("初遇搭档");
  });

  it("健康关怀调度器应支持多行免打扰、全系统活跃度感知、低电量/发热跃迁与4场景轮换", () => {
    // 1. 跨午夜与多组免打扰时段判定（夜间 + 午休）
    const ranges = [
      { start: "22:00", end: "08:30" },
      { start: "12:00", end: "14:00" },
    ];
    expect(isWithinQuietHours(new Date(2026, 11, 18, 23, 15), "22:00", "08:30")).toBe(true);
    expect(isWithinAnyQuietRange(new Date(2026, 11, 18, 7, 45), ranges)).toBe(true);
    expect(isWithinAnyQuietRange(new Date(2026, 11, 18, 12, 30), ranges)).toBe(true);
    expect(isWithinAnyQuietRange(new Date(2026, 11, 18, 10, 15), ranges)).toBe(false);
    expect(isWithinAnyQuietRange(new Date(2026, 11, 18, 14, 5), ranges)).toBe(false);

    // 旧版单时段配置自动迁移为 quietRanges 数组
    const migrated = mergeConfig(createDefaultConfig(), {
      wellness: {
        ...createDefaultConfig().wellness,
        quietRanges: undefined as unknown as Array<{ start: string; end: string }>,
        quietStart: "21:30",
        quietEnd: "07:30",
      },
    });
    expect(migrated.wellness.quietRanges).toEqual([{ start: "21:30", end: "07:30" }]);

    const cfg = {
      enabled: true,
      mode: "focus" as const,
      intervalMinutes: 45,
      topics: ["water", "stretch", "eyes", "restroom"] as Array<
        "water" | "stretch" | "eyes" | "restroom"
      >,
      systemIdleTracking: true,
      lowBatteryAlertEnabled: true,
      thermalAlertEnabled: true,
      quietHoursEnabled: true,
      quietRanges: ranges,
      customMessages: "",
    };

    // 2. 全系统盯屏感知：即使无 Antigravity Hook，仅靠 systemIdleSeconds < 120 也能持续累计并在 46 分钟触发
    const t0 = new Date(2026, 11, 18, 9, 0).getTime();
    const scheduler = new WellnessScheduler(t0);
    for (let m = 0; m <= 40; m += 8) {
      expect(
        scheduler.evaluate(cfg, {
          nowMs: t0 + m * 60_000,
          isBusy: false,
          isSleeping: true,
          signals: { systemIdleSeconds: 15 },
        }),
      ).toBeNull();
    }
    // 到达 46 分钟但宿主仍繁忙 -> 顺延不打扰
    expect(
      scheduler.evaluate(cfg, {
        nowMs: t0 + 46 * 60_000,
        isBusy: true,
        isSleeping: false,
        signals: { systemIdleSeconds: 10 },
      }),
    ).toBeNull();
    // 任务结束间隙 -> 触发第 1 场景（water）
    const fired = scheduler.evaluate(cfg, {
      nowMs: t0 + 46 * 60_000 + 2000,
      isBusy: false,
      isSleeping: false,
      signals: { systemIdleSeconds: 10 },
    });
    expect(fired).not.toBeNull();
    expect(fired!.scene).toBe("water");
    expect(fired!.text).toContain("46 分钟");

    // 3. 系统闲置超 10 分钟后自动清零连续专注
    const t1 = new Date(2026, 11, 18, 14, 10).getTime();
    scheduler.recordActivity(t1);
    expect(
      scheduler.evaluate(cfg, {
        nowMs: t1 + NATURAL_BREAK_MS + 1000,
        isBusy: false,
        isSleeping: false,
        signals: { systemIdleSeconds: 610 },
      }),
    ).toBeNull();

    // 4. 午休免打扰时段（12:30）与夜间免打扰时段（23:00）静默不触发
    const tNoon = new Date(2026, 11, 18, 12, 30).getTime();
    expect(
      scheduler.evaluate(cfg, {
        nowMs: tNoon,
        isBusy: false,
        isSleeping: false,
        signals: { onBattery: true, batteryPercent: 15 },
      }),
    ).toBeNull();

    // 5. 未插电低电量 <= 20% 跃迁提醒一次，不反复刷屏；插电复位后可再次提醒
    const tBatt = new Date(2026, 11, 18, 15, 0).getTime();
    const battMsg = scheduler.evaluate(cfg, {
      nowMs: tBatt,
      isBusy: false,
      isSleeping: false,
      signals: { onBattery: true, batteryPercent: 18 },
    });
    expect(battMsg?.scene).toBe("battery");
    expect(battMsg?.text).toContain("18%");
    // 5 分钟后电量仍为 16% 不重复提醒
    expect(
      scheduler.evaluate(cfg, {
        nowMs: tBatt + 5 * 60_000,
        isBusy: false,
        isSleeping: false,
        signals: { onBattery: true, batteryPercent: 16 },
      }),
    ).toBeNull();
    // 插电后再拔电跌破 20% 允许再次提醒
    scheduler.onPowerAC();
    const battMsg2 = scheduler.evaluate(cfg, {
      nowMs: tBatt + 10 * 60_000,
      isBusy: false,
      isSleeping: false,
      signals: { onBattery: true, batteryPercent: 19 },
    });
    expect(battMsg2?.scene).toBe("battery");

    // 6. 设备过热提醒（serious 状态触发一次并受开关控制）
    const thermalMsg = scheduler.evaluate(cfg, {
      nowMs: tBatt + 15 * 60_000,
      isBusy: false,
      isSleeping: false,
      signals: { thermalState: "serious" },
    });
    expect(thermalMsg?.scene).toBe("thermal");

    // 7. 合盖/锁屏期间后台任务回调不得误解除暂停；掀盖未解锁态（screenLocked）不得消费低电量提醒
    const tLock = new Date(2026, 11, 18, 16, 0).getTime();
    scheduler.onPowerAC();
    scheduler.onSystemAway();
    scheduler.recordActivity(tLock + 60_000);
    expect(
      scheduler.evaluate(cfg, {
        nowMs: tLock + 50 * 60_000,
        isBusy: false,
        isSleeping: false,
        signals: { onBattery: true, batteryPercent: 15 },
      }),
    ).toBeNull();
    // 唤醒但仍处于锁屏界面 -> 拦截且不消耗低电量一次性标记
    scheduler.onSystemBack(tLock + 51 * 60_000);
    expect(
      scheduler.evaluate(cfg, {
        nowMs: tLock + 51 * 60_000,
        isBusy: false,
        isSleeping: false,
        signals: { screenLocked: true, onBattery: true, batteryPercent: 15 },
      }),
    ).toBeNull();
    // 真正解锁后低电量提醒正常送达
    expect(
      scheduler.evaluate(cfg, {
        nowMs: tLock + 52 * 60_000,
        isBusy: false,
        isSleeping: false,
        signals: { screenLocked: false, onBattery: true, batteryPercent: 15 },
      })?.scene,
    ).toBe("battery");

    // 8. 自定义多句文案与 4 场景轮换
    const customCfg = { ...cfg, customMessages: "喝一口热水 | 站起来活动肩颈" };
    const m0 = pickWellnessMessage(customCfg, 45, 0);
    const m1 = pickWellnessMessage(customCfg, 45, 1);
    const m2 = pickWellnessMessage(cfg, 45, 2);
    const m3 = pickWellnessMessage(cfg, 45, 3);
    expect(m0).toMatchObject({ scene: "water", text: "喝一口热水" });
    expect(m1).toMatchObject({ scene: "stretch", text: "站起来活动肩颈" });
    expect(m2.scene).toBe("eyes");
    expect(m3.scene).toBe("restroom");
  });

  it("定时事件提醒引擎应支持本地持久化、工作日重复、5分钟暂缓不漂移与合盖30分钟内补提", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-rem-"));
    const remPath = path.join(tmpDir, "reminders.json");
    const store = new ReminderStore(remPath);

    // 1. 工作日重复跨周末推进：2026-12-18 是周五 -> 下一次工作日应跳到周一 2026-12-21 09:30
    const friMorning = new Date(2026, 11, 18, 9, 30, 0).getTime();
    const nextWorkday = computeNextTriggerAt(friMorning, "weekdays", friMorning + 1000);
    expect(nextWorkday).not.toBeNull();
    const nextDate = new Date(nextWorkday!);
    expect(nextDate.getDay()).toBe(1);
    expect(nextDate.getHours()).toBe(9);
    expect(nextDate.getMinutes()).toBe(30);

    // 2. 新建单次提醒 + 锁屏态不触发 + 解锁后在 30 分钟内柔和补提
    const dueTime = new Date(2026, 11, 18, 15, 30, 0).getTime();
    const added = store.add({
      title: "产品周会",
      note: "带上演示页",
      triggerAt: dueTime,
      repeat: "none",
    });
    // 锁屏状态下超过计划时间 10 分钟也不触发
    expect(store.pollDue(dueTime + 10 * 60_000, true)).toHaveLength(0);
    // 解锁后补提，带有 missedMinutes = 10
    const caughtUp = store.pollDue(dueTime + 10 * 60_000, false);
    expect(caughtUp).toHaveLength(1);
    expect(caughtUp[0].title).toBe("产品周会");
    expect(caughtUp[0].missedMinutes).toBe(10);

    // 3. 点击「5 分钟后」暂缓重复事件：5 分钟后补响且不偏移次日原定时点
    const dailyTime = new Date(2026, 11, 18, 18, 0, 0).getTime();
    const daily = store.add({
      title: "写日报",
      triggerAt: dailyTime,
      repeat: "daily",
    });
    const firstFire = store.pollDue(dailyTime + 1000, false);
    expect(firstFire).toHaveLength(1);
    // 原计划已推进至次日 18:00
    const afterFire = store.list().find((r) => r.id === daily.id)!;
    expect(new Date(afterFire.triggerAt).getDate()).toBe(19);
    expect(new Date(afterFire.triggerAt).getHours()).toBe(18);
    // 暂缓 5 分钟
    expect(store.snooze(daily.id, 5, dailyTime + 2000)).toBe(true);
    expect(store.pollDue(dailyTime + 4 * 60_000, false)).toHaveLength(0);
    const snoozeFire = store.pollDue(dailyTime + 5 * 60_000 + 3000, false);
    expect(snoozeFire).toHaveLength(1);
    expect(snoozeFire[0].title).toBe("写日报");
    // 暂缓响完后次日 18:00 计划丝毫未偏移
    const afterSnooze = store.list().find((r) => r.id === daily.id)!;
    expect(new Date(afterSnooze.triggerAt).getDate()).toBe(19);
    expect(new Date(afterSnooze.triggerAt).getHours()).toBe(18);

    // 4. 超过 30 分钟的过期单次提醒自动归档不轰炸
    const oldTime = new Date(2026, 11, 18, 10, 0, 0).getTime();
    store.add({ title: "过期任务", triggerAt: oldTime, repeat: "none" });
    expect(store.pollDue(oldTime + MAX_CATCHUP_DELAY_MS + 60_000, false)).toHaveLength(0);

    // 5. 重启重新从磁盘加载应保留事件数据
    const reloaded = new ReminderStore(remPath);
    expect(reloaded.list().some((r) => r.id === added.id)).toBe(true);
    expect(reloaded.list().some((r) => r.id === daily.id)).toBe(true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("应用更新检测器应准确比对语义化版本、挑选芯片匹配DMG、校验安全链接并支持忽略版本", async () => {
    // 1. 语义化版本比对
    expect(compareSemver("v1.0.2", "1.0.1")).toBe(1);
    expect(compareSemver("1.1.0", "v1.0.9")).toBe(1);
    expect(compareSemver("v1.0.1", "1.0.1")).toBe(0);
    expect(compareSemver("1.0.2-beta.1", "1.0.2")).toBe(-1);
    expect(compareSemver("1.0.1", "1.0.2")).toBe(-1);

    // 2. 可信域名与文件名防路径穿越
    expect(isTrustedGitHubUrl("https://github.com/apuapufzo/antigravity-pet/releases/tag/v1.0.2")).toBe(true);
    expect(isTrustedGitHubUrl("https://objects.githubusercontent.com/test.dmg")).toBe(true);
    expect(isTrustedGitHubUrl("http://github.com/test.dmg")).toBe(false);
    expect(isTrustedGitHubUrl("https://evil.example.com/fake.dmg")).toBe(false);
    expect(sanitizeDownloadFilename("../../etc/passwd.dmg")).toBe("passwd.dmg");

    // 3. 架构最优 DMG 匹配与跳过非法域名资产
    const assets = [
      {
        name: "Antigravity Pet-1.0.2-x64.dmg",
        browser_download_url: "https://github.com/apuapufzo/antigravity-pet/releases/download/v1.0.2/Antigravity-x64.dmg",
        size: 98_000_000,
      },
      {
        name: "Antigravity Pet-1.0.2-arm64.dmg",
        browser_download_url: "https://github.com/apuapufzo/antigravity-pet/releases/download/v1.0.2/Antigravity-arm64.dmg",
        size: 94_000_000,
      },
      {
        name: "malicious-arm64.dmg",
        browser_download_url: "https://untrusted.example.com/malicious-arm64.dmg",
        size: 1000,
      },
    ];
    expect(selectBestMacDmgAsset(assets, "arm64")?.name).toBe("Antigravity Pet-1.0.2-arm64.dmg");
    expect(selectBestMacDmgAsset(assets, "x64")?.name).toBe("Antigravity Pet-1.0.2-x64.dmg");

    // 4. Release 载荷解析（自动忽略 draft / prerelease）
    expect(parseGitHubReleasePayload({ tag_name: "v1.0.2", draft: true })).toBeNull();
    expect(parseGitHubReleasePayload({ tag_name: "v1.0.2-rc.1", prerelease: true })).toBeNull();
    const parsed = parseGitHubReleasePayload(
      {
        tag_name: "v1.0.2",
        name: "Antigravity Pet v1.0.2",
        body: "## 更新内容\n- 新增双主题\n- 新增彩蛋",
        published_at: "2026-12-19T08:00:00Z",
        html_url: "https://github.com/apuapufzo/antigravity-pet/releases/tag/v1.0.2",
        assets,
      },
      "arm64",
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe("1.0.2");
    expect(parsed?.dmgAsset?.size).toBe(94_000_000);

    // 5. 缓存加载与忽略版本联动
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-upd-"));
    const cachePath = path.join(tmpDir, "update-cache.json");
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        etag: 'W/"abc123"',
        lastCheckedAt: Date.now(),
        cachedRelease: parsed,
      }),
      "utf8",
    );

    let ignored = "";
    let openedUrl = "";
    const updater = new AppUpdater({
      currentVersion: "1.0.1",
      cachePath,
      downloadsDir: tmpDir,
      arch: "arm64",
      getConfig: () => ({ autoCheck: true, ignoredVersion: ignored }),
      onStatusChange: () => {},
      openPath: async () => "",
      openExternal: async (url) => {
        openedUrl = url;
      },
    });

    const initialSnap = updater.getSnapshot();
    expect(initialSnap.hasUpdate).toBe(true);
    expect(initialSnap.isIgnored).toBe(false);
    expect(initialSnap.release?.version).toBe("1.0.2");

    // 点击手动下载始终打开 /releases/latest，绝不因旧缓存跳到旧 tag
    await updater.openReleasePage();
    expect(openedUrl).toBe("https://github.com/apuapufzo/antigravity-pet/releases/latest");

    // 当本机应用已升级到高于缓存版本（1.0.3 > 1.0.2）时，自动丢弃过期缓存
    const upgradedUpdater = new AppUpdater({
      currentVersion: "1.0.3",
      cachePath,
      downloadsDir: tmpDir,
      arch: "arm64",
      getConfig: () => ({ autoCheck: true, ignoredVersion: "" }),
      onStatusChange: () => {},
      openPath: async () => "",
      openExternal: async () => {},
    });
    expect(upgradedUpdater.getSnapshot().release).toBeNull();
    expect(upgradedUpdater.getSnapshot().lastCheckedAt).toBeNull();

    ignored = "1.0.2";
    const ignoredSnap = updater.syncIgnoredVersion(ignored);
    expect(ignoredSnap.hasUpdate).toBe(false);
    expect(ignoredSnap.isIgnored).toBe(true);

    // 6. mergeConfig 保留 update 配置兼容性
    const merged = mergeConfig(createDefaultConfig(), {
      update: { autoCheck: false, ignoredVersion: "1.0.2" },
    });
    expect(merged.update).toEqual({ autoCheck: false, ignoredVersion: "1.0.2" });

    // 7. 限流降级：解析 302 Location tag 与 expanded_assets HTML 中的 DMG 资产
    expect(
      parseTagFromReleaseRedirect(
        "https://github.com/apuapufzo/antigravity-pet/releases/tag/v1.0.2",
      ),
    ).toBe("v1.0.2");
    expect(parseTagFromReleaseRedirect("https://evil.example.com/releases/tag/v9.9.9")).toBeNull();
    const fallbackDmg = parseDmgAssetsFromExpandedHtml(
      `<a href="/apuapufzo/antigravity-pet/releases/download/v1.0.2/Antigravity%20Pet-1.0.2-arm64.dmg">dmg</a>`,
      "arm64",
    );
    expect(fallbackDmg?.name).toBe("Antigravity Pet-1.0.2-arm64.dmg");
    expect(fallbackDmg?.downloadUrl).toBe(
      "https://github.com/apuapufzo/antigravity-pet/releases/download/v1.0.2/Antigravity%20Pet-1.0.2-arm64.dmg",
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("实时诊断日志引擎应脱敏主目录路径、支持自动轮转与计数清空", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-diag-"));
    const logPath = path.join(tmpDir, "logs", "app.log");

    // 1. 路径脱敏验证
    const fakeHome = "/Users/demo-user";
    expect(sanitizeDiagnosticText("读取 /Users/demo-user/.antigravity-pet/config.json 失败\n第二行", fakeHome)).toBe(
      "读取 ~/.antigravity-pet/config.json 失败 \\n 第二行",
    );

    // 2. 写入、统计与超限轮转（设小阈值 220 字节触发轮转）
    const logger = new DiagnosticsLogger({
      logFilePath: logPath,
      maxBytes: 220,
      homeDir: fakeHome,
    });
    logger.info("main", "应用启动", "/Users/demo-user/test");
    logger.warn("event-loop", "主进程事件循环卡顿 310ms");
    logger.error("ipc", "保存配置异常", "EACCES");
    await logger.flushAsync();

    const s1 = logger.getSummary();
    expect(s1.warnCount).toBe(1);
    expect(s1.errorCount).toBe(1);
    expect(s1.lastError).toContain("[ipc]");
    expect(s1.recentLines.some((l) => l.includes("~/test"))).toBe(true);
    expect(s1.recentLines.some((l) => l.includes("demo-user"))).toBe(false);

    // 继续写入触发 .1 轮转
    logger.info("health", "A".repeat(180));
    await logger.flushAsync();
    logger.info("health", "B".repeat(180));
    await logger.flushAsync();
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);

    // 3. 清空重置
    const cleared = logger.clear();
    expect(cleared.errorCount).toBe(0);
    expect(cleared.warnCount).toBe(0);
    expect(fs.existsSync(`${logPath}.1`)).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Antigravity 联名主题同步引擎应满足 WCAG AA 对比度、合法 SVG 与热更新/安全移除", () => {
    // 1. 极端强调色（纯黄/近黑/纯白）在浅色和深色模式下均必须满足 >= 4.5:1 对比度
    for (const raw of ["#ffff00", "#0a0a0a", "#ffffff", "#5b7cfa", "#ff3b8d"]) {
      const light = calibrateAccentForMode(raw, "light", "#f6f8fd", "#ffffff");
      expect(light.primary).toMatch(/^#[0-9a-f]{6}$/);
      expect(light.primaryForeground).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrastRatio(light.primaryForeground, light.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.primary, "#f6f8fd")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.link, "#ffffff")).toBeGreaterThanOrEqual(4.5);

      const dark = calibrateAccentForMode(raw, "dark", "#111625", "#182035");
      expect(dark.primary).toMatch(/^#[0-9a-f]{6}$/);
      expect(dark.primaryForeground).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrastRatio(dark.primaryForeground, dark.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark.primary, "#111625")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark.link, "#182035")).toBeGreaterThanOrEqual(4.5);
    }

    // 2. 联名像素星轨 SVG 与默认液态玻璃光晕 SVG 结构合规且视觉区分明确
    const starlightSvg = buildStarlightSvg("dark", "#5b7cfa");
    const liquidGlassSvg = buildLiquidGlassSvg("dark", "#5b7cfa");
    expect(starlightSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(starlightSvg).not.toContain("<!DOCTYPE");
    expect(starlightSvg).toContain("prefers-reduced-motion");
    expect(starlightSvg).toContain('shape-rendering="crispEdges"');
    expect(liquidGlassSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(liquidGlassSvg).not.toContain('shape-rendering="crispEdges"');
    expect(liquidGlassSvg).not.toBe(starlightSvg);

    // 3. 完整生成、多策略热更新（starlight / follow / none + chat 壁纸 + 输入框质感）与清理移除
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-theme-"));
    const pluginDir = path.join(tmpRoot, HOST_THEME_PLUGIN_DIR_NAME);
    const baseCfg = createDefaultConfig();

    expect(inspectHostThemePlugin(pluginDir).installed).toBe(false);

    // 3a. 联名像素星轨 + 对话区微透壁纸 + 柔和主题染色卡片
    const s1 = syncHostThemePlugin({
      pluginDir,
      ui: { ...baseCfg.ui, accentColor: "#ff6b35", bgPreset: "aurora" },
      themeSync: {
        enabled: true,
        syncAccent: true,
        homeWallpaperMode: "starlight",
        composerStyle: "tinted",
        syncChatWallpaper: true,
        chatWallpaperOpacity: 0.12,
      },
    });
    expect(s1.installed).toBe(true);
    expect(s1.error).toBeUndefined();
    expect(s1.presetLabel).toBe(HOST_THEME_PRESET_LABEL);
    expect(s1.syncedLightAccent).toMatch(/^#[0-9a-f]{6}$/);
    expect(s1.syncedDarkAccent).toMatch(/^#[0-9a-f]{6}$/);

    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8")) as {
      name: string;
    };
    expect(manifest.name).toBe(HOST_THEME_PLUGIN_DIR_NAME);

    const lightTheme = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "themes", "pet-sync-light.json"), "utf8"),
    ) as {
      label: string;
      mode: string;
      seeds: Record<string, string>;
      wallpapers?: { home?: { src: string; rendering: string }; chat?: { src: string; opacity: number } };
    };
    const darkTheme = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "themes", "pet-sync-dark.json"), "utf8"),
    ) as typeof lightTheme;
    expect(lightTheme.label).toBe(HOST_THEME_PRESET_LABEL);
    expect(darkTheme.label).toBe(HOST_THEME_PRESET_LABEL);
    expect(lightTheme.mode).toBe("light");
    expect(darkTheme.mode).toBe("dark");
    expect(s1.syncedLightAccent).toBe(lightTheme.seeds.primary);
    expect(s1.syncedDarkAccent).toBe(darkTheme.seeds.primary);
    expect(lightTheme.seeds.cardBorder).toBe(`${lightTheme.seeds.primary}48`);
    expect(lightTheme.seeds.border).toBe("#1824421a");
    // 核心 seeds 必须为 6 位不透明色
    for (const k of ["background", "foreground", "primary", "primaryForeground", "codeForeground"]) {
      expect(lightTheme.seeds[k]).toMatch(/^#[0-9a-f]{6}$/);
      expect(darkTheme.seeds[k]).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(darkTheme.wallpapers?.home?.src).toBe("assets/starlight-dark.svg");
    expect(darkTheme.wallpapers?.home?.rendering).toBe("pixelated");
    expect(darkTheme.wallpapers?.chat?.opacity).toBe(0.12);
    expect(fs.existsSync(path.join(pluginDir, "assets", "starlight-dark.svg"))).toBe(true);

    // 3b. 首页无壁纸但仅开启对话区微透壁纸 + 柔和主题染色输入框
    const sChatOnly = syncHostThemePlugin({
      pluginDir,
      ui: { ...baseCfg.ui, accentColor: "#5b7cfa", bgPreset: "default" },
      themeSync: {
        enabled: true,
        syncAccent: true,
        homeWallpaperMode: "none",
        composerStyle: "tinted",
        syncChatWallpaper: true,
        chatWallpaperOpacity: 0.1,
      },
    });
    expect(sChatOnly.activeHomeWallpaper).toContain("首页无壁纸");
    const chatOnlyDark = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "themes", "pet-sync-dark.json"), "utf8"),
    ) as typeof lightTheme;
    expect(chatOnlyDark.wallpapers?.home).toBeUndefined();
    expect(chatOnlyDark.wallpapers?.chat?.src).toBe("assets/preset-default-dark.svg");
    expect(contrastRatio(chatOnlyDark.seeds.foreground, chatOnlyDark.seeds.card)).toBeGreaterThanOrEqual(4.5);
    const inspectedChatOnly = inspectHostThemePlugin(pluginDir);
    expect(inspectedChatOnly.activeHomeWallpaper).toContain("首页无壁纸");
    expect(inspectedChatOnly.syncedDarkAccent).toBe(chatOnlyDark.seeds.primary);

    // 3c. 切换为「无壁纸纯色主题」后应清理旧资产并移除 wallpapers 字段
    const s2 = syncHostThemePlugin({
      pluginDir,
      ui: baseCfg.ui,
      themeSync: {
        enabled: true,
        syncAccent: false,
        homeWallpaperMode: "none",
        composerStyle: "frosted",
        syncChatWallpaper: false,
        chatWallpaperOpacity: 0.1,
      },
    });
    expect(s2.installed).toBe(true);
    const pureDark = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "themes", "pet-sync-dark.json"), "utf8"),
    ) as typeof lightTheme;
    expect(pureDark.wallpapers).toBeUndefined();
    expect(pureDark.seeds.card).toMatch(/^#[0-9a-f]{8}$/);
    expect(fs.existsSync(path.join(pluginDir, "assets", "starlight-dark.svg"))).toBe(false);

    // 3d. mergeConfig 正确保留与限幅 themeSync 字段（旧无效质感回退为默认 tinted）
    const merged = mergeConfig(createDefaultConfig(), {
      themeSync: {
        enabled: true,
        syncAccent: false,
        homeWallpaperMode: "starlight",
        composerStyle: "frosted",
        syncChatWallpaper: true,
        chatWallpaperOpacity: 0.9,
      },
    });
    expect(merged.themeSync).toEqual({
      enabled: true,
      syncAccent: false,
      homeWallpaperMode: "starlight",
      composerStyle: "frosted",
      syncChatWallpaper: true,
      chatWallpaperOpacity: 0.25,
    });

    // 3e. 安全移除插件
    const removed = removeHostThemePlugin(pluginDir);
    expect(removed.installed).toBe(false);
    expect(fs.existsSync(pluginDir)).toBe(false);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("跨后台任务异步唤醒应累计整轮总耗时并在未完全空闲时保持运行态", () => {
    expect(formatDurationCompact(11_200)).toBe("11.2s");
    expect(formatDurationCompact(60_000)).toBe("1m");
    expect(formatDurationCompact(195_000)).toBe("3m 15s");
    expect(formatDurationCompact(3_720_000)).toBe("1h 2m");

    const transcriptDurations: Array<number | undefined> = [];
    const server = new SessionStateServer(300, {
      onStateChanged: () => {},
      onSessionMetaUpdate: () => {},
      onTranscriptUpdate: (p) => {
        transcriptDurations.push(p.turnDurationMs);
        return {};
      },
      onAttentionRequired: () => {},
      onAttentionCleared: () => {},
    });

    const t0 = 1_700_000_000_000;
    // 第 1 次唤醒：发起后台构建，Stop 时 fullyIdle=false
    server.handleEvent({
      hookEventName: "PreInvocation",
      conversationId: "conv-bg",
      lastUserInput: "帮我打包发布",
      ts: t0,
    });
    const mid = server.handleEvent({
      hookEventName: "Stop",
      conversationId: "conv-bg",
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: false,
      ts: t0 + 11_200,
    });
    expect(mid.state).toBe("running");
    expect(mid.toolDetail).toBe("后台任务运行中…");
    expect(mid.hasBackgroundTasks).toBe(true);
    expect(mid.turnStartedAt).toBe(t0);

    // 后台任务 3 分钟后结束唤醒第 2 次 PreInvocation，8 秒后最终 fullyIdle=true 完成
    server.handleEvent({
      hookEventName: "PreInvocation",
      conversationId: "conv-bg",
      lastUserInput: "帮我打包发布",
      ts: t0 + 187_000,
    });
    const done = server.handleEvent({
      hookEventName: "Stop",
      conversationId: "conv-bg",
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
      ts: t0 + 195_000,
    });
    expect(done.state).toBe("ready");
    expect(done.toolDetail).toBe("已完成 (3m 15s)");
    expect(done.lastTurnDurationMs).toBe(195_000);
    expect(done.hasBackgroundTasks).toBe(false);
    expect(done.turnStartedAt).toBeUndefined();
    // 传给指标速率计算的仍是最后单次唤醒耗时（8s），不会被后台等待稀释 tok/s
    expect(transcriptDurations[transcriptDurations.length - 1]).toBe(8_000);

    // 新一轮用户提问应重新开始计时（不粘连上一轮）
    server.handleEvent({
      hookEventName: "PreInvocation",
      conversationId: "conv-bg",
      lastUserInput: "下一个新问题",
      ts: t0 + 300_000,
    });
    const nextDone = server.handleEvent({
      hookEventName: "Stop",
      conversationId: "conv-bg",
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
      ts: t0 + 306_500,
    });
    expect(nextDone.toolDetail).toBe("已完成 (6.5s)");
    expect(nextDone.lastTurnDurationMs).toBe(6_500);
  });

  it("今日累计应严格按本地今日 00:00 边界单一事实源汇总且跨重启不重复叠加", () => {
    const now = new Date(2026, 11, 23, 16, 10, 0).getTime();
    const yesterday = new Date(2026, 11, 22, 23, 55, 0).getTime();
    const todayMorning = new Date(2026, 11, 23, 9, 30, 0).getTime();
    const todayAfternoon = new Date(2026, 11, 23, 15, 0, 0).getTime();

    const totals = computeTodayTotalsFromEntries(
      [
        { timestamp: yesterday, inputTokens: 1_000_000, cacheReadTokens: 9_000_000, outputTokens: 50_000 },
        { timestamp: todayMorning, inputTokens: 100_000, cacheReadTokens: 2_000_000, outputTokens: 10_000 },
        { timestamp: todayAfternoon, inputTokens: 50_000, cacheReadTokens: 1_500_000, outputTokens: 5_000 },
      ],
      now,
    );
    expect(totals).toEqual({
      date: "2026-12-23",
      inputTokens: 150_000,
      cacheReadTokens: 3_500_000,
      outputTokens: 15_000,
      calls: 2,
    });

    // 验证 MetricsManager 仅接收 setTodayTotals 单一事实源，重复 recordSessionTranscript 不会叠加历史全量
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-pet-today-"));
    const trPath = path.join(tmpDir, "transcript.jsonl");
    fs.writeFileSync(
      trPath,
      [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 1000,
          cache_read_tokens: 9000,
          output_tokens: 200,
          created_at: new Date(yesterday).toISOString(),
        }),
        JSON.stringify({
          step_index: 2,
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 500,
          cache_read_tokens: 4500,
          output_tokens: 100,
          created_at: new Date(todayAfternoon).toISOString(),
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const mgr = new MetricsManager(() => {});
    mgr.setTodayTotals({
      date: totals.date,
      inputTokens: totals.inputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      outputTokens: totals.outputTokens,
      turns: totals.calls,
    });
    mgr.recordSessionTranscript({ conversationId: "conv-old", transcriptPath: trPath });
    mgr.recordSessionTranscript({ conversationId: "conv-old", transcriptPath: trPath });

    const snap = mgr.getSnapshot();
    expect(snap.today).toEqual({
      date: "2026-12-23",
      inputTokens: 150_000,
      cacheReadTokens: 3_500_000,
      outputTokens: 15_000,
      turns: 2,
    });
    // 当前会话仍正常展示累计与缓存命中率
    expect(snap.currentSession.tokens?.inputTokens).toBe(1500);
    expect(snap.currentSession.tokens?.cacheReadTokens).toBe(13500);
    expect(snap.currentSession.tokens?.outputTokens).toBe(300);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
