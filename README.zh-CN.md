# dsh-cua-look

[English](README.md) | **简体中文**

DeepSeek Harness 官方 **电脑操作（Computer Use，实验性）** 的外观增强插件。它只改变电脑操作的样子和你回答它的方式，不改变电脑操作能做的任何事。

## 新增内容

| | |
|---|---|
| 授权卡片 | 电脑操作请求使用某个应用时，一张浮动卡片会出现在**对话中**、紧跟在发起请求的步骤之后（在可折叠的步骤组之外），取代官方卡片；输入区保留一行指向它的提示。如果页面结构与插件预期不符，卡片会改为显示在输入区。卡片上有应用的图标和名称、官方的问题、根据你亲口提出的要求给出的**推荐答案**（从不推荐「始终允许」），以及允许后会怎样的简短说明。点一下或用键盘即可回答：**⇧⌘↩** 选推荐答案，**⌘1–⌘3** 选对应答案，**⌘.** 或 **×** 拒绝。可以在 DSH 的键盘设置里改键，按钮上的按键提示会随之变化。 |
| 进度小窗 | 电脑操作进行时，它的每一步会显示在屏幕角落的小窗里（如「选中 Chess」「点击“新游戏”」「按 ⌘N」），并附上 DeepSeek 最新的回复、一个用来调整当前任务的输入框，以及**停止**和**展开**按钮。开始时如果你正看着 DeepSeek Harness，窗口会收进小窗，任务结束后再展开；如果你在用别的应用，小窗出现时不会抢走焦点。有授权等待处理时，小窗会显示同样的选项（在这个对话中允许、始终允许、拒绝）和推荐答案，你可以直接在小窗里回答，也可以回到 DeepSeek Harness 回答；回答会提交给官方的问题，效果与点击官方卡片完全相同。 |
| 按键提示 | 按键会以键帽的形式在屏幕底部短暂显示。 |
| 设置 | **设置 → 电脑操作外观**：开关进度小窗、是否把 DeepSeek Harness 收进小窗，以及推荐答案。 |

界面语言跟随 DeepSeek Harness（English 或简体中文）。

## 不会做的事

- 不注册任何工具，也不是电脑操作的提供方。
- 只用官方提供的答案回答授权，经由官方卡片使用的同一个待处理问题提交；授权、应用权限和电脑操作的每一个动作都保持官方插件的设定。
- 原生辅助程序只负责绘制（卡片、光晕、按键提示）：不发送任何输入，不对其他应用截图，也不读取辅助功能树。

## 要求

- 已启用官方电脑操作组件（`@deepseek-ai/dsh-cua-bundle`）的 DeepSeek Harness。
- 进度小窗需要 macOS；授权卡片在任何能运行 DeepSeek Harness 的系统上都可用。

## 安装

在 DeepSeek Harness 中打开 **插件**，从 `github:xiaotwu/dsh-cua-look` 安装，或运行：

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add github:xiaotwu/dsh-cua-look
```

然后重启 DeepSeek Harness：新安装插件的页面部分会在应用启动时加载。仓库自带通用版本的 `bin/look-helper`，无需在本地构建。

## 配置

```yaml
- id: cua-look
  name: dsh-cua-look
  config:
    miniCorner: top-right   # top-right | top-left | bottom-right | bottom-left
    liveIdleMs: 300000      # 无活动超过这个时长（毫秒）后关闭进度小窗
    language: auto          # auto 跟随 DSH；en | zh-CN 固定为某一种
```

在设置页中修改的选项保存在 `~/.dsh/cua-look/settings.json`。

## 开发

```bash
pnpm build   # 构建通用版本的 bin/look-helper（需要 Xcode 命令行工具）
pnpm test
```

## 许可证

MIT
