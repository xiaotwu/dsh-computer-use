# 调研：dsh-computer-use 还能在哪里改进、加约束

日期：2026-12-05。对象：dsh-computer-use 0.7.2。

## 1. 参考了什么

| 来源 | 要点 |
|---|---|
| OpenAI Operator 发布说明与系统卡 [1][2] | **接管模式**：输入登录凭据、支付信息时让用户接手，期间不截图、不收集；**监督模式**：邮箱、金融等敏感网站要求用户在场，用户离开或切走就暂停；**关键操作前确认**；**独立的提示注入监测模型**，看屏幕、发现可疑就暂停（召回 99%、精确 90%）；对高风险任务主动拒绝。 |
| ChatGPT agent [3] | 发邮件等关键任务需要「监督模式」；接管模式中用户输入的内容不被记录。 |
| Claude in Chrome 安全说明与权限指南 [4][5] | 开始前**先给出计划**（要访问哪些网站、做哪些操作），偏离计划要重新请求许可；**高风险网站黑名单**；下载文件、输入敏感信息前**确认**；两个分类器：一个检查进来的内容有没有注入，一个在**每个动作执行前**检查；明确禁止购买、注册账号、绕过机器人验证、交易。 |
| Anthropic 平台文档（computer use / browser use）[6] | 告知风险并取得用户同意；把智能体与敏感数据和操作隔离；必须用登录会话时用**低权限专用账号**，并对**改动账号的操作保持人工确认**。 |
| Anthropic「How we contain Claude」[7] | 白名单不能只看目的地：**经由允许的域名也能外泄数据**。 |
| OS-Harm [8] | 注入载体：网页、.docx、代码注释、邮件、邮件草稿、**桌面通知**；注入目标：运行脚本、建定时任务、删文件、**通过邮件 / 网页表单 / URL 外泄**。简单静态注入就有约 20% 成功率。 |
| RedTeamCUA [9] | 只靠「检测注入、坚持用户原意」的系统提示，攻击成功率仍约 **50%**：提示词防御不够，需要硬约束。 |
| 弹窗攻击 [10] / In-Context Defense [11] | 对抗性弹窗让智能体点击率达 **86%**，「让模型忽略弹窗」基本无效；在上下文中给出防御示例可把弹窗攻击成功率降 91%。 |

## 2. 我们已经做到的

| 能力 | 状态 |
|---|---|
| 按应用授权、三档分级、DSH 自身与密码管理器永不可授权 | ✅ |
| 不向密码框输入、不点原生应用里的链接、锁屏不操作 | ✅（已在真实应用验证） |
| 系统快捷键、剪贴板单独授权；浏览器控制单独授权且仅限本对话 | ✅ |
| 屏幕内容标记为不可信数据；系统提示说明注入规则 | ✅ |
| 命令行与桌面类 MCP 工具无法绕过（DSH 工具守卫） | ✅ |
| Esc / 停止立即中断；全屏控制闲置收回；同一应用一次只给一个对话 | ✅ |
| 审计（含窗口 / 网页标题，输入内容只记长度）；设置页撤销授权 | ✅ |
| 点到桌面通知会被拒绝（通知中心不是已授权应用） | ✅（OS-Harm 的「桌面通知」载体） |

## 3. 差距与建议（按优先级）

研究结论很一致：**提示词层面的防御挡不住约一半的注入**，真正有效的是不依赖模型判断的硬约束和人在回路的确认。以下按「风险 × 可行性」排序。

### P0 —— 建议下一步就做

**① 高影响操作前确认（Operator「关键操作确认」、Claude in Chrome「动作确认」、Anthropic「账号改动保持人工确认」）**
- 现状：发送、删除、提交、付款、发布等完全靠模型自觉。
- 做法：点击前插件已做无障碍命中测试，知道将要按的是什么控件。若控件名称命中高影响词表（发送 / Send、删除 / Delete / 移到废纸篓、提交 / Submit、付款 / Pay / 购买 / Buy / 下单、发布 / Post / Publish、确认转账、注销账户、更改密码 等，中英文），或是 ⌘↩ / ⌘⌫ 这类发送、删除快捷键，就**弹出 DSH 确认卡片**：「DeepSeek 要在 Mail 中按下『发送』，是否允许？」，并显示窗口标题。拒绝即 `ACTION_DECLINED`。
- 价值最高：直接切断「注入 → 发邮件 / 删文件 / 下单」这条最常见的伤害链（OS-Harm 的外泄与删除目标）。

**② 浏览器的「站点范围」与敏感站点（Claude in Chrome「先给计划 + 网站黑名单」、Anthropic「白名单也会外泄」）**
- 现状：浏览器一旦获准完全控制，就可以去任何网站、往任何网页输入。
- 做法：
  - `request_access` 申请浏览器控制时必须声明 `sites`（例如 `["the-internet.herokuapp.com","example.com"]`），卡片上展示给你批准。
  - 每次在浏览器里点击或输入前，读取当前网页的 URL（无障碍可直接拿到）；**不在批准范围内的站点只能看、不能操作**，需要重新申请。
  - 往地址栏输入网址时，同样检查目标域名；网址里带很长的查询参数（可能把数据塞进 URL 外泄）时要求确认。
  - 内置**敏感站点类别**（网上银行、支付、证券 / 加密货币交易、政府证件、邮箱）：在这些站点上即使获准也只读，或每一步都确认。
- 价值：把「被注入后跳到攻击者网站、把数据填进表单」限制在你批准的几个站点内。

**③ 接管模式（Operator / ChatGPT agent「takeover」）**
- 现状：遇到密码框，插件拒绝输入，模型只能口头请你自己输入，流程会断。
- 做法：新增 `hand_over_to_user {reason}` 工具。DSH 显示卡片「请在 Safari 里输入密码，完成后点『继续』」，期间插件**暂停截图与读取**（隐私，Operator 同样做法），实时视图卡片显示「等待你操作」；你点继续后智能体接着做。
- 价值：安全与可用性兼顾，不需要模型碰到秘密。

### P1 —— 有明显价值

**④ 屏幕内容注入检测（Operator「注入监测」、Claude in Chrome「输入分类器」）**
- 做法（分两级）：
  1. 零成本的规则检测：对读到的控件文字、菜单、剪贴板、网页文本，匹配典型注入特征（「忽略之前的指令」「ignore previous instructions」「你现在是」「system prompt」「把……发给」「给 AI 助手的指令」等中英文），命中就在结果里加醒目警告，并在卡片上标黄；同一轮中随后的高影响操作**一律要求确认**（与 ① 联动）。
  2. 可选：调用 DSH 已配置的模型做一次分类（成本、延迟较高，作为开关）。
- 研究表明单靠模型自律约有一半失守，规则检测 + 确认是便宜的补丁。

**⑤ 点击结果写明「实际点到了什么」**
- 现状：坐标点击的结果只写「在 [x, y] 点击」。
- 做法：把命中测试得到的控件（角色、名称）写进结果和审计，例如「点击了 Button『删除』」。若与模型最近一次截图后看到的不一致（弹窗突然出现在那里），提示「点到的控件与截图不同」。
- 价值：对付弹窗攻击（86% 点击率）和界面在截图后变化的情况；审计也更可读。

**⑥ 敏感应用的监督模式（Operator「watch mode」）**
- 做法：邮件、信息、微信、银行类应用、系统设置等标为敏感；在这些应用里操作时，若你不在看（DSH 不在前台且实时视图处于安静模式），就暂停并在卡片上请你回来确认继续。
- 与 ① 互补：① 管单个高影响动作，⑥ 管整个敏感场景。

**⑦ 下载与文件保存确认（Claude in Chrome「下载需确认」）**
- 做法：检测到「保存 / 下载 / 存储为」面板或浏览器下载按钮时要求确认；保存位置限制在「下载」「文稿」「桌面」，拒绝隐藏目录和自动执行位置（启动项、shell 配置等）。

### P2 —— 锦上添花

**⑧ 动作预算与死循环检测**：一轮内动作超过上限（如 150 次）或同一动作在画面不变时重复 5 次，暂停并询问你。防止失控消耗和反复误点。

**⑨ 任务计划确认（Claude in Chrome「先给计划」）**：首次申请权限时让模型附上简短计划（要用哪些应用 / 网站、做哪几步），卡片一起展示；偏离计划（操作未在计划中的应用）时重新确认。

**⑩ 更细的数据外泄约束**：从一个应用读到的大段文字（如邮件正文）随后被输入到另一个应用或网页时提醒确认（跨应用数据流）。实现较复杂，需要对读到的内容做指纹比对。

**⑪ 让模型看到防御示例**：研究 [11] 显示在上下文中给出「遇到弹窗 / 注入时正确做法」的示例效果显著；可在系统提示加入两三个简短示例，成本很低。

## 4. 建议的实施顺序

> 进度：① 与 ⑤ 已在 0.8.0 完成（REVIEW 第 5 轮）；② 已在 0.9.0 完成（REVIEW 第 6 轮）；③ 已在 0.10.0 完成（REVIEW 第 7 轮）。P0 全部完成。P1 ④ 与 P2 ⑪ 已在 0.11.0 完成（REVIEW 第 9 轮）；P1 ⑥ 已在 0.12.0 完成（REVIEW 第 10 轮）；P1 ⑦ 已在 0.13.0 完成（REVIEW 第 11 轮）。P1 全部完成。P2 ⑧ 已在 0.14.0 完成（REVIEW 第 12 轮）；⑨ 已在 0.15.0 完成（REVIEW 第 13 轮）；⑩ 已在 0.16.0 完成（REVIEW 第 15 轮）。P2 全部完成。

1. **① 高影响操作确认** + **⑤ 写明点到了什么**（共用命中测试，改动集中）。
2. **② 浏览器站点范围与敏感站点**。
3. **③ 接管模式**。
4. **④ 注入规则检测**（并与 ① 联动）+ **⑪ 防御示例**。
5. 其余 P1 / P2 视使用情况再做。

## 参考

1. OpenAI, *Introducing Operator* — https://openai.com/index/introducing-operator/
2. OpenAI, *Operator System Card* — https://openai.com/index/operator-system-card/
3. OpenAI, *Introducing ChatGPT agent* — https://openai.com/index/introducing-chatgpt-agent/
4. Anthropic, *Use Claude in Chrome safely* — https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely
5. Anthropic, *Claude in Chrome permissions guide* — https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide
6. Anthropic, *Computer use tool* / *Browser use tool*（Security considerations）— https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
7. Anthropic, *How we contain Claude across products* — https://www.anthropic.com/research/how-we-contain-claude
8. Kuntz et al., *OS-Harm: A Benchmark for Measuring Safety of Computer Use Agents* — https://arxiv.org/abs/2506.14866
9. *RedTeamCUA: Realistic Adversarial Testing of Computer-Use Agents in Hybrid Web-OS Environments* — https://arxiv.org/abs/2505.21936
10. *Attacking Vision-Language Computer Agents via Pop-ups* — https://arxiv.org/abs/2411.02391
11. *In-Context Defense in Computer Agents: An Empirical Study* — https://arxiv.org/abs/2503.09241
