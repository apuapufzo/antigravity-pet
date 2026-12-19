/**
 * 像素风自定义日历与时间选择器组件（PixelDatePicker / PixelTimePicker）
 *
 * 特点：
 * 1. 彻底替代丑陋的原生 Chromium date/time 弹窗，统一应用像素美学与深/浅色主题
 * 2. 浮层挂载于 document.body（Portal 定位），自适应上下翻转与水平防溢出，永不被卡片裁切
 * 3. 全局互斥关闭管理，支持键盘 Esc、外部点击、页面切换与窗口缩放自动收起，零内存泄漏
 */

/** 活跃浮层关闭回调集合（用于保证全屏同一时刻最多展开一个像素选择器） */
const activeCloseHandlers = new Set<() => void>();

/**
 * 关闭当前页面中全部已打开的像素日历/时间选择器。
 * @param except 可选保留不关闭的回调
 * @returns 无返回值
 */
export function closeAllPixelPickers(except?: () => void): void {
  for (const close of Array.from(activeCloseHandlers)) {
    if (close !== except) {
      close();
    }
  }
}

/** 16×16 像素风日历图标 */
const PIXEL_CALENDAR_SVG = `<svg class="px-picker-icon" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">
  <path fill="currentColor" d="M4 1h2v2H4zM10 1h2v2h-2zM2 3h12v3H2zM2 6h2v8H2zM12 6h2v8h-2zM2 13h12v2H2z"/>
  <rect x="5" y="8" width="2" height="2" fill="currentColor"/>
  <rect x="9" y="8" width="2" height="2" fill="currentColor"/>
  <rect x="5" y="11" width="2" height="1" fill="currentColor"/>
</svg>`;

/** 16×16 像素风时钟图标 */
const PIXEL_CLOCK_SVG = `<svg class="px-picker-icon" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">
  <path fill="currentColor" d="M5 1h6v2H5zM3 3h2v2H3zM11 3h2v2h-2zM1 5h2v6H1zM13 5h2v6h-2zM3 11h2v2H3zM11 11h2v2h-2zM5 13h6v2H5z"/>
  <path fill="currentColor" d="M7 4h2v5h3v2H7V4z"/>
</svg>`;

/**
 * 将浮层精准定位到触发按钮的正下方或正上方，并确保不超出视口边界。
 * @param trigger 触发按钮元素
 * @param pop 浮层元素
 * @returns 无返回值
 */
function positionPopover(trigger: HTMLElement, pop: HTMLElement): void {
  const rect = trigger.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;

  let left = rect.left;
  if (left + popRect.width > vw - 10) {
    left = Math.max(10, vw - popRect.width - 10);
  }
  if (left < 10) left = 10;

  let top = rect.bottom + gap;
  if (top + popRect.height > vh - 10) {
    const aboveTop = rect.top - popRect.height - gap;
    top = aboveTop >= 10 ? aboveTop : Math.max(10, vh - popRect.height - 10);
  }

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

/**
 * 格式化 YYYY-MM-DD 字符串。
 * @param year 年
 * @param month 月（1-12）
 * @param day 日（1-31）
 * @returns YYYY-MM-DD
 */
function fmtYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * 解析 YYYY-MM-DD 为年月日，非法时返回今天。
 * @param val 日期字符串
 * @returns { year, month, day }
 */
function parseYmd(val: string): { year: number; month: number; day: number } {
  const m = (val || "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Math.max(1, Math.min(12, Number(m[2])));
    const day = Math.max(1, Math.min(31, Number(m[3])));
    return { year, month, day };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/**
 * 解析 HH:mm 为小时与分钟，非法时返回 09:00。
 * @param val 时间字符串
 * @returns { hour, minute }
 */
function parseHm(val: string): { hour: number; minute: number } {
  const m = (val || "").trim().match(/^(\d{1,2}):(\d{1,2})$/);
  if (m) {
    return {
      hour: Math.max(0, Math.min(23, Number(m[1]))),
      minute: Math.max(0, Math.min(59, Number(m[2]))),
    };
  }
  return { hour: 9, minute: 0 };
}

/** 像素风日历选择器配置 */
export interface PixelDatePickerOptions {
  container: HTMLElement;
  value?: string;
  onChange?: (value: string) => void;
}

/** 像素风日历选择器 */
export class PixelDatePicker {
  private container: HTMLElement;
  private triggerBtn: HTMLButtonElement;
  private valueSpan: HTMLSpanElement;
  private popover: HTMLDivElement | null = null;
  private value: string;
  private viewYear: number;
  private viewMonth: number;
  private onChange?: (value: string) => void;
  private open = false;
  private onOutsideMouseDown: (e: MouseEvent) => void;
  private onKeyDown: (e: KeyboardEvent) => void;
  private onWindowResize: () => void;
  private closeSelf: () => void;

  /**
   * 构造像素风日历选择器。
   * @param opts 配置项
   */
  constructor(opts: PixelDatePickerOptions) {
    this.container = opts.container;
    this.onChange = opts.onChange;
    const init = parseYmd(opts.value || "");
    this.value = fmtYmd(init.year, init.month, init.day);
    this.viewYear = init.year;
    this.viewMonth = init.month;

    this.triggerBtn = document.createElement("button");
    this.triggerBtn.type = "button";
    this.triggerBtn.className = "px-picker-trigger px-date-trigger";
    this.valueSpan = document.createElement("span");
    this.valueSpan.className = "px-picker-val";
    this.valueSpan.textContent = this.value.replace(/-/g, "/");
    this.triggerBtn.appendChild(this.valueSpan);
    this.triggerBtn.insertAdjacentHTML("beforeend", PIXEL_CALENDAR_SVG);

    this.container.innerHTML = "";
    this.container.appendChild(this.triggerBtn);

    this.closeSelf = () => this.close();
    this.onOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.triggerBtn.contains(target) || this.popover?.contains(target)) return;
      this.close();
    };
    this.onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") this.close();
    };
    this.onWindowResize = () => {
      if (this.open && this.popover) positionPopover(this.triggerBtn, this.popover);
    };

    this.triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.open) this.close();
      else this.show();
    });
  }

  /**
   * 读取当前选中的日期字符串（YYYY-MM-DD）。
   * @returns YYYY-MM-DD
   */
  getValue(): string {
    return this.value;
  }

  /**
   * 编程方式设置选中日期。
   * @param nextVal YYYY-MM-DD
   * @returns 无返回值
   */
  setValue(nextVal: string): void {
    const parsed = parseYmd(nextVal);
    this.value = fmtYmd(parsed.year, parsed.month, parsed.day);
    this.viewYear = parsed.year;
    this.viewMonth = parsed.month;
    this.valueSpan.textContent = this.value.replace(/-/g, "/");
    if (this.open) this.renderPopoverContent();
  }

  /**
   * 打开像素风日历浮层。
   * @returns 无返回值
   */
  show(): void {
    closeAllPixelPickers(this.closeSelf);
    const parsed = parseYmd(this.value);
    this.viewYear = parsed.year;
    this.viewMonth = parsed.month;

    if (!this.popover) {
      this.popover = document.createElement("div");
      this.popover.className = "px-picker-pop px-date-pop";
      document.body.appendChild(this.popover);
    }
    this.renderPopoverContent();
    this.open = true;
    this.triggerBtn.classList.add("open");
    this.popover.classList.add("visible");
    positionPopover(this.triggerBtn, this.popover);

    activeCloseHandlers.add(this.closeSelf);
    document.addEventListener("mousedown", this.onOutsideMouseDown, true);
    document.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("resize", this.onWindowResize);
  }

  /**
   * 关闭日历浮层并清理全局监听。
   * @returns 无返回值
   */
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.triggerBtn.classList.remove("open");
    if (this.popover) {
      this.popover.remove();
      this.popover = null;
    }
    activeCloseHandlers.delete(this.closeSelf);
    document.removeEventListener("mousedown", this.onOutsideMouseDown, true);
    document.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("resize", this.onWindowResize);
  }

  /**
   * 销毁组件实例，释放浮层与事件监听。
   * @returns 无返回值
   */
  destroy(): void {
    this.close();
  }

  /**
   * 渲染日历浮层内部的年月导航、星期行、6×7 像素日期格与底部快捷栏。
   * @returns 无返回值
   */
  private renderPopoverContent(): void {
    if (!this.popover) return;
    const pop = this.popover;
    pop.innerHTML = "";

    // 顶部年月导航栏
    const head = document.createElement("div");
    head.className = "px-dp-head";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "px-dp-nav";
    prevBtn.textContent = "◀";
    prevBtn.title = "上个月";
    prevBtn.addEventListener("click", () => {
      this.viewMonth -= 1;
      if (this.viewMonth < 1) {
        this.viewMonth = 12;
        this.viewYear -= 1;
      }
      this.renderPopoverContent();
    });

    const title = document.createElement("div");
    title.className = "px-dp-title";
    title.textContent = `${this.viewYear}年 ${String(this.viewMonth).padStart(2, "0")}月`;

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "px-dp-nav";
    nextBtn.textContent = "▶";
    nextBtn.title = "下个月";
    nextBtn.addEventListener("click", () => {
      this.viewMonth += 1;
      if (this.viewMonth > 12) {
        this.viewMonth = 1;
        this.viewYear += 1;
      }
      this.renderPopoverContent();
    });

    head.appendChild(prevBtn);
    head.appendChild(title);
    head.appendChild(nextBtn);
    pop.appendChild(head);

    // 星期标题行
    const weekRow = document.createElement("div");
    weekRow.className = "px-dp-weekdays";
    for (const w of ["日", "一", "二", "三", "四", "五", "六"]) {
      const span = document.createElement("span");
      span.textContent = w;
      weekRow.appendChild(span);
    }
    pop.appendChild(weekRow);

    // 42 格日期网格
    const grid = document.createElement("div");
    grid.className = "px-dp-grid";

    const firstDay = new Date(this.viewYear, this.viewMonth - 1, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(this.viewYear, this.viewMonth, 0).getDate();
    const prevMonthDays = new Date(this.viewYear, this.viewMonth - 1, 0).getDate();

    const now = new Date();
    const todayStr = fmtYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());

    for (let i = 0; i < 42; i++) {
      let y = this.viewYear;
      let m = this.viewMonth;
      let d: number;
      let outside = false;

      if (i < startWeekday) {
        outside = true;
        d = prevMonthDays - startWeekday + 1 + i;
        m -= 1;
        if (m < 1) {
          m = 12;
          y -= 1;
        }
      } else if (i >= startWeekday + daysInMonth) {
        outside = true;
        d = i - (startWeekday + daysInMonth) + 1;
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      } else {
        d = i - startWeekday + 1;
      }

      const cellVal = fmtYmd(y, m, d);
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "px-dp-cell";
      if (outside) cell.classList.add("outside");
      if (cellVal === todayStr) cell.classList.add("today");
      if (cellVal === this.value) cell.classList.add("selected");
      cell.textContent = String(d);
      cell.addEventListener("click", () => {
        this.value = cellVal;
        this.valueSpan.textContent = this.value.replace(/-/g, "/");
        this.onChange?.(this.value);
        this.close();
      });
      grid.appendChild(cell);
    }
    pop.appendChild(grid);

    // 底部快捷操作栏
    const foot = document.createElement("div");
    foot.className = "px-dp-foot";

    const quickWrap = document.createElement("div");
    quickWrap.className = "px-dp-foot-left";

    const todayBtn = document.createElement("button");
    todayBtn.type = "button";
    todayBtn.className = "px-dp-quick";
    todayBtn.textContent = "今天";
    todayBtn.addEventListener("click", () => {
      const t = new Date();
      this.value = fmtYmd(t.getFullYear(), t.getMonth() + 1, t.getDate());
      this.valueSpan.textContent = this.value.replace(/-/g, "/");
      this.onChange?.(this.value);
      this.close();
    });

    const tomorrowBtn = document.createElement("button");
    tomorrowBtn.type = "button";
    tomorrowBtn.className = "px-dp-quick";
    tomorrowBtn.textContent = "明天";
    tomorrowBtn.addEventListener("click", () => {
      const t = new Date();
      t.setDate(t.getDate() + 1);
      this.value = fmtYmd(t.getFullYear(), t.getMonth() + 1, t.getDate());
      this.valueSpan.textContent = this.value.replace(/-/g, "/");
      this.onChange?.(this.value);
      this.close();
    });

    quickWrap.appendChild(todayBtn);
    quickWrap.appendChild(tomorrowBtn);
    foot.appendChild(quickWrap);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "px-dp-confirm";
    closeBtn.textContent = "关闭";
    closeBtn.addEventListener("click", () => this.close());
    foot.appendChild(closeBtn);

    pop.appendChild(foot);
  }
}

/** 像素风时间选择器配置 */
export interface PixelTimePickerOptions {
  container: HTMLElement;
  value?: string;
  compact?: boolean;
  onChange?: (value: string) => void;
}

/** 像素风时间选择器（双滚轮小时/分钟 + 快捷刻度点选） */
export class PixelTimePicker {
  private container: HTMLElement;
  private triggerBtn: HTMLButtonElement;
  private valueSpan: HTMLSpanElement;
  private popover: HTMLDivElement | null = null;
  private hour: number;
  private minute: number;
  private onChange?: (value: string) => void;
  private open = false;
  private onOutsideMouseDown: (e: MouseEvent) => void;
  private onKeyDown: (e: KeyboardEvent) => void;
  private onWindowResize: () => void;
  private closeSelf: () => void;

  /**
   * 构造像素风时间选择器。
   * @param opts 配置项
   */
  constructor(opts: PixelTimePickerOptions) {
    this.container = opts.container;
    this.onChange = opts.onChange;
    const init = parseHm(opts.value || "09:00");
    this.hour = init.hour;
    this.minute = init.minute;

    this.triggerBtn = document.createElement("button");
    this.triggerBtn.type = "button";
    this.triggerBtn.className = `px-picker-trigger px-time-trigger${opts.compact ? " compact" : ""}`;
    this.valueSpan = document.createElement("span");
    this.valueSpan.className = "px-picker-val";
    this.valueSpan.textContent = this.getValue();
    this.triggerBtn.appendChild(this.valueSpan);
    this.triggerBtn.insertAdjacentHTML("beforeend", PIXEL_CLOCK_SVG);

    this.container.innerHTML = "";
    this.container.appendChild(this.triggerBtn);

    this.closeSelf = () => this.close();
    this.onOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.triggerBtn.contains(target) || this.popover?.contains(target)) return;
      this.close();
    };
    this.onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") this.close();
    };
    this.onWindowResize = () => {
      if (this.open && this.popover) positionPopover(this.triggerBtn, this.popover);
    };

    this.triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.open) this.close();
      else this.show();
    });
  }

  /**
   * 读取当前时间（HH:mm）。
   * @returns HH:mm
   */
  getValue(): string {
    return `${String(this.hour).padStart(2, "0")}:${String(this.minute).padStart(2, "0")}`;
  }

  /**
   * 编程方式设置时间（HH:mm）。
   * @param nextVal HH:mm
   * @returns 无返回值
   */
  setValue(nextVal: string): void {
    const parsed = parseHm(nextVal);
    this.hour = parsed.hour;
    this.minute = parsed.minute;
    this.valueSpan.textContent = this.getValue();
    if (this.open) this.syncSelectionUI(true);
  }

  /**
   * 打开像素风时间选择浮层。
   * @returns 无返回值
   */
  show(): void {
    closeAllPixelPickers(this.closeSelf);
    if (!this.popover) {
      this.popover = document.createElement("div");
      this.popover.className = "px-picker-pop px-time-pop";
      document.body.appendChild(this.popover);
    }
    this.buildPopover();
    this.open = true;
    this.triggerBtn.classList.add("open");
    this.popover.classList.add("visible");
    positionPopover(this.triggerBtn, this.popover);
    this.syncSelectionUI(true);

    activeCloseHandlers.add(this.closeSelf);
    document.addEventListener("mousedown", this.onOutsideMouseDown, true);
    document.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("resize", this.onWindowResize);
  }

  /**
   * 关闭时间选择浮层并清理全局事件。
   * @returns 无返回值
   */
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.triggerBtn.classList.remove("open");
    if (this.popover) {
      this.popover.remove();
      this.popover = null;
    }
    activeCloseHandlers.delete(this.closeSelf);
    document.removeEventListener("mousedown", this.onOutsideMouseDown, true);
    document.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("resize", this.onWindowResize);
  }

  /**
   * 销毁组件实例。
   * @returns 无返回值
   */
  destroy(): void {
    this.close();
  }

  /**
   * 触发值变更并刷新顶部像素数字表盘。
   * @returns 无返回值
   */
  private emitChange(): void {
    const v = this.getValue();
    this.valueSpan.textContent = v;
    this.syncSelectionUI(false);
    this.onChange?.(v);
  }

  /**
   * 同步浮层内数字表盘与选中项高亮（可选自动滚入可视居中区）。
   * @param scrollIntoView 是否滚动选中项到居中位置
   * @returns 无返回值
   */
  private syncSelectionUI(scrollIntoView: boolean): void {
    if (!this.popover) return;
    const readout = this.popover.querySelector<HTMLDivElement>(".px-tp-readout");
    if (readout) {
      readout.textContent = `${String(this.hour).padStart(2, "0")} : ${String(this.minute).padStart(2, "0")}`;
    }
    this.popover.querySelectorAll<HTMLButtonElement>(".px-tp-opt[data-h]").forEach((btn) => {
      const active = Number(btn.dataset.h) === this.hour;
      btn.classList.toggle("selected", active);
      if (active && scrollIntoView) {
        btn.scrollIntoView({ block: "center" });
      }
    });
    this.popover.querySelectorAll<HTMLButtonElement>(".px-tp-opt[data-m]").forEach((btn) => {
      const active = Number(btn.dataset.m) === this.minute;
      btn.classList.toggle("selected", active);
      if (active && scrollIntoView) {
        btn.scrollIntoView({ block: "center" });
      }
    });
  }

  /**
   * 构建时间选择浮层 DOM（像素表盘 + 快捷刻度 + 小时/分钟双列 + 确定栏）。
   * @returns 无返回值
   */
  private buildPopover(): void {
    if (!this.popover) return;
    const pop = this.popover;
    pop.innerHTML = "";

    // 顶部像素数字表盘
    const head = document.createElement("div");
    head.className = "px-tp-head";
    const readout = document.createElement("div");
    readout.className = "px-tp-readout";
    readout.textContent = `${String(this.hour).padStart(2, "0")} : ${String(this.minute).padStart(2, "0")}`;
    head.appendChild(readout);

    // 快捷分钟刻度按钮（一键落到 :00 / :15 / :30 / :45）
    const quickMinBar = document.createElement("div");
    quickMinBar.className = "px-tp-quick-mins";
    for (const qm of [0, 15, 30, 45]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "px-tp-qmin";
      btn.textContent = `:${String(qm).padStart(2, "0")}`;
      btn.addEventListener("click", () => {
        this.minute = qm;
        this.emitChange();
        this.syncSelectionUI(true);
      });
      quickMinBar.appendChild(btn);
    }
    head.appendChild(quickMinBar);
    pop.appendChild(head);

    // 双列标题
    const colHead = document.createElement("div");
    colHead.className = "px-tp-col-head";
    colHead.innerHTML = `<span>时</span><span>分</span>`;
    pop.appendChild(colHead);

    // 小时 & 分钟双滚动列
    const cols = document.createElement("div");
    cols.className = "px-tp-cols";

    const hourCol = document.createElement("div");
    hourCol.className = "px-tp-col";
    for (let h = 0; h < 24; h++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "px-tp-opt";
      btn.dataset.h = String(h);
      btn.textContent = String(h).padStart(2, "0");
      btn.addEventListener("click", () => {
        this.hour = h;
        this.emitChange();
      });
      hourCol.appendChild(btn);
    }

    const minCol = document.createElement("div");
    minCol.className = "px-tp-col";
    for (let m = 0; m < 60; m++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "px-tp-opt";
      btn.dataset.m = String(m);
      btn.textContent = String(m).padStart(2, "0");
      btn.addEventListener("click", () => {
        this.minute = m;
        this.emitChange();
      });
      minCol.appendChild(btn);
    }

    cols.appendChild(hourCol);
    cols.appendChild(minCol);
    pop.appendChild(cols);

    // 底部操作栏
    const foot = document.createElement("div");
    foot.className = "px-dp-foot";

    const nowBtn = document.createElement("button");
    nowBtn.type = "button";
    nowBtn.className = "px-dp-quick";
    nowBtn.textContent = "此刻";
    nowBtn.addEventListener("click", () => {
      const d = new Date();
      this.hour = d.getHours();
      this.minute = d.getMinutes();
      this.emitChange();
      this.syncSelectionUI(true);
    });

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "px-dp-confirm";
    okBtn.textContent = "确定";
    okBtn.addEventListener("click", () => this.close());

    foot.appendChild(nowBtn);
    foot.appendChild(okBtn);
    pop.appendChild(foot);
  }
}
