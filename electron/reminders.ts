/**
 * 本地定时事件提醒持久化与准点调度模块（~/.antigravity-pet/reminders.json）
 *
 * 设计原则：
 * 1. 纯本地 JSON 原子写入，零系统日历/提醒事项隐私权限要求
 * 2. 支持单次、每天、工作日（周一至周五）、每周四种轻量重复周期
 * 3. 「5 分钟后再提醒」通过独立 snoozeAt 实现，不破坏重复事件的正常排期
 * 4. 合盖/锁屏期间暂不触发；若错过时间 <= 30 分钟则在解锁后柔和补提一次，超过 30 分钟自动归档不轰炸
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ActiveReminderAlert,
  ReminderRepeat,
  ScheduledReminder,
} from "../src/shared/protocol";
import { APP_DATA_DIR } from "./config";

/** 定时事件持久化文件路径 */
export const REMINDERS_PATH = path.join(APP_DATA_DIR, "reminders.json");

/** 合盖/离席导致错过提醒时允许解锁后柔和补提的最大延迟窗口（30 分钟） */
export const MAX_CATCHUP_DELAY_MS = 30 * 60 * 1000;

/**
 * 基于原触发时间与重复规则，计算下一次严格晚于 nowMs 的触发时间戳（保持本地时分一致）。
 * @param prevTriggerAt 上一次计划触发时间戳（ms）
 * @param repeat 重复规则
 * @param nowMs 当前时间戳（ms）
 * @returns 下一次触发时间戳（ms）；一次性事件返回 null
 */
export function computeNextTriggerAt(
  prevTriggerAt: number,
  repeat: ReminderRepeat,
  nowMs: number,
): number | null {
  if (repeat === "none") return null;
  const base = new Date(prevTriggerAt);
  const hour = base.getHours();
  const minute = base.getMinutes();
  const second = base.getSeconds();

  const candidate = new Date(prevTriggerAt);
  candidate.setHours(hour, minute, second, 0);

  let guard = 0;
  while (candidate.getTime() <= nowMs && guard < 4000) {
    guard += 1;
    if (repeat === "daily") {
      candidate.setDate(candidate.getDate() + 1);
    } else if (repeat === "weekly") {
      candidate.setDate(candidate.getDate() + 7);
    } else if (repeat === "weekdays") {
      candidate.setDate(candidate.getDate() + 1);
      while (candidate.getDay() === 0 || candidate.getDay() === 6) {
        candidate.setDate(candidate.getDate() + 1);
      }
    }
    candidate.setHours(hour, minute, second, 0);
  }
  return candidate.getTime();
}

/** 定时事件存储与准点巡检器 */
export class ReminderStore {
  private items: ScheduledReminder[] = [];
  private filePath: string;
  private persistEnabled: boolean;

  /**
   * 构造定时提醒存储器。
   * @param filePath 存储文件路径（单测可传入临时目录或空字符串关闭落盘）
   */
  constructor(filePath = REMINDERS_PATH) {
    this.filePath = filePath;
    this.persistEnabled = Boolean(filePath);
    if (this.persistEnabled) {
      this.loadFromDisk();
    }
  }

  /**
   * 从磁盘加载已保存的定时提醒列表。
   * @returns 无返回值
   */
  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.items = [];
        return;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        this.items = [];
        return;
      }
      this.items = parsed
        .filter((x): x is ScheduledReminder => {
          return (
            Boolean(x) &&
            typeof x === "object" &&
            typeof (x as ScheduledReminder).id === "string" &&
            typeof (x as ScheduledReminder).title === "string" &&
            typeof (x as ScheduledReminder).triggerAt === "number" &&
            Number.isFinite((x as ScheduledReminder).triggerAt)
          );
        })
        .map((x) => ({
          id: x.id,
          title: x.title.trim(),
          note: typeof x.note === "string" ? x.note.trim() : "",
          triggerAt: x.triggerAt,
          snoozeAt:
            typeof x.snoozeAt === "number" && Number.isFinite(x.snoozeAt) ? x.snoozeAt : null,
          repeat:
            x.repeat === "daily" || x.repeat === "weekdays" || x.repeat === "weekly"
              ? x.repeat
              : "none",
          enabled: x.enabled !== false,
          completed: Boolean(x.completed),
          lastFiredAt:
            typeof x.lastFiredAt === "number" && Number.isFinite(x.lastFiredAt)
              ? x.lastFiredAt
              : null,
          createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
        }));
    } catch {
      this.items = [];
    }
  }

  /**
   * 原子持久化事件列表到磁盘。
   * @returns 无返回值
   */
  private saveToDisk(): void {
    if (!this.persistEnabled) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // 忽略磁盘写入异常
    }
  }

  /**
   * 返回按「待提醒优先（触发时间升序）+ 已完成/过期（最近优先）」排序的副本。
   * @returns ScheduledReminder[]
   */
  list(): ScheduledReminder[] {
    return [...this.items].sort((a, b) => {
      const aActive = a.enabled && !a.completed;
      const bActive = b.enabled && !b.completed;
      if (aActive !== bActive) return aActive ? -1 : 1;
      if (aActive) {
        const aTime = a.snoozeAt ?? a.triggerAt;
        const bTime = b.snoozeAt ?? b.triggerAt;
        return aTime - bTime;
      }
      return (b.lastFiredAt ?? b.triggerAt) - (a.lastFiredAt ?? a.triggerAt);
    });
  }

  /**
   * 新建一条定时提醒事件。
   * @param input 新建事件参数
   * @returns 创建后的完整提醒对象
   */
  add(input: {
    title: string;
    note?: string;
    triggerAt: number;
    repeat?: ReminderRepeat;
  }): ScheduledReminder {
    const title = (input.title || "").trim();
    if (!title) {
      throw new Error("提醒内容不能为空");
    }
    const item: ScheduledReminder = {
      id: `rem_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      title,
      note: (input.note || "").trim(),
      triggerAt: Math.round(input.triggerAt),
      snoozeAt: null,
      repeat:
        input.repeat === "daily" || input.repeat === "weekdays" || input.repeat === "weekly"
          ? input.repeat
          : "none",
      enabled: true,
      completed: false,
      lastFiredAt: null,
      createdAt: Date.now(),
    };
    this.items.push(item);
    this.saveToDisk();
    return item;
  }

  /**
   * 更新指定定时提醒事件。
   * @param id 事件 ID
   * @param patch 待更新字段
   * @returns 更新后的事件；不存在返回 null
   */
  update(
    id: string,
    patch: Partial<Pick<ScheduledReminder, "title" | "note" | "triggerAt" | "repeat" | "enabled" | "completed">>,
  ): ScheduledReminder | null {
    const item = this.items.find((x) => x.id === id);
    if (!item) return null;
    if (typeof patch.title === "string" && patch.title.trim()) {
      item.title = patch.title.trim();
    }
    if (typeof patch.note === "string") {
      item.note = patch.note.trim();
    }
    if (typeof patch.triggerAt === "number" && Number.isFinite(patch.triggerAt)) {
      item.triggerAt = Math.round(patch.triggerAt);
      item.snoozeAt = null;
      // 若用户重新设置了未来时间，自动重新激活
      if (item.triggerAt > Date.now() && patch.completed === undefined && patch.enabled === undefined) {
        item.completed = false;
        item.enabled = true;
      }
    }
    if (
      patch.repeat === "none" ||
      patch.repeat === "daily" ||
      patch.repeat === "weekdays" ||
      patch.repeat === "weekly"
    ) {
      item.repeat = patch.repeat;
    }
    if (typeof patch.enabled === "boolean") {
      item.enabled = patch.enabled;
    }
    if (typeof patch.completed === "boolean") {
      item.completed = patch.completed;
      if (patch.completed) {
        item.snoozeAt = null;
        if (item.repeat === "none") item.enabled = false;
      } else {
        item.enabled = true;
      }
    }
    this.saveToDisk();
    return { ...item };
  }

  /**
   * 删除指定定时提醒事件。
   * @param id 事件 ID
   * @returns 是否删除成功
   */
  remove(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length !== before) {
      this.saveToDisk();
      return true;
    }
    return false;
  }

  /**
   * 清理所有已完成或已停用的一次性历史提醒。
   * @returns 清理掉的条目数
   */
  clearCompleted(): number {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.enabled && !x.completed);
    const removed = before - this.items.length;
    if (removed > 0) {
      this.saveToDisk();
    }
    return removed;
  }

  /**
   * 将指定提醒延后若干分钟再次提醒（不改动重复事件的正常排期）。
   * @param reminderId 事件 ID
   * @param minutes 延后分钟数（默认 5 分钟）
   * @param nowMs 当前时间戳
   * @returns 是否设置成功
   */
  snooze(reminderId: string, minutes = 5, nowMs = Date.now()): boolean {
    const item = this.items.find((x) => x.id === reminderId);
    if (!item) return false;
    const delayMs = Math.max(1, Math.min(180, Math.round(minutes))) * 60_000;
    item.snoozeAt = nowMs + delayMs;
    item.enabled = true;
    item.completed = false;
    this.saveToDisk();
    return true;
  }

  /**
   * 巡检当前时刻已到点的提醒事件（锁屏态暂缓等待解锁；合盖错过 <= 30 分钟柔和补提，> 30 分钟自动推进或归档）。
   * @param nowMs 当前时间戳（ms）
   * @param screenLocked 系统当前是否处于锁屏状态
   * @returns 本次应弹出的到点提醒数组
   */
  pollDue(nowMs = Date.now(), screenLocked = false): ActiveReminderAlert[] {
    if (screenLocked) {
      return [];
    }
    const alerts: ActiveReminderAlert[] = [];
    let dirty = false;

    for (const item of this.items) {
      if (!item.enabled || item.completed) continue;

      // 优先检查「稍后提醒」暂缓时间
      if (typeof item.snoozeAt === "number" && item.snoozeAt <= nowMs) {
        const overdueMs = nowMs - item.snoozeAt;
        const scheduledAt = item.snoozeAt;
        item.snoozeAt = null;
        item.lastFiredAt = nowMs;
        if (item.repeat === "none") {
          item.completed = true;
          item.enabled = false;
        }
        dirty = true;
        if (overdueMs <= MAX_CATCHUP_DELAY_MS) {
          alerts.push({
            id: `alert_${item.id}_${nowMs}`,
            reminderId: item.id,
            title: item.title,
            note: item.note || undefined,
            scheduledAt,
            repeat: item.repeat,
            missedMinutes: overdueMs >= 60_000 ? Math.round(overdueMs / 60_000) : undefined,
            ts: nowMs,
          });
        }
        continue;
      }

      // 检查计划触发时间
      if (item.triggerAt <= nowMs) {
        const overdueMs = nowMs - item.triggerAt;
        const scheduledAt = item.triggerAt;
        item.lastFiredAt = nowMs;
        if (item.repeat === "none") {
          item.enabled = false;
          // 超过 30 分钟未提醒视为过期，不标 completed 以便用户在列表区分；准点触发则标已完成待确认
          if (overdueMs <= MAX_CATCHUP_DELAY_MS) {
            item.completed = true;
          }
        } else {
          const nextAt = computeNextTriggerAt(item.triggerAt, item.repeat, nowMs);
          if (nextAt !== null) {
            item.triggerAt = nextAt;
          }
        }
        dirty = true;

        if (overdueMs <= MAX_CATCHUP_DELAY_MS) {
          alerts.push({
            id: `alert_${item.id}_${nowMs}`,
            reminderId: item.id,
            title: item.title,
            note: item.note || undefined,
            scheduledAt,
            repeat: item.repeat,
            missedMinutes: overdueMs >= 60_000 ? Math.round(overdueMs / 60_000) : undefined,
            ts: nowMs,
          });
        }
      }
    }

    if (dirty) {
      this.saveToDisk();
    }
    return alerts;
  }
}
