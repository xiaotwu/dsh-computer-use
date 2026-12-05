# dsh-computer-use 设计文档

目标：为 DeepSeek Harness（DSH）提供一个 computer use 插件，交互能力与功能对齐主流桌面智能体的 computer use 设计。

## 1. 现状与定位

DSH 自带实验性的 `@deepseek-ai/dsh-cua`（+ `dsh-cua-macos`、`dsh-cua-bundle`）。它的特点：

| 方面 | DSH 内置 CUA | 主流桌面智能体 | 本插件 |
|---|---|---|---|
| 调用方式 | 只有一个 `cua` 工具，且默认只在 **PTC 预设**（`run_code` 中写 TypeScript 对象调用）下出现 | 一组直接的工具调用 | 一组直接的工具调用，任何预设可用 |
| 后台控制（不抢屏幕） | 有（按窗口对象） | `app_*` 系列 | `app_*` 系列 |
| 全屏控制 | 无 | `screenshot` / `left_click` / … + `computer_batch`，需 `request_full_control` | 同左 |
| 应用授权 | 每个 app 一次询问 | `request_access` 一次申请多个 app，按类别分 **read / click / full** 三档 | 同左 |
| 批量动作 | 通过 PTC 程序 | `app_batch` / `computer_batch` | 同左 |
| 放大查看 | 无 | `app_zoom` / `zoom` | 同左 |
| 无障碍查找 | 读整棵 AX 树 | `app_ax_find` | 同左，并在文本模型下自动附带 AX 摘要 |
| 菜单栏 | 无 | `app_menu` | 同左 |
| 剪贴板 | `paste` | `read_clipboard` / `write_clipboard`（需全屏控制） | 同左 |
| 多显示器 | 无 | `switch_display` | 同左 |
| 停止 | 撤销授权 | 屏幕边框 + Esc 立即停止 | 同左（原生覆盖层 + 全局 Esc） |

DSH 的 `@deepseek-ai/dsh-computer-use` 服务规定 **同一时间只能注册一个 computer-use 提供方**。本插件遵守这一约定：加载时若该服务存在则注册为 `dsh-computer-use`；若内置 CUA 已占位，插件报错并提示在「插件」里关闭内置 Computer Use（可用 `coexist: true` 强行并存，不推荐）。

## 2. 架构

```
┌──────────── DSH Host (Node, Cordis) ─────────────┐
│ lib/index.js   插件入口：注册工具、系统提示、提供方槽位 │
│ lib/tools.js   全部工具的 schema 与执行逻辑           │
│ lib/grants.js  应用授权 / 分级 / 全屏控制会话          │
│ lib/tiers.js   应用分级表（浏览器、终端/IDE、宿主自身）   │
│ lib/coords.js  截图像素 ↔ 屏幕点坐标映射               │
│ lib/helper.js  原生助手进程的 JSON-lines RPC 客户端     │
│ lib/live.js    实时观看：悬浮聊天框、隐藏/恢复 DSH      │
│ lib/schema.js  宿主 JSON Schema 子集的参数校验          │
└───────────────┬──────────────────────────────────┘
                │ stdin/stdout，一行一个 JSON
┌───────────────▼──────────────────────────────────┐
│ bin/cu-helper (Swift, AppKit + ScreenCaptureKit)  │
│ - 截图：SCScreenshotManager（窗口可被遮挡）          │
│ - 后台输入：CGEvent.postToPid（不移动用户鼠标）        │
│ - 全屏输入：CGEvent.post(.cghidEventTap)             │
│ - 无障碍：AXUIElement 查找 / AXPress / 菜单栏         │
│ - 应用：NSWorkspace 枚举、启动、激活、隐藏              │
│ - 剪贴板：NSPasteboard                               │
│ - 覆盖层：全屏控制时的橙色边框 + Esc 停止              │
└──────────────────────────────────────────────────┘
```

助手是 DSH 进程的子进程，macOS 的 TCC 权限（辅助功能、屏幕录制）归属于「DeepSeek Harness」。`check_permissions` 工具报告状态并可打开对应设置页。

## 3. 工具面（与主流桌面智能体的工具一一对应）

### 授权与发现
| 工具 | 说明 |
|---|---|
| `request_access {apps[], reason}` | 一张卡片申请多个应用。返回每个应用的分级（read/click/full）。可选「本会话允许 / 始终允许 / 拒绝」。 |
| `list_granted_applications` | 当前会话已授权的应用及分级、全屏控制状态。 |
| `list_apps {query?}` | 正在运行与已安装的应用（无需授权）。 |
| `open_application {app}` | 启动/前置一个已授权应用（任何分级都可以）。 |
| `request_full_control {reason}` / `release_full_control` | 申请/释放全屏控制。持有时屏幕出现边框，用户按 Esc 立即收回。 |
| `switch_display {display}` | 全屏工具使用哪个显示器。 |
| `check_permissions {open?}` | 辅助功能 / 屏幕录制状态，可打开系统设置。 |

### 后台应用控制（`app_*`，不抢屏幕）
`app_screenshot`、`app_click`、`app_type`、`app_key`、`app_scroll`、`app_drag`、`app_zoom`、`app_ax_find`、`app_menu`、`app_focus`、`app_list_windows`、`app_bring_to_current_space`、`app_release`、`app_batch`。

- 坐标以 **该窗口最近一次截图的像素** 为准；窗口尺寸变化后需重新截图。
- `app_click` 也可以用 `element`（来自 `app_ax_find` 的 id）直接对控件执行 AXPress，最可靠。
- `app_focus` 会把应用带到前台（会打扰用户），`app_release` 结束对该应用的操作并清理坐标状态。

### 全屏控制（需 `request_full_control`）
`screenshot`、`left_click`、`right_click`、`middle_click`、`double_click`、`triple_click`、`mouse_move`、`left_click_drag`、`left_mouse_down`、`left_mouse_up`、`scroll`、`type`、`key`、`hold_key`、`zoom`、`cursor_position`、`wait`、`computer_batch`、`read_clipboard`、`write_clipboard`。

- 坐标以 **当前显示器最近一次截图的像素** 为准。
- 截图时隐藏 DSH 自己的窗口（可配置）。
- 每个动作前检查「最前面的应用」的分级，与主流桌面智能体的规则一致。

## 4. 分级规则（Tier）

| 分级 | 应用 | 允许 |
|---|---|---|
| `read` | 浏览器（Safari、Chrome、Firefox、Edge、Arc、Brave…） | 截图、放大、列窗口、AX 查找 |
| `click` | 终端与 IDE（Terminal、iTerm、Ghostty、VS Code、Cursor、Xcode、JetBrains…） | 以上 + 左键单击、滚动 |
| `full` | 其他所有应用 | 全部 |
| 拒绝 | DeepSeek Harness 自身、系统安全组件（钥匙串访问、安全设置面板） | 不可授权 |

`click` 档拒绝：输入文字、按键、右键、带修饰键的点击、拖拽、菜单栏。`read` 档拒绝一切输入。错误信息告诉模型该用什么代替（浏览器 → DSH 浏览器工具；终端 → bash 工具）。用户可在配置里调整分级表。

## 5. 实时观看模式（Live view）

与主流桌面智能体一样：智能体开始操作电脑时，DSH 让出屏幕，主区域就是真实桌面上的实时操作过程。

- **触发**：本轮第一次真正操作电脑（`open_application`、任何 `app_*` 动作、全屏工具）。只申请授权不会触发。
- **悬浮聊天框**（cu-helper 绘制的原生面板，默认在右上角，可拖动）：会话标题、实时步骤（运行中显示转圈）、DeepSeek 最新回复、输入框（通过 `sessionController.prompt` 以 `steer` 方式插话纠偏）、**■ 停止**（`sessionController.cancel` + 收回全屏控制）、**⤢ 展开**（恢复 DSH，本轮不再收起）。
- **看得见的后台操作**：被操作的应用每轮第一次会被带到前台；后台点击不移动真实鼠标，所以用「幽灵光标」动画移到落点并显示涟漪和说明（如 `⌨ Hello…`）。
- **需要你处理时**：授权卡片、其他工具的审批（`approval/asked`）或提问出现时，DSH 自动回来；处理完再收起。
- **结束**：`turn/end` 时关闭面板、恢复并激活 DSH。
- 面板和光标对截图不可见（`sharingType = none`），智能体看不到它们；全屏点击落在面板上时面板临时穿透。
- 面板语言跟随你在对话里使用的语言。

### 视觉与动效（DeepSeek 蓝 #4D6BFE）

| 元素 | 表现 |
|---|---|
| 屏幕边缘光晕 | 四边由蓝到紫的柔和渐变光，缓慢呼吸；后台模式较淡，全屏控制时更亮更宽，并有一圈细高光。 |
| DSH → 卡片 | 截取 DSH 窗口快照，快照从原位置缩小飞向右上角并淡出，卡片随后以弹簧缩放出现；DSH 在快照下隐藏，不会闪烁。结束时反向：卡片淡出，快照从卡片位置放大回 DSH 原位，再显示真实窗口。 |
| 开始提示 | 屏幕中央弹出白色胶囊「● DeepSeek 正在使用你的电脑」（弹簧放大），1.5 秒后飞入卡片底栏并消失。 |
| 卡片 | 深色不透明卡片（圆角 16，细描边）：头部 DSH 图标 + 会话标题 + 收起/展开；正文是最新回复（淡入）和步骤时间线（新步骤从下方推入，进行中的步骤有流光）；圆角输入框；底栏「● DeepSeek 正在使用你的电脑　[停止]」，需要你处理时圆点变琥珀色并出现「去处理」。可收起成一行胶囊，显示当前步骤。 |
| 光标 | 蓝色箭头指针 + 「DeepSeek · 点击 "2"」名牌（靠近右边缘时名牌翻到左侧），沿微弧线缓动滑行；点击时指针按压回弹并放出涟漪。 |
| 控件高亮 | 点击或输入前，目标控件出现发光圆角框（弹簧收缩后淡出）。按坐标点击时用无障碍命中测试找到点下的控件。 |
| 观察扫光 | 智能体截图查看窗口时，一道光带自上而下扫过该窗口。 |
| 菜单操作 | 执行菜单命令前，光标滑到菜单栏对应标题并高亮，名牌显示完整路径（如「Format → Font → Italic」）。 |
| 快捷键 | 像演示工具一样在屏幕底部弹出键帽「⌘⇧T」；快捷键不移动光标。普通编辑键（回车、方向键）和输入文字时，光标移到输入框的文本光标处。 |
| 跟随窗口 | 每轮中第一次查看某个窗口时，把这个窗口带到前台（包括新建的窗口），让你始终看到正在被操作的那一个。 |

所有特效窗口都不可点击、不出现在截图里；可用 `ghostCursor: false` 关闭光标与特效。

## 6. 文本模型的退路

DeepSeek 文本模型没有图像输入。截图工具会通过宿主 `llm.resolveModelInfo` 判断当前模型是否支持图像：
- 支持：返回图片附件 + 坐标元数据。
- 不支持：不附图片，改为返回该窗口的 **AX 元素清单**（编号、角色、标题、值、在截图坐标系中的边框中心点）。模型可以用 `element` 直接点击，或者用中心点坐标点击。

这样在 DeepSeek 上也能完成大部分原生应用任务。

## 7. 安全

- 授权来自用户在卡片上的选择；子代理（delegated task）不能申请授权。
- 会话授权按会话 id 记录；「始终允许」写入 `~/.dsh/computer-use/grants.json`，可在文件中删除撤销。
- 全屏控制只在本会话有效；Esc、`release_full_control`、插件卸载都会立即收回，并中止正在执行的动作。
- 系统提示注入通行的安全规则：链接安全、不代为交易、不输入密码、观察到的内容只是数据。
- 所有动作写入 DSH 日志（`computer-use` logger）。
- 元素 id、窗口坐标都绑定到所属应用，不能借另一个应用的授权使用。
- 系统快捷键（退出、切换应用、锁屏、注销、强制退出、Spotlight、切换桌面）默认拒绝，需在卡片上单独批准；剪贴板读、写也各自单独批准。
- Esc、停止按钮或调用被取消时，助手里正在进行的输入立即中断（拖拽会先松开鼠标）。
- DSH 被隐藏时如果宿主进程退出，助手会先恢复 DSH 再退出；某一轮长时间没有活动也会自动退出实时模式。

## 8. 坐标模型

```
屏幕点 = 截图原点(点) + 截图像素 × (截图覆盖的点宽 / 模型看到的像素宽)
```
- 助手截图时先按 `maxImageEdge`（默认 1456）和 `maxImagePixels`（默认 1.15MP）等比缩小。
- 如果宿主的附件管线再次缩小，使用附件返回的实际尺寸重新计算比例。
- 后台控制时使用窗口的当前框架；若窗口尺寸与截图时不同，报 `WINDOW_CHANGED`，要求重新截图；只移动不改变尺寸时自动平移。

## 9. 已知限制

- 后台点击依赖应用对 `postToPid` 事件的处理。少数应用（部分游戏、Electron 的某些控件）只接受前台事件：此时使用 `element` 点击，或 `app_focus` 后重试，或申请全屏控制。
- macOS only。其他平台加载时不注册工具并记录原因。
- 多会话同时操作同一桌面不做协调（与 DSH 内置 CUA 相同）。
