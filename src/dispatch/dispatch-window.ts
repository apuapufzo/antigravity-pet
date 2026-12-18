/**
 * 双击桌面宠快捷派发任务弹窗逻辑（dispatch.html）
 * - 左侧 Project 选择：内置「No Project」+ 本机全部 Antigravity 工程（~/.gemini/config/projects/*.json）+ 自定义目录
 * - 右侧 Model 选择：按模型家族聚合的二级级联菜单（Model → Thinking effort / Variant），不平铺
 */

import { CustomSelect, type CustomSelectOption } from "../dashboard/custom-select";
import { getBridge } from "../shared/bridge";
import type { AvailableModelItem, LocalProjectItem } from "../shared/protocol";

/** 单个模型家族分组结构（供二级级联菜单渲染） */
export interface ModelFamilyGroup {
  family: string;
  vendor: "gemini" | "claude" | "orchestrator";
  submenuTitle: string;
  variants: Array<{
    id: string;
    label: string;
    fullName: string;
  }>;
}

/** 思考强度展示排序权重 */
const EFFORT_ORDER: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
  neon: 1,
  carbon: 2,
  argon: 3,
};

/**
 * 将 agy models 返回的平铺模型列表按家族聚合为二级菜单分组。
 * @param list 官方原始模型列表
 * @returns ModelFamilyGroup[]
 */
export function groupAvailableModels(list: AvailableModelItem[]): ModelFamilyGroup[] {
  const byFamily = new Map<string, ModelFamilyGroup>();

  for (const item of list) {
    const match = item.name.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    const family = match ? match[1].trim() : item.name.trim();
    const variantLabel = match ? match[2].trim() : "Default";
    const lowerFamily = family.toLowerCase();
    const vendor: ModelFamilyGroup["vendor"] = lowerFamily.includes("claude")
      ? "claude"
      : lowerFamily.includes("orchestrator")
        ? "orchestrator"
        : "gemini";
    const submenuTitle = vendor === "orchestrator" ? "Model variant" : "Thinking effort";

    let group = byFamily.get(family);
    if (!group) {
      group = { family, vendor, submenuTitle, variants: [] };
      byFamily.set(family, group);
    }
    group.variants.push({
      id: item.id,
      label: variantLabel,
      fullName: item.name,
    });
  }

  for (const group of byFamily.values()) {
    group.variants.sort((a, b) => {
      const oa = EFFORT_ORDER[a.label.toLowerCase()] ?? 99;
      const ob = EFFORT_ORDER[b.label.toLowerCase()] ?? 99;
      return oa - ob;
    });
  }

  return Array.from(byFamily.values());
}

/**
 * 仅在浏览器页面环境运行时绑定 DOM（允许单元测试安全导入 groupAvailableModels）。
 * @returns 无返回值
 */
function initDispatchWindow(): void {
  if (typeof document === "undefined" || !document.getElementById("prompt-input")) {
    return;
  }

  const bridge = getBridge();
  const promptEl = document.getElementById("prompt-input") as HTMLTextAreaElement;
  const pathLineEl = document.getElementById("selected-path") as HTMLDivElement;
  const statusEl = document.getElementById("status-msg") as HTMLSpanElement;
  const sendBtn = document.getElementById("btn-send") as HTMLButtonElement;
  const copyGoBtn = document.getElementById("btn-copy-go") as HTMLButtonElement;
  const closeBtn = document.getElementById("btn-close") as HTMLButtonElement;
  const pickDirBtn = document.getElementById("btn-pick-dir") as HTMLButtonElement;
  const refreshModelsBtn = document.getElementById("btn-refresh-models") as HTMLButtonElement;

  const cascadeEl = document.getElementById("model-cascade") as HTMLDivElement;
  const mcTrigger = document.getElementById("mc-trigger") as HTMLButtonElement;
  const mcValue = document.getElementById("mc-value") as HTMLSpanElement;
  const mcFamilyList = document.getElementById("mc-family-list") as HTMLDivElement;
  const mcSubmenu = document.getElementById("mc-submenu") as HTMLDivElement;

  let projects: LocalProjectItem[] = [];
  let modelGroups: ModelFamilyGroup[] = [];
  let selectedProjectId = "";
  let selectedCwd = "";
  let selectedModelId = "";
  let hoveredFamily = "";
  let projectSelect: CustomSelect;

  /**
   * 更新底部 Project / 目录提示行。
   * @returns 无返回值
   */
  function updatePathHint(): void {
    if (!selectedProjectId && !selectedCwd) {
      pathLineEl.textContent = "Project：No Project（不绑定工程，独立对话执行）";
      pathLineEl.title = "No Project";
      return;
    }
    const proj = projects.find((p) => p.id === selectedProjectId);
    if (proj) {
      pathLineEl.textContent = `Project：${proj.name}${proj.path ? ` · ${proj.path}` : ""}`;
      pathLineEl.title = proj.path || proj.name;
    } else {
      pathLineEl.textContent = `自定义目录：${selectedCwd}`;
      pathLineEl.title = selectedCwd;
    }
  }

  /**
   * 获取指定模型家族图标 HTML。
   * @param vendor 厂商分类
   * @returns 图标标记
   */
  function vendorIconHtml(vendor: ModelFamilyGroup["vendor"]): string {
    if (vendor === "claude") return `<span class="mc-icon mc-icon-claude">✳</span>`;
    if (vendor === "orchestrator") return `<span class="mc-icon mc-icon-orch">◎</span>`;
    return `<span class="mc-icon mc-icon-gemini">✦</span>`;
  }

  /**
   * 同步更新模型触发按钮显示文本。
   * @returns 无返回值
   */
  function syncModelTriggerText(): void {
    if (!selectedModelId) {
      mcValue.textContent = "默认模型（跟随全局设置）";
      return;
    }
    for (const g of modelGroups) {
      const hit = g.variants.find((v) => v.id === selectedModelId);
      if (hit) {
        mcValue.textContent = `${g.family} · ${hit.label}`;
        return;
      }
    }
    mcValue.textContent = selectedModelId;
  }

  /**
   * 关闭模型二级菜单。
   * @returns 无返回值
   */
  function closeModelMenu(): void {
    cascadeEl.classList.remove("open");
    mcSubmenu.classList.remove("visible");
    hoveredFamily = "";
  }

  /**
   * 渲染指定模型家族对应的二级思考强度/变体菜单。
   * @param group 目标模型家族
   * @param anchorTop 对应一级行相对主菜单底部的对齐提示
   * @returns 无返回值
   */
  function openSubmenuFor(group: ModelFamilyGroup, rowEl: HTMLElement): void {
    hoveredFamily = group.family;
    mcSubmenu.innerHTML = "";

    const head = document.createElement("div");
    head.className = "mc-sub-head";
    head.textContent = group.submenuTitle;
    mcSubmenu.appendChild(head);

    for (const v of group.variants) {
      const item = document.createElement("div");
      const isSelected = selectedModelId === v.id;
      item.className = `mc-sub-item${isSelected ? " selected" : ""}`;
      item.innerHTML = `<span>${v.label}</span><span>${isSelected ? "✓" : ""}</span>`;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        selectedModelId = v.id;
        syncModelTriggerText();
        renderModelMenu();
        closeModelMenu();
      });
      mcSubmenu.appendChild(item);
    }

    mcSubmenu.classList.add("visible");
    // 按主菜单边界精确钳制二级菜单纵向位置，确保顶部与底部永不被窗口裁切
    const menuEl = document.getElementById("mc-menu")!;
    const menuRect = menuEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const subRect = mcSubmenu.getBoundingClientRect();
    const desiredTop = rowRect.top - menuRect.top - 4;
    const minTop = Math.max(0, 10 - menuRect.top);
    const maxTop = Math.max(minTop, menuRect.height - subRect.height);
    mcSubmenu.style.top = `${Math.round(Math.max(minTop, Math.min(maxTop, desiredTop)))}px`;

    mcFamilyList.querySelectorAll<HTMLDivElement>(".mc-item[data-family]").forEach((el) => {
      el.classList.toggle("active-parent", el.dataset.family === group.family);
    });
  }

  /**
   * 渲染一级模型家族列表。
   * @returns 无返回值
   */
  function renderModelMenu(): void {
    mcFamilyList.innerHTML = "";

    // 顶部的默认模型项
    const defaultItem = document.createElement("div");
    defaultItem.className = `mc-item${!selectedModelId ? " selected-direct" : ""}`;
    defaultItem.innerHTML = `
      <div class="mc-item-left">
        <span class="mc-icon">○</span>
        <span class="mc-family-name">默认模型（跟随全局）</span>
      </div>
      <span class="mc-right-mark check">${!selectedModelId ? "✓" : ""}</span>
    `;
    defaultItem.addEventListener("mouseenter", () => {
      mcSubmenu.classList.remove("visible");
      hoveredFamily = "";
      mcFamilyList.querySelectorAll(".mc-item").forEach((el) => el.classList.remove("active-parent"));
    });
    defaultItem.addEventListener("click", (e) => {
      e.stopPropagation();
      selectedModelId = "";
      syncModelTriggerText();
      renderModelMenu();
      closeModelMenu();
    });
    mcFamilyList.appendChild(defaultItem);

    const div = document.createElement("div");
    div.className = "mc-divider";
    mcFamilyList.appendChild(div);

    if (modelGroups.length === 0) {
      const loadingRow = document.createElement("div");
      loadingRow.className = "mc-item";
      loadingRow.textContent = "正在加载官方模型…";
      mcFamilyList.appendChild(loadingRow);
      return;
    }

    modelGroups.forEach((group) => {
      const selectedVariant = group.variants.find((v) => v.id === selectedModelId);
      const hintVariant =
        selectedVariant?.label ??
        group.variants.find((v) => v.label.toLowerCase() === "medium")?.label ??
        group.variants.find((v) => v.label.toLowerCase() === "high")?.label ??
        group.variants[0]?.label ??
        "";

      const row = document.createElement("div");
      row.className = `mc-item${hoveredFamily === group.family ? " active-parent" : ""}`;
      row.dataset.family = group.family;
      row.innerHTML = `
        <div class="mc-item-left">
          ${vendorIconHtml(group.vendor)}
          <span class="mc-family-name">${group.family}</span>
          <span class="mc-variant-hint">${hintVariant}</span>
        </div>
        <span class="mc-right-mark${selectedVariant ? " check" : ""}">${selectedVariant ? "✓" : "›"}</span>
      `;

      row.addEventListener("mouseenter", () => {
        openSubmenuFor(group, row);
      });
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        openSubmenuFor(group, row);
      });
      mcFamilyList.appendChild(row);
    });
  }

  /**
   * 填充 Project 下拉选项（顶部固定包含 No Project）。
   * @param list 本机工程列表
   * @param fallbackCwd 最近活跃会话 cwd
   * @returns 无返回值
   */
  function applyProjectOptions(list: LocalProjectItem[], fallbackCwd?: string): void {
    projects = list;
    const opts: CustomSelectOption[] = [
      { value: "none", label: "No Project" },
      ...list.map((p) => ({
        value: `proj:${p.id}`,
        label: p.name,
      })),
    ];
    projectSelect.setOptions(opts);

    if (fallbackCwd) {
      const matched = list.find((p) => p.path && p.path === fallbackCwd);
      if (matched) {
        selectedProjectId = matched.id;
        selectedCwd = matched.path;
        projectSelect.setValue(`proj:${matched.id}`);
        updatePathHint();
        return;
      }
    }

    if (list.length > 0) {
      selectedProjectId = list[0].id;
      selectedCwd = list[0].path;
      projectSelect.setValue(`proj:${list[0].id}`);
    } else {
      selectedProjectId = "";
      selectedCwd = "";
      projectSelect.setValue("none");
    }
    updatePathHint();
  }

  /**
   * 应用新的官方模型列表并刷新级联菜单。
   * @param list 官方模型列表
   * @returns 无返回值
   */
  function applyModelList(list: AvailableModelItem[]): void {
    modelGroups = groupAvailableModels(list);
    syncModelTriggerText();
    renderModelMenu();
  }

  /**
   * 提交任务至主进程。
   * @returns Promise<void>
   */
  async function submit(): Promise<void> {
    const prompt = promptEl.value.trim();
    if (!prompt) {
      statusEl.className = "status err";
      statusEl.textContent = "请输入任务内容";
      return;
    }
    sendBtn.disabled = true;
    statusEl.className = "status";
    statusEl.textContent = "正在派发…";

    const res = await bridge.dispatchTask({
      prompt,
      projectId: selectedProjectId || undefined,
      cwd: selectedCwd || undefined,
      model: selectedModelId || undefined,
    });

    sendBtn.disabled = false;
    if (res.ok) {
      statusEl.className = "status ok";
      statusEl.textContent = res.message;
      promptEl.value = "";
      window.setTimeout(() => {
        void bridge.closeCurrentWindow();
      }, 650);
    } else {
      statusEl.className = "status err";
      statusEl.textContent = res.message;
    }
  }

  mcTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    projectSelect?.close();
    if (cascadeEl.classList.contains("open")) {
      closeModelMenu();
    } else {
      cascadeEl.classList.add("open");
      renderModelMenu();
    }
  });

  document.addEventListener("click", (e) => {
    const target = e.target as Node | null;
    if (!target || !cascadeEl.contains(target)) {
      closeModelMenu();
    }
  });

  sendBtn.addEventListener("click", () => void submit());
  copyGoBtn.addEventListener("click", async () => {
    const prompt = promptEl.value.trim();
    if (!prompt) {
      statusEl.className = "status err";
      statusEl.textContent = "请输入任务内容";
      return;
    }
    statusEl.className = "status ok";
    statusEl.textContent = "已复制，切到 Antigravity 后按 ⌘+V 粘贴即可发送";
    promptEl.value = "";
    await bridge.copyAndOpenHostApp(prompt);
  });
  closeBtn.addEventListener("click", () => void bridge.closeCurrentWindow());
  pickDirBtn.addEventListener("click", async () => {
    closeModelMenu();
    const picked = await bridge.pickDirectory();
    if (!picked) return;
    const matched = projects.find((p) => p.path === picked);
    if (matched) {
      selectedProjectId = matched.id;
      selectedCwd = matched.path;
      projectSelect.setValue(`proj:${matched.id}`);
    } else {
      selectedProjectId = "";
      selectedCwd = picked;
      projectSelect.setValue("none");
    }
    updatePathHint();
  });

  refreshModelsBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    refreshModelsBtn.disabled = true;
    const fresh = await bridge.getAvailableModels(true);
    applyModelList(fresh);
    refreshModelsBtn.disabled = false;
  });

  window.addEventListener("focus", () => {
    promptEl.focus();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (cascadeEl.classList.contains("open")) {
        closeModelMenu();
      } else {
        void bridge.closeCurrentWindow();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  });

  /**
   * 异步拉取工程与模型列表。
   * @returns Promise<void>
   */
  async function bootstrap(): Promise<void> {
    projectSelect = new CustomSelect({
      container: document.getElementById("project-select")!,
      options: [{ value: "none", label: "No Project" }],
      onChange: (val) => {
        closeModelMenu();
        if (val.startsWith("proj:")) {
          const id = val.slice(5);
          const found = projects.find((p) => p.id === id);
          selectedProjectId = found?.id ?? "";
          selectedCwd = found?.path ?? "";
        } else {
          selectedProjectId = "";
          selectedCwd = "";
        }
        updatePathHint();
      },
    });

    const [projList, sessions, cachedModels] = await Promise.all([
      bridge.listLocalProjects(),
      bridge.listSessions(),
      bridge.getAvailableModels(false),
    ]);

    applyProjectOptions(projList, sessions[0]?.cwd);
    applyModelList(cachedModels);
    if (cachedModels.length === 0) {
      statusEl.textContent = "首次拉取官方模型列表中…";
      const fresh = await bridge.getAvailableModels(true);
      applyModelList(fresh);
      statusEl.textContent = "复制切到 App 后按 ⌘+V 即可发进桌面端可见对话列表";
    }
    promptEl.focus();
  }

  void bootstrap();
}

initDispatchWindow();
