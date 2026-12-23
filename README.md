# Antigravity Pet 应用说明文档

**Antigravity Pet** 是一款专为 macOS 设计的 **Antigravity 双形态像素桌面宠物与实时状态伴侣**。通过官方 Hooks 实时同步任务执行状态、账号配额、上下文占用与多维用量统计，提供**始终置顶的桌面宠物**与**自动贴合客户端输入框上方的轻量像素吉祥物**两种独立形态，并内置轻量伴侣成长等级、周度习惯称号与像素烟花特效。

> **快速下载安装**：前往本仓库 [Releases 页面](https://github.com/apuapufzo/antigravity-pet/releases) 下载最新 `macOS (Apple Silicon / arm64)` `.dmg` 安装包，拖入「应用程序」文件夹即可使用（首次打开前请先查看下方「四、安装与首次打开说明」）。

### 界面预览（均使用脱敏演示数据渲染）

| 桌面宠物与单击指标浮卡 | 快捷派发任务浮窗 |
| :---: | :---: |
| ![桌面宠物与单击指标浮卡](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/pet-hover-card.png) | ![快捷派发任务浮窗](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/quick-dispatch.png) |

| 桌面宠物与伴侣成长预览 | 官方配额与上下文监控 |
| :---: | :---: |
| ![桌面宠物与伴侣成长预览](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/desktop-pet-preview.png) | ![官方配额与上下文监控](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/metrics-quota.png) |

| 多维用量趋势与统计 | 活跃会话管理（真实标题与子代理折叠） |
| :---: | :---: |
| ![多维用量趋势与统计](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/usage-stats.png) | ![活跃会话管理](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/active-sessions.png) |

| 提醒与关怀（定时事件与专注关怀） | 像素复古风格与应用设置 |
| :---: | :---: |
| ![提醒与关怀](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/reminders-wellness.png) | ![像素复古风格与应用设置](https://raw.githubusercontent.com/apuapufzo/antigravity-pet/main/docs/screenshots/pixel-theme-settings.png) |

---

## 一、核心功能一览

### 1. 双形态像素宠物（完全独立配置）
应用支持同时开启或单独启用两种形态，各自拥有独立的角色、大小、透明度、气泡与置顶策略：
- **桌面宠物（Desktop Pet）**：始终悬浮于其他应用窗口上方，支持跨 macOS 桌面空间与全屏窗口上方可见，拖拽后自动记忆屏幕坐标。
- **输入框吉祥物（Prompt Mascot）**：由原生 Swift 窗口追踪助手驱动，自动跟随 `Antigravity.app` 或 `Antigravity IDE.app` 窗口位置贴合在输入框上方；拖拽微调后按宿主客户端分别记忆相对锚点偏移。

### 2. 12 种细分实时状态联动
通过官方 Hooks + Unix Domain Socket（`~/.antigravity-pet/ipc.sock`）毫秒级同步宿主工作状态：
- `idle`（空闲）/ `sleep`（空闲超时自动休眠变淡，飘出像素 `Zzz`）
- `thinking`（思考中）/ `reading`（读取文件）/ `coding`（编写或修改代码）
- `command`（执行终端命令）/ `searching`（检索代码或网页）/ `subagent`（子代理/蜂群协作）
- `running`（通用执行）/ `needs_input`（等待确认或选择）
- `ready`（任务完成欢呼）/ `happy`（摸头或升级庆祝）/ `blocked`（执行异常或错误）

### 3. 浮窗交互手势
| 交互操作 | 桌面宠物 | 输入框吉祥物 |
| :--- | :--- | :--- |
| **鼠标移入** | 显示当前实时状态像素气泡 | 显示紧凑状态气泡 |
| **单击** | 轻跳反馈，并弹出 / 收起**指标信息浮卡** | 轻跳反馈，弹出 / 收起指标浮卡（开启时） |
| **双击** | 可配置：快捷派发任务 / 打开宿主界面（若宿主已在前台则自动触发摸头开心动画）/ 摸头互动 | 摸头互动（关闭单击浮卡时即点即触发） |
| **按住拖拽** | 自由移动并记忆屏幕位置 | 微调位置并按当前宿主记住相对偏移 |
| **Option + 单击** | 摸头互动（开心动画 + 像素爱心） | 摸头互动 |
| **Shift + 单击** | 快速轮换宠物角色 | 快速轮换吉祥物角色 |
| **右键点击** | 打开快捷菜单（唤起宿主、快捷派发、切换角色、隐藏、刷新配额、打开主界面） | 同左 |

> 唤起宿主窗口支持从 macOS Dock 最小化（黄灯收起）状态可靠还原并置前。

### 4. 快捷派发任务弹窗
双击桌面宠（或通过托盘/右键菜单）可唤出轻量化任务派发弹窗：
- **工作目录选择**：支持快速选择本机工程目录、`无工作区（No Project）` 或系统文件夹选择器。
- **模型二级分组菜单**：基于官方 `agy models` 自动按模型家族与思考强度（Low / Medium / High 等）分组展示真实模型原名。
- **双派发方式**：
  - **通过 CLI 派发**：调用官方 `agy` CLI 发起任务；
  - **复制并切到 App**：自动复制任务文本并切换至 `Antigravity.app`，弹出系统通知与桌宠气泡提醒按 `⌘+V` 粘贴进桌面端可见对话列表。

### 5. 待确认提醒与可选工具审批
- **提问 / 选择预览（默认开启）**：当宿主触发 `ask_question` 等向用户提问或给出选项的场景时，在桌宠旁弹出多题分页预览卡片（展示单选/多选与推荐项），点击「切回宿主」一键直达处理；不影响 Turbo 模式。
- **高风险工具审批（默认关闭，按需开启）**：可勾选需要审批的工具（如 `run_command`、`write_file`、`edit_file`），在 `PreToolUse` 阶段挂起并由桌宠卡片点击「允许 / 拒绝 / 交给宿主」；超时自动交还宿主确认，绝不静默误放行。

### 6. 官方配额、上下文监控与多维用量统计
- **配额与监控页**：
  - 调用官方 `agy usage` 拉取 **5h 配额** 与 **周配额** 剩余百分比及重置时间（含倒计时）；
  - 支持按模型分组独立勾选显示/隐藏（如仅看 Gemini 或同时看其他模型），主界面、单击浮卡与菜单栏托盘实时联动；
  - 实时显示当前模型名、**上下文窗口占用（按宿主 512K 窗口口径，保留 1 位小数）**、首阶段响应耗时、端到端生成均速、会话/今日 Token 与缓存命中率。
- **调用明细页**：
  - 按时间倒序展示单次调用速率、首阶段耗时、输入/输出、缓存命中率与预估费用；
  - 自动解析父子会话树，以彩色会话轨道与 **`主` / `子` / `蜂`** 徽章区分主代理、子代理与蜂群成员，支持按角色筛选。
- **活跃会话页**：
  - 实时展示来自 `Antigravity.app` / `Antigravity IDE.app` / CLI 的会话卡片，自动提取真实对话标题并标注 **`主` / `子` / `蜂`** 角色与工作区标签；
  - 默认展示主会话及运行中的子代理，自动折叠已结束的一次性子代理（可一键切换查看「全部」），并支持「清理已休眠」一键清理历史休眠快照。
- **用量统计页**：
  - 支持 `今天 / 1 天 / 7 天 / 14 天 / 30 天 / 全部` 六档时间窗口；
  - 展示总 Token、调用次数、预估费用、输入/缓存/输出三色构成条、可悬停查看明细的平滑面积趋势图，以及 **模型 / 项目 / 会话** 三维度排行榜。

### 7. 伴侣轻量成长系统与拟人化情境气泡
直接嵌入「桌面宠物」与「输入框吉祥物」的**实时预览区**（无需额外侧边栏菜单），并可选在单击浮卡展示 1 行：
- **双口径计算**：
  - **等级与 XP（全量历史累计，只增不减）**：剔除占比极高的缓存读取 Token，仅按真实输出量与有效完成轮次经平滑曲线合成，防止刷屏；
  - **习惯称号（严格按近 7 天工作周动态评定）**：自动识别 8 种工作节奏，包括**灵感对话家**（纯对话问答为主）、**代码工匠**、**终端极客**、**蜂群指挥官**、**缓存炼金师**、**全能搭档**、**本周充电中**（老用户本周低活跃期）与**初遇搭档**（新用户累计不足 15 轮）。
- **专属像素特效与非侵入式提醒**：
  - **升级庆祝**：仅在任务结束间隙触发，播放 `happy` 欢呼双跳 + 彩色像素烟花彩纸 + 星光粒子，与普通摸头爱心清晰区分；预览区支持点击「试看特效」直接体验；
  - **新称号解锁**：周度称号切换时播放金色星光与气泡提示（带 1 小时防抖冷却）；
  - **拟人化温和提醒**：5h 配额偏低（30 分钟冷却）或上下文占用 ≥ 85%（同会话 20 分钟冷却）时在非繁忙间隙轻提示，不打断工作态、不抢系统焦点。

### 8. 提醒与关怀（独立菜单）
- **定时事件提醒**：
  - 支持单次 / 每天 / 工作日 / 每周重复与自研像素风日历/时间选择器，毫秒级精准对齐目标时间；
  - 到点时在桌宠上方弹出常驻提醒浮窗并伴随像素小闹钟动画，支持 **「5 分钟后」** 暂缓（不偏移原重复计划）与 **「知道了」** 确认，可选柔和系统提示音；
  - 合盖或锁屏期间错过的提醒在 30 分钟内解锁自动补提，超时归档不轰炸。
- **智能健康关怀**：
  - 支持 **智能连续专注感知**（不在任务繁忙态打断）与 **固定间隔定时** 双模式；
  - 零敏感权限感知全系统盯屏活跃时长、未插电低电量（≤ 20%）与设备发热状态，锁屏/合盖自动暂停；
  - 内置喝水、起身活动、远眺护眼、去趟洗手间 4 组主题轮换，各配专属动作编排与像素小道具特效；气泡支持轻点回应，不点也会自然淡出；
  - 支持添加多组自定义免打扰时段（如午休 + 夜间睡眠，兼容跨午夜）。

### 9. 双视觉风格外观、联名主题同步与应用内更新
- **双视觉风格实时切换（「应用设置」）**：支持在 **液态玻璃**（仿 Apple 柔和圆角与原生毛玻璃）与 **像素复古**（全控件统一像素描边与硬投影）两种界面风格间实时切换，均完整适配跟随系统 / 浅色 / 深色主题。
- **壁纸与取色**：内置多套预设渐变与本地壁纸导入（支持焦点位置、背景模糊与面板透明度调节），支持壁纸主色自动提取与原生屏幕吸管取色。
- **Antigravity 联名主题同步（官方 `/theme` 插件机制）**：
  - 默认关闭（不开启前绝不向宿主插件目录写入任何文件）；开启后在 `~/.gemini/config/plugins/antigravity-pet-theme/` 自动生成并热更新深/浅双模式主题预设 `Antigravity Pet`，关闭总开关自动卸载插件撤销壁纸并保留你的偏好配置；
  - 支持独立控制 **主题强调色同步**（按深/浅双模式自动执行 WCAG AA ≥ 4.5:1 对比度校正，面板实时展示写入宿主的精确 HEX 色值）、**首页（Home）壁纸模式**（跟随当前皮肤与自定义图片且超 4 MB 自动压缩 / 固定使用 16-bit 联名像素天际——**浅色晴空暖阳与热气球、深色新月星河与土星环** / 首页无壁纸）、**输入框与消息卡片质感**（柔和主题染色 / 纯净经典 / 轻透玻璃）以及 **对话区微透底纹**（默认关闭，4% ~ 25% 可调）；
  - 首次使用需在 Antigravity `Settings → Appearance` 下将 `Light Theme` 与 `Dark Theme` 的 `Preset` 分别选为 `Antigravity Pet`（更换主题色后若 `Preset` 旁出现 `↩`，点一下即可同步最新 `Accent`）。
- **左下角账号卡**：自动展示当前登录邮箱、首字母头像、订阅状态圆环与套餐徽章（`Pro` / `Ultra` / `Free`），点击刷新同步状态；点击账号卡可弹出悬浮微调小窗，按邮箱独立记忆本地自定义展示名与套餐档位。
- **版本更新检查与 DMG 一键下载**：
  - 启动后延迟静默检查 GitHub Releases 公开版本（默认开启，可在「应用设置」关闭；内置 12 小时冷却、ETag 缓存与 API 限流自动降级探测）；
  - 检测到新版本时在左上角显示轻量提醒入口，可查看更新日志，自由选择 **应用内直接下载适配本机芯片的 `.dmg` 并自动挂载打开**、跳转浏览器手动下载或忽略当前版本。
- **运行监测与诊断日志（「应用设置」右上角二级弹窗）**：
  - 轻量监测主进程事件循环卡顿、窗口焦态/无响应、慢 IPC 与渲染异常，自动脱敏本机主目录路径并按 2 MB 上限轮转写入 `~/.antigravity-pet/logs/app.log`（不记录对话内容与邮箱）；
  - 内置 **「重置浮窗状态」** 一键自愈入口，并在系统休眠唤醒、显示器变更及宿主切换原生全屏空间时自动恢复浮窗层级与鼠标穿透。

### 10. 内置角色库与自定义宠物导入
- **默认内置 3 套像素角色**：
  - `hajimi`（**哈基米**，默认）：Gemini 风格像素橘白小猫（9 行 57 帧 WebP）。
  - `atom-bot`（**星核机灵**）：Atom 风格紧凑像素小机器人（96×96 PNG）。
  - `atom-ghost`（**星云小幽**）：Atom 风格轻量悬浮像素小幽灵（96×96 PNG）。
- **扩展导入**：支持将符合 `pet.json` + 精灵表规范（兼容扩展格式与 Codex 9 行精简格式）的宠物目录放入 `~/.antigravity-pet/pets/` 或 `~/.codex/pets/`，在主界面点击「重新扫描宠物库」即可直接使用。

---

## 二、完整配置项说明

所有配置均以原子写入方式保存在本地 `~/.antigravity-pet/config.json`，升级版本时自动向后兼容合并默认值。

### 1. 桌面宠物（`desktopPet`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `visible` | `true` | 是否显示桌面宠物浮窗 |
| `pet` | `"hajimi"` | 当前桌面宠物角色 ID |
| `scale` | `0.85` | 显示缩放倍率（`0.3` ~ `1.5`） |
| `opacity` | `1.0` | 基础不透明度（`0.4` ~ `1.0`） |
| `alwaysOnTop` | `true` | 是否始终置顶于其他应用窗口上方 |
| `visibleOnAllWorkspaces` | `true` | 是否跨 macOS 桌面空间及全屏窗口上方可见 |
| `hostScope` | `"both"` | 监听的宿主范围：`both` / `antigravity` / `antigravity-ide` |
| `doubleClickAction` | `"dispatch"` | 双击动作：`dispatch`（快捷派发）/ `host`（打开宿主，已在前台则摸头）/ `pet`（摸头） |
| `bubbleEnabled` | `true` | 是否启用像素状态气泡 |
| `showToolDetail` | `true` | 气泡是否展示具体工具明细（关闭时仅展示短状态名） |
| `bubbleSeconds` | `4` | 气泡自动隐藏秒数（`0` 表示任务态常驻，支持自定义秒数） |
| `idleFadeSeconds` | `300` | 空闲多久转入休眠变淡（`0` 为关闭，预设含 30s~10m，支持自定义秒数） |
| `sleepOpacity` | `0.35` | 休眠时的不透明度衰减比例（`0.1` ~ `0.95`） |
| `hoverCardEnabled` | `true` | 单击桌宠是否弹出指标信息浮卡 |
| `position` | `null` | 记忆的屏幕坐标 `{ x, y }`；`null` 表示默认右下角 |

### 2. 输入框吉祥物（`promptMascot`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `visible` | `true` | 是否显示输入框上方像素吉祥物 |
| `pet` | `"hajimi"` | 当前吉祥物角色 ID（独立于桌面宠） |
| `scale` | `0.55` | 缩放倍率（`0.25` ~ `1.0`） |
| `opacity` | `0.96` | 基础不透明度 |
| `sleepOpacity` | `0.45` | 休眠衰减比例 |
| `hostScope` | `"both"` | 跟随的宿主客户端范围 |
| `forceAlwaysOnTop` | `false` | 开启时宿主切后台仍保持显示；关闭时仅宿主在前台显示 |
| `bubbleEnabled` | `true` | 是否启用紧凑状态气泡 |
| `showToolDetail` | `false` | 紧凑气泡是否显示工具明细 |
| `hoverCardEnabled` | `false` | 单击吉祥物是否弹出指标浮卡 |
| `anchors` | 按宿主分别存储 | `antigravity` 与 `antigravity-ide` 各自的基准锚点（`bottom-center` / `bottom-right` / `bottom-left`）与 `offsetX` / `offsetY` 像素偏移 |

### 3. 配额、监控与浮卡展示（`metrics`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `pollIntervalMinutes` | `5` | 官方配额后台轮询间隔（分钟，支持自定义） |
| `metricsRefreshSeconds` | `2` | 活跃会话速率与调用明细的增量检查间隔（秒） |
| `statsRefreshSeconds` | `60` | 停留「用量统计」页时的自动刷新间隔（`0` 为仅手动） |
| `recentCallsLimit` | `50` | 调用明细表展示条数上限（支持自定义） |
| `hiddenQuotaGroups` | `[]` | 取消勾选隐藏的配额分组名列表（空数组表示全部展示） |
| `lowQuotaThreshold` | `10` | 5h 低配额告警与温和提醒百分比阈值 |
| `showQuotaInHover` | `true` | 单击浮卡是否显示账号配额与重置倒计时 |
| `showContextInHover` | `true` | 单击浮卡是否显示当前上下文窗口占用 |
| `showTokensInHover` | `true` | 单击浮卡是否显示会话用量与今日累计 |
| `showSpeedInHover` | `true` | 单击浮卡是否显示端到端生成均速 |
| `showLatencyInHover` | `true` | 单击浮卡是否显示首阶段响应耗时 |
| `showModelInHover` | `true` | 单击浮卡是否显示当前模型标签 |
| `showMetricsInTray` | `true` | macOS 菜单栏托盘下拉菜单是否展示指标摘要 |

### 4. 待确认与工具审批（`approval`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `questionPopupEnabled` | `true` | 宿主弹出 `ask_question` 等选项时是否显示桌宠预览卡片 |
| `enabled` | `false` | 是否开启 `PreToolUse` 高风险工具执行前桌宠审批拦截 |
| `tools` | `["run_command"]` | 启用拦截的工具名列表（可选 `run_command` / `write_file` / `edit_file`） |
| `timeoutSeconds` | `60` | 审批等待超时秒数（超时自动交还宿主确认） |

### 5. 伴侣成长与情境提醒（`growth`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `enabled` | `true` | 总开关：开启预览区、浮卡成长等级与周度习惯称号 |
| `personaBubblesEnabled` | `true` | 是否开启升级庆祝、新称号解锁、低配额与高上下文拟人化气泡 |
| `showInHoverCard` | `true` | 单击浮卡是否展示「伴侣成长」行（需总开关开启） |

### 6. 提醒与关怀（`wellness`、`reminders`）
| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `wellness.enabled` | `true` | 开启智能健康关怀提醒（关闭后零定时器运行） |
| `wellness.mode` | `"focus"` | 触发模式：`focus`（智能连续专注感知）/ `interval`（固定间隔定时） |
| `wellness.intervalMinutes` | `45` | 连续专注阈值 / 固定提醒间隔（分钟，随触发模式动态联动，支持 `5` ~ `360`） |
| `wellness.topics` | `["water","stretch","eyes","restroom"]` | 启用轮换的关怀场景主题 |
| `wellness.systemIdleTracking` | `true` | 零权限全系统盯屏时长感知（离席超 10 分钟自动复位） |
| `wellness.lowBatteryAlertEnabled` | `true` | 未插电低电量（≤ 20%）状态跃迁温和提醒 |
| `wellness.thermalAlertEnabled` | `true` | 设备发热降频状态温和提醒 |
| `wellness.quietHoursEnabled` | `false` | 是否启用自定义免打扰时段 |
| `wellness.quietRanges` | `[{"start":"22:00","end":"08:30"}]` | 多组自定义免打扰时段（最多 6 组，兼容跨午夜） |
| `reminders.soundEnabled` | `true` | 定时事件到点弹出浮窗时是否播放柔和系统提示音 |

### 7. 外观、联名主题同步、版本更新与本地账号微调（`ui`、`themeSync`、`update`、`accountOverrides`）
- `ui`：`theme`（`system` / `light` / `dark`）、`uiStyle`（`glass` / `pixel`）、`windowOpacity`、`panelOpacity`、`accentColor`、`autoAccentFromBg`、`bgPreset`（`default` / `celadon` / `sunset` / `aurora` / `sakura` / `custom`）、`customBg`、`bgPosX`、`bgPosY`、`bgBlur`。
- `themeSync`：
  - `enabled`（默认 `false`）：总开关；开启时热生成/更新联名主题插件，关闭时自动移除插件目录；
  - `syncAccent`（默认 `true`）：将桌宠强调色经深/浅双模式 WCAG AA 对比度校正后同步至宿主主题；
  - `homeWallpaperMode`（默认 `"follow"`）：`"follow"`（跟随桌宠皮肤/自定义壁纸）/ `"starlight"`（16-bit 联名像素天际：浅色晴空暖阳 + 深色新月星河）/ `"none"`（首页无壁纸）；
  - `composerStyle`（默认 `"tinted"`）：卡片与消息气泡质感，可选 `"tinted"`（柔和主题染色）/ `"classic"`（纯净经典）/ `"frosted"`（轻透玻璃）；
  - `syncChatWallpaper`（默认 `false`）与 `chatWallpaperOpacity`（默认 `0.10`，范围 `0.04` ~ `0.25`）：对话区低不透明度微透壁纸。
- `update`：`autoCheck`（默认 `true`，是否启动时静默检查 GitHub 新版本）、`ignoredVersion`（用户忽略的版本号）。
- `accountOverrides`：按小写邮箱键保存的本地展示名与订阅档位覆盖，例如：
  ```json
  {
    "demo.user@example.com": {
      "displayName": "Alex Chen",
      "planTier": "pro"
    }
  }
  ```

---

## 三、安全边界与隐私保护原则

本应用严格遵循**最小权限、纯本地运行、绝不越权触碰认证凭据**的设计原则：

### 1. 明确禁止触碰的敏感边界
- **绝不触碰认证凭据**：不读取、不解密、不访问任何 Google OAuth Access Token / Refresh Token、浏览器或 Electron 的 Session Cookie、凭据数据库或 macOS 系统钥匙串（Keychain）。
- **绝不探测私有进程与注入宿主安装包**：不读取宿主应用进程内存、命令行敏感参数或环境变量，不修改 `/Applications/Antigravity.app` 内部文件，不注入 CSS/JS，不调用任何未公开的内部私有 RPC 或远程调试端口；主题联动仅通过官方 `/theme` 插件目录机制实现，且不会强行切换用户当前主题。
- **绝不私自发起第三方网络上传**：应用自身不含任何埋点、遥测或用户数据上传；所有对话日志分析、成长计算、提醒调度与配置均在本地完成。仅在开启「自动检查新版本」或用户手动点击检查时向 GitHub Releases 发起公开只读版本查询（不附带任何账号或设备标识，可随时关闭）；涉及官方配额与模型清单的查询完全委托用户本机已安装的官方 `~/.gemini/bin/agy` CLI 执行。
- **绝不绕过系统权限控制**：macOS 辅助功能（Accessibility）权限完全由用户在系统设置中自主授予或撤销；未授权时应用不会尝试规避系统检查，仅降级为基础窗口定位。
- **绝不破坏用户既有配置**：安装或卸载 Hooks 时，仅操作 `~/.gemini/config/hooks.json` 下的独立 `"antigravity-pet"` 命名空间，保留用户已有的其他全部钩子配置。

### 2. 本机文件访问清单（完全透明）
| 路径 | 访问方式 | 用途说明 |
| :--- | :--- | :--- |
| `~/.gemini/config/hooks.json` | 读写（仅操作 `"antigravity-pet"` 键） | 安装/修复/卸载实时状态钩子 |
| `~/.gemini/config/plugins/antigravity-pet-theme/` | 按需读写（默认不创建，关闭总开关自动删除） | 仅在用户主动开启「联名主题同步」时写入标准 `/theme` 主题预设与壁纸资产 |
| `~/.gemini/bin/agy` | 执行公开子命令 | 调用 `agy usage`、`agy models` 及用户主动触发的快捷派发 |
| `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl` | **只读** | 增量统计 Token、速率、调用明细与成长称号（不上传、不修改原日志） |
| `~/.gemini/antigravity*/pricing_catalog.json`、`exchange_rate_cache.json` | **只读** | 获取模型公开定价、上下文窗口上限与汇率缓存 |
| 宿主非敏感基础配置文件（仅提取非凭据邮箱字段） | **只读** | 在主界面左下角展示当前登录邮箱标识 |
| `~/.antigravity-pet/` | 读写（应用自有目录） | 存放应用配置 `config.json`、定时提醒 `reminders.json`、更新检查缓存 `update-cache.json`、脱敏运行日志 `logs/app.log`、IPC Socket、统计缓存、自定义壁纸与宠物包 |

### 3. 进程安全隔离
- 所有 Electron 渲染窗口均强制启用 `contextIsolation: true`、`nodeIntegration: false`，仅通过 `electron/preload.ts` 暴露类型受限的 `window.agyPetAPI` 桥接方法。

---

## 四、安装、开发与日常维护

### 1. 直接下载发行版安装（普通用户推荐）
1. 前往 [GitHub Releases](https://github.com/apuapufzo/antigravity-pet/releases) 下载最新的 `Antigravity Pet-x.x.x-arm64.dmg`。
2. 双击打开 `.dmg`，将 `Antigravity Pet.app` 拖入 `/Applications`（应用程序）目录。
3. **下载发行版前请了解以下 3 项真实环境说明**：
   - **芯片架构说明**：当前预构建发行包面向 **Apple Silicon（M1 / M2 / M3 / M4，`arm64`）** macOS 14+。如使用 Intel Mac，请参考下方「从源码构建」本地编译。
   - **解除 macOS 未公证隔离提示**：应用目前采用开源 Ad-hoc 签名，未经过付费 Apple Developer ID 公证。从网页下载后首次打开若提示“应用已损坏”或“无法验证开发者”，请在终端执行以下一行标准命令清除下载隔离属性后再打开：
     ```bash
     xattr -cr "/Applications/Antigravity Pet.app"
     ```
   - **Hooks 实时同步前置条件**：实时状态联动通过本机 `Node.js`（18+）运行轻量桥接脚本。应用会自动探测 `nvm`、Homebrew（`/opt/homebrew/bin/node`）与 `/usr/local/bin/node`（也可通过环境变量 `AGY_PET_NODE_BIN` 指定自定义路径）。

### 2. 从源码构建与开发命令
- **操作系统**：macOS 14 (Sonoma) 及以上
- **开发构建依赖**：Node.js 22+、Xcode Command Line Tools（提供 `swiftc` 用于编译原生窗口追踪助手）

```bash
# 克隆仓库并进入目录
git clone https://github.com/apuapufzo/antigravity-pet.git
cd antigravity-pet

# 安装依赖
npm install

# 运行自动化单元测试
npm test

# 本地开发编译并启动
npm start

# 打包并安装到 /Applications/Antigravity Pet.app
npm run install:mac

# 生成经过深度 Ad-hoc 签名的可分发 DMG 镜像（输出至 release/ 目录）
npm run package:dmg
```

### 3. 首次使用配置步骤
1. 打开 `/Applications/Antigravity Pet.app`，进入左侧 **「接入与说明」** 页。
2. 点击 **「一键安装 / 修复 Hooks」**（若应用移动过目录，启动时也会自动修正钩子脚本路径）。
3. 如需启用「输入框吉祥物精准贴合」与「从最小化恢复宿主窗口」，在 **系统设置 → 隐私与安全性 → 辅助功能** 中勾选 `Antigravity Pet`。
   > 提示：本地重新打包构建会刷新应用 Ad-hoc 签名哈希。若更新后发现辅助功能未生效，在系统设置中选中 `Antigravity Pet` 点 `-` 移除后再重新勾选即可。

### 4. 性能与资源保障机制
- **日志增量尾读**：高频 Hook 期间按字节偏移只读 `transcript.jsonl` 新增尾部，跳过占体积 90%+ 的无关工具输出行，避免主进程阻塞。
- **异步流式统计**：历史与活跃日志扫描均走 `fs.promises` 异步读写与事件循环分片让出，不卡死主界面点击与菜单切换。
- **后台零空转**：关闭主界面（隐藏到托盘）或隐藏指标浮卡后自动暂停预览 Canvas 动画、定时器与 DOM 更新，仅在恢复可见时一次性同步最新状态。

### 5. 彻底卸载
1. 在应用内 **「接入与说明」** 页点击 **「卸载 Hooks」**（无损移除 `~/.gemini/config/hooks.json` 中的 `"antigravity-pet"` 条目）；若曾开启「联名主题同步」，在 **「应用设置」** 关闭其总开关即可自动清理 `~/.gemini/config/plugins/antigravity-pet-theme/`。
2. 退出应用，将 `/Applications/Antigravity Pet.app` 移入废纸篓。
3. 如需清理全部本地配置与缓存，删除自有数据目录：
   ```bash
   rm -rf ~/.antigravity-pet
   ```

---

## 五、开源协议

本项目基于 [MIT License](LICENSE) 开源。
