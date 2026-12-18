/**
 * 液态玻璃自定义下拉选择组件（参考 ta3-pet 设计）
 * 特性：
 * - 替代原生 <select>，彻底消除 macOS 系统暗灰菜单违和感
 * - 支持底部内嵌自定义数值输入（如任意秒数/分钟数），回车或点击「应用」立即生效
 * - 自动互斥关闭、点击外部/Esc 关闭、靠近视口底部自动向上展开防裁切
 */

/** 下拉预设选项 */
export interface CustomSelectOption {
  value: string;
  label: string;
}

/** 可选的自定义数值输入配置 */
export interface CustomNumberInputSpec {
  unit: string;
  min: number;
  max: number;
  placeholder: string;
  formatLabel: (value: number) => string;
}

/** 构造参数 */
export interface CustomSelectConfig {
  container: HTMLElement;
  options: CustomSelectOption[];
  customNumber?: CustomNumberInputSpec;
  onChange: (value: string) => void;
}

/** 页面内全部已挂载的实例，用于互斥收起 */
const allInstances = new Set<CustomSelect>();
let globalListenersBound = false;

/**
 * 立刻收起当前页面所有展开的自定义下拉框（用于窗口关闭隐藏、失焦、切换 Tab 时清理状态）。
 * @returns 无返回值
 */
export function closeAllCustomSelects(): void {
  for (const inst of allInstances) {
    inst.close();
  }
}

/**
 * 绑定全局点击空白、Esc、窗口失焦及隐藏收起监听（只绑定一次）。
 * @returns 无返回值
 */
function ensureGlobalListeners(): void {
  if (globalListenersBound) return;
  globalListenersBound = true;
  document.addEventListener("click", (e) => {
    const target = e.target as Node | null;
    for (const inst of allInstances) {
      if (!target || !inst.contains(target)) {
        inst.close();
      }
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllCustomSelects();
    }
  });
  window.addEventListener("blur", () => {
    closeAllCustomSelects();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      closeAllCustomSelects();
    }
  });
}

/** 液态玻璃自定义下拉控制器 */
export class CustomSelect {
  private container: HTMLElement;
  private triggerBtn: HTMLButtonElement;
  private valueSpan: HTMLSpanElement;
  private dropdownEl: HTMLDivElement;
  private options: CustomSelectOption[];
  private customNumber?: CustomNumberInputSpec;
  private onChange: (value: string) => void;
  private currentValue = "";
  private customInputEl: HTMLInputElement | null = null;

  /**
   * 初始化自定义下拉组件并挂载 DOM。
   * @param cfg 下拉组件配置
   */
  constructor(cfg: CustomSelectConfig) {
    ensureGlobalListeners();
    this.container = cfg.container;
    this.options = cfg.options;
    this.customNumber = cfg.customNumber;
    this.onChange = cfg.onChange;

    this.container.classList.add("custom-select");
    this.container.innerHTML = "";

    this.triggerBtn = document.createElement("button");
    this.triggerBtn.type = "button";
    this.triggerBtn.className = "cs-trigger";

    this.valueSpan = document.createElement("span");
    this.valueSpan.className = "cs-value";

    const arrowSpan = document.createElement("span");
    arrowSpan.className = "cs-arrow";
    arrowSpan.textContent = "⌄";

    this.triggerBtn.appendChild(this.valueSpan);
    this.triggerBtn.appendChild(arrowSpan);

    this.dropdownEl = document.createElement("div");
    this.dropdownEl.className = "cs-dropdown";

    this.container.appendChild(this.triggerBtn);
    this.container.appendChild(this.dropdownEl);

    this.triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.container.classList.contains("open")) {
        this.close();
      } else {
        this.open();
      }
    });

    this.renderDropdown();
    allInstances.add(this);
  }

  /**
   * 判断某个 DOM 节点是否位于当前下拉组件内部。
   * @param node 待检测节点
   * @returns 是否包含
   */
  contains(node: Node): boolean {
    return this.container.contains(node);
  }

  /**
   * 动态更新下拉选项列表并保留当前选中值。
   * @param nextOptions 新的选项列表
   * @returns 无返回值
   */
  setOptions(nextOptions: CustomSelectOption[]): void {
    this.options = nextOptions;
    this.renderDropdown();
    this.setValue(this.currentValue);
  }

  /**
   * 展开下拉列表，自动收起其他下拉并根据底部剩余空间决定向下或向上展开。
   * @returns 无返回值
   */
  open(): void {
    for (const inst of allInstances) {
      if (inst !== this) inst.close();
    }
    const rect = this.triggerBtn.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    this.container.classList.toggle("drop-up", spaceBelow < 240 && rect.top > spaceBelow);
    this.container.classList.add("open");
  }

  /**
   * 收起下拉列表。
   * @returns 无返回值
   */
  close(): void {
    this.container.classList.remove("open");
  }

  /**
   * 从外部同步当前选中值并刷新展示文本与高亮状态。
   * @param value 当前值（字符串形式）
   * @returns 无返回值
   */
  setValue(value: string): void {
    this.currentValue = value;
    const matched = this.options.find((opt) => opt.value === value);
    if (matched) {
      this.valueSpan.textContent = matched.label;
      if (this.customInputEl) {
        this.customInputEl.value = "";
      }
    } else if (this.customNumber) {
      const num = Number(value);
      if (Number.isFinite(num)) {
        this.valueSpan.textContent = this.customNumber.formatLabel(num);
        if (this.customInputEl) {
          this.customInputEl.value = String(num);
        }
      } else {
        this.valueSpan.textContent = value;
      }
    } else {
      this.valueSpan.textContent = value;
    }

    this.dropdownEl.querySelectorAll<HTMLDivElement>(".cs-option").forEach((el) => {
      el.classList.toggle("selected", el.dataset.value === value);
    });
  }

  /**
   * 渲染下拉选项列表与可选的自定义数值输入条。
   * @returns 无返回值
   */
  private renderDropdown(): void {
    this.dropdownEl.innerHTML = "";
    for (const opt of this.options) {
      const item = document.createElement("div");
      item.className = "cs-option";
      item.dataset.value = opt.value;
      item.textContent = opt.label;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setValue(opt.value);
        this.close();
        this.onChange(opt.value);
      });
      this.dropdownEl.appendChild(item);
    }

    if (this.customNumber) {
      const spec = this.customNumber;
      const divider = document.createElement("div");
      divider.className = "cs-divider";
      this.dropdownEl.appendChild(divider);

      const customRow = document.createElement("div");
      customRow.className = "cs-custom-row";
      customRow.addEventListener("click", (e) => e.stopPropagation());

      const fieldWrap = document.createElement("div");
      fieldWrap.className = "cs-custom-field";

      const input = document.createElement("input");
      input.type = "number";
      input.inputMode = "numeric";
      input.className = "cs-custom-input";
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.placeholder = spec.placeholder;
      this.customInputEl = input;

      const unitEl = document.createElement("span");
      unitEl.className = "cs-custom-unit";
      unitEl.textContent = spec.unit;

      fieldWrap.appendChild(input);
      fieldWrap.appendChild(unitEl);

      const applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "cs-custom-apply";
      applyBtn.textContent = "应用";

      const commitCustom = () => {
        const raw = Number(input.value.trim());
        if (!Number.isFinite(raw)) return;
        const clamped = Math.max(spec.min, Math.min(spec.max, Math.round(raw)));
        const valStr = String(clamped);
        this.setValue(valStr);
        this.close();
        this.onChange(valStr);
      };

      applyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        commitCustom();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitCustom();
        }
      });

      customRow.appendChild(fieldWrap);
      customRow.appendChild(applyBtn);
      this.dropdownEl.appendChild(customRow);
    }
  }
}
