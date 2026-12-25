# AI Chat Workbench · v0.6.0

在 Gemini 或 **Gemini Notebook** 回复中选中一句话，直接在**右侧极简边栏页面内（无需新开标签页）**极速创建原生分支或**多级子分支**，精准带入选段与追问并自动回收结论；同时支持 **Gemini Agent 自设定时任务（或手动绑定对话定时）** 以及**一键送到道生（Taonex）Swarm 并行执行**。

**使用受限** · 安装、使用和贡献前请阅读 [许可原文](LICENSE) 与 [中文说明](docs/LICENSE.zh-CN.md)。任何使用 Anthropic 产品的个人和组织均不获授权，即使有关使用与本项目完全无关。此版本采用定制许可 `LicenseRef-ACW-MITNC-Strict-1.0`。

<img src="store/screenshot-1-branch-workflow-1280x800.png" alt="侧边栏分支追问与自动回收结论示意" width="100%">

## 在 Google Chrome 中安装（两种方式任选其一）

### 方式一：下载 Release 发布包
1. 前往本仓库 [Releases](https://github.com/Metayyt/ai-chat-workbench/releases) 页面，下载最新附件 `ai-chat-workbench-0.6.0.zip`，解压到电脑上一个固定不删的文件夹。
2. 在桌面版 Google Chrome（116+）地址栏输入 `chrome://extensions` 并回车，打开右上角的 **「开发者模式」** 开关。
3. 点击左上角 **「加载已解压的扩展程序」**，选中刚刚解压出来的文件夹（里面直接包含 `manifest.json`）。
4. 点击浏览器右上角拼图图标把 **AI Chat Workbench** 固定到工具栏即可使用（插件会自动热接管已打开的 [Gemini](https://gemini.google.com/app) 与 [Gemini Notebook](https://notebook.google.com) 标签页）。

### 方式二：克隆或下载源码直接加载（零编译依赖）
1. 克隆仓库 `git clone https://github.com/Metayyt/ai-chat-workbench.git`（或点击页面右上角 `Code → Download ZIP` 解压）。
2. 打开 Chrome 的 `chrome://extensions` 并开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，直接选中仓库目录下的 **`extension` 文件夹**即可（`extension/` 内含完整可直接运行的源码与图标，无需构建）。
4. 后续更新代码后，在 `git pull` 后回到 `chrome://extensions` 点击该插件卡片上的 **刷新（⟳）** 按钮即可立即热生效。

## 日常怎么使用

1. **右侧极简边栏内极速分支与多级子分支（v0.6.0 深度加固）**：
   - 在任意 Gemini 对话（中/英文界面、普通对话或归属于 Notebook 的对话）或侧边栏已有分支对话中选中一段话，输入追问按 **`Enter` 回车**，右侧栏零整页重载直接走 `⋯ (More actions / 更多选项) → Branch in new chat` 创建原生分支或子分支，经闭环校验把**选段引用与追问内容**可靠送入新分支输入框并自动同步结论回 **「分支树」**。
2. **绑定原对话的 Gemini 定时任务与自动唤起**：
   - **让 Gemini 自己设定闹钟**：打开右侧栏 **「定时」** 页，点击 **「注入自设闹钟协议到输入框」**，然后直接用自然语言吩咐 Gemini（例如：*“3 分钟后回来检查 @qrt-c 是否合并完成，没好就再等 3 分钟”*）。Gemini 在回复末尾输出 `acw-schedule` 代码块后，插件会自动捕获并绑定当前对话。
   - **到点自动定位原对话并输入唤起**：哪怕你已经切去逛 GitHub 或别的对话，到点时插件也会自动定位（或重新打开）当时绑定的那条对话，把定时任务内容自动填入输入框并发送唤起 Gemini，不会串台或覆盖其他对话草稿。
3. **一键送到道生（Taonex）Swarm 落地执行**：
   - 讨论敲定方案后，点击划词气泡上的 **`🚀 送到道生`** 或侧边栏分支详情里的 **`🚀 送到道生 Swarm`**，即可免复制直通 Taonex Companion 侧边栏或自动打开道生 Swarm 工作台预填完整方案。
4. **自动添加 `[分支·原对话]` 前缀 + 左侧历史栏自动折叠收纳 + 工具权限自动放行**：
   - 新开的侧边分支自动重命名为 **`[分支·<原对话名>] <你的侧边问题>`** 并折叠收进左侧历史栏顶部胶囊；默认自动放行 MCP「始终允许 / Always allow」及安全继续卡片，严格拦截删除、清空与登出操作。

## 开发与测试

需 Node.js 22+、Python 3.10+。单元、Worker 生命周期、DOM 回归与真实 Chromium MV3 浏览器测试：

```sh
npm test
npm run build
npm run test:browser
```

构建产物输出在 `dist/ai-chat-workbench/` 与 `dist/ai-chat-workbench-0.6.0.zip`。

[隐私政策](PRIVACY.md) · [商店上架材料](store/STORE_LISTING.md) · [架构与研究](docs/RESEARCH.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)
