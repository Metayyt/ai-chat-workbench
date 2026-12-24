# AI Chat Workbench · v0.5.0

在 Gemini 或 **Gemini Notebook** 回复中选中一句话，直接在**右侧极简边栏页面内（无需新开标签页）**自动创建原生分支或 **Notebook 侧边对话**；同时支持 **Gemini Agent 自设定时任务（或手动绑定对话定时）**——到点自动定位回原对话、向输入框注入任务指令并自动发送唤起，配合工具权限自动放行，让 Gemini 在原对话上下文中真正实现无人值守的定时跟进与闭环执行。

**使用受限** · 安装、使用和贡献前请阅读 [许可原文](LICENSE) 与 [中文说明](docs/LICENSE.zh-CN.md)。任何使用 Anthropic 产品的个人和组织均不获授权，即使有关使用与本项目完全无关。此版本采用定制许可 `LicenseRef-ACW-MITNC-Strict-1.0`。

<img src="store/screenshot-1-branch-workflow-1280x800.png" alt="侧边栏分支追问与自动回收结论示意" width="100%">

## 在 Google Chrome 中安装（两种方式任选其一）

### 方式一：下载 Release 发布包
1. 前往本仓库 [Releases](https://github.com/Metayyt/ai-chat-workbench/releases) 页面，下载最新附件 `ai-chat-workbench-0.5.0.zip`，解压到电脑上一个固定不删的文件夹。
2. 在桌面版 Google Chrome（116+）地址栏输入 `chrome://extensions` 并回车，打开右上角的 **「开发者模式」** 开关。
3. 点击左上角 **「加载已解压的扩展程序」**，选中刚刚解压出来的文件夹（里面直接包含 `manifest.json`）。
4. 点击浏览器右上角拼图图标把 **AI Chat Workbench** 固定到工具栏即可使用（插件会自动热接管已打开的 [Gemini](https://gemini.google.com/app) 与 [Gemini Notebook](https://notebook.google.com) 标签页）。

### 方式二：克隆或下载源码直接加载（零编译依赖）
1. 克隆仓库 `git clone https://github.com/Metayyt/ai-chat-workbench.git`（或点击页面右上角 `Code → Download ZIP` 解压）。
2. 打开 Chrome 的 `chrome://extensions` 并开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，直接选中仓库目录下的 **`extension` 文件夹**即可（`extension/` 内含完整可直接运行的源码与图标，无需构建）。
4. 后续更新代码后，在 `git pull` 后回到 `chrome://extensions` 点击该插件卡片上的 **刷新（⟳）** 按钮即可立即热生效。

## 日常怎么使用

1. **绑定原对话的 Gemini 定时任务与自动唤起（v0.5.0 新增）**：
   - **让 Gemini 自己设定闹钟**：打开右侧栏 **「定时」** 页，点击 **「注入自设闹钟协议到输入框」**，然后直接用自然语言吩咐 Gemini（例如：*“3 分钟后回来检查 @qrt-c 是否合并完成，没好就再等 3 分钟”*）。Gemini 在回复末尾输出 `acw-schedule` 代码块后，插件会自动捕获并绑定当前对话。
   - **到点自动定位原对话并输入唤起**：哪怕你已经切去逛 GitHub 或别的对话，到点时插件也会自动定位（或重新打开）当时绑定的那条对话，把定时任务内容自动填入输入框并发送唤起 Gemini，不会串台或覆盖其他对话草稿。
   - **手动定时与一键测试**：也可在 **「定时」** 页直接选 `10秒测试 / 1分钟 / 3分钟 / 循环 N 次` 绑定当前对话，或点击任务卡片上的 **`⚡ 立即唤起`** 随时实测注入唤起效果。
2. **右侧极简边栏内直接分支回答（零新开标签页、零弹窗）**：
   - 在任意 Gemini 对话（中/英文界面、普通对话或归属于 Notebook 的对话）或 **Gemini Notebook** 页面中选中一段话，输入问题按 **`Enter` 回车**，右侧栏直接走 `⋯ (More actions / 更多选项) → Branch in new chat` 创建原生分支并自动同步结论回 **「分支树」**。
3. **自动添加 `[分支·原对话]` 前缀 + 左侧历史栏自动折叠收纳**：
   - 新开的侧边分支会自动重命名为 **`[分支·<原对话名>] <你的侧边问题>`**，并在左侧历史列表顶部自动折叠收进 **`⑂ 已折叠收纳 N 条侧边分支 · 点击展开`** 胶囊里。
4. **Gemini / Taonex 工具权限自动放行 + 本机零弹窗守护桥**：
   - 默认开启「全权限自动放行」，自动点击 MCP 三按钮授权卡的「始终允许 / Always allow」及终端/目录/继续确认卡的「允许 / 继续」，严格拦截删除、清空与登出操作。

## 开发与测试

需 Node.js 22+、Python 3.10+。单元、Worker 生命周期、DOM 回归与真实 Chromium MV3 浏览器测试：

```sh
npm test
npm run build
npm run test:browser
```

构建产物输出在 `dist/ai-chat-workbench/` 与 `dist/ai-chat-workbench-0.5.0.zip`。

[隐私政策](PRIVACY.md) · [商店上架材料](store/STORE_LISTING.md) · [架构与研究](docs/RESEARCH.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)
