# AI Chat Workbench · v0.3.0

在 Gemini 回复中选中一句话，直接在**当前 Chrome 窗口分页**（或**右侧栏内嵌分屏**）自动创建原生分支、自动填入发送追问、自动放行 Gemini / Taonex 工具权限弹窗，并在回答完成后自动提取结论回工作台并关闭临时分支分页。沿用浏览器内的登录和模型选择，额度、历史和订阅仍由平台管理。

**使用受限** · 安装、使用和贡献前请阅读 [许可原文](LICENSE) 与 [中文说明](docs/LICENSE.zh-CN.md)。任何使用 Anthropic 产品的个人和组织均不获授权，即使有关使用与本项目完全无关。此版本采用定制许可 `LicenseRef-ACW-MITNC-Strict-1.0`。

<img src="store/screenshot-1-branch-workflow-1280x800.png" alt="同窗口分页分支追问与自动回收结论示意" width="100%">

## 在 Google Chrome 中安装（两种方式任选其一）

### 方式一：下载 Release 发布包
1. 前往本仓库 [Releases](https://github.com/Metayyt/ai-chat-workbench/releases) 页面，下载最新附件 `ai-chat-workbench-0.3.0.zip`，解压到电脑上一个固定不删的文件夹。
2. 在桌面版 Google Chrome（116+）地址栏输入 `chrome://extensions` 并回车，打开右上角的 **「开发者模式」** 开关。
3. 点击左上角 **「加载已解压的扩展程序」**，选中刚刚解压出来的文件夹（里面直接包含 `manifest.json`）。
4. 点击浏览器右上角拼图图标把 **AI Chat Workbench** 固定到工具栏，刷新已打开的 [Gemini](https://gemini.google.com/app) 网页即可使用。

### 方式二：克隆或下载源码直接加载（零编译依赖）
1. 克隆仓库 `git clone https://github.com/Metayyt/ai-chat-workbench.git`（或点击页面右上角 `Code → Download ZIP` 解压）。
2. 打开 Chrome 的 `chrome://extensions` 并开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，直接选中仓库目录下的 **`extension` 文件夹**即可（`extension/` 内含完整可直接运行的源码与图标，无需构建）。
4. 后续更新代码后，在 `git pull` 后回到 `chrome://extensions` 点击该插件卡片上的 **刷新（⟳）** 按钮，再刷新 Gemini 标签页即可。

## 日常怎么使用

1. **选段一步分支回答（免弹窗、免手动关窗）**：
   - 在任意已保存的 Gemini 对话回答中用鼠标选中一段话，旁边会自动弹出深绿色追问条。
   - 直接在追问条输入框里输入你的问题并按 **`Enter` 回车**（或点击 **「⑂ 分支回答」**；若只想先摘录不立即提问，点「仅存侧栏」）。
   - 插件会在**当前同一个 Chrome 窗口**紧挨原标签页右侧新建普通分页，自动触发 Gemini 原生「在新对话中创建分支」、自动填入追问并点击发送；等 Gemini 生成完回答后，**自动把完整回答抓回右侧工作台的「分支结论」，并自动关掉这个临时分支标签页、切回原对话**。
2. **在右侧工作台查看、切换模式与多级追问**：
   - 点击浏览器右上角扩展图标展开 **AI Chat Workbench** 右侧边栏。
   - 在 **「对话树」** 中可查看所有分支和自动同步回来的结论；点击 **「恢复 Gemini 分支」** 可随时重开该分支继续深聊（在分支里再次选段可创建二级、三级嵌套分支）；点击 **「复制结论并切回原会话」** 可一键把结论带回主线对话。
   - 在 **「自动化与权限」** 标签页可自由调整：
     - **分支打开位置**：`当前 Chrome 窗口新建分页（推荐）` / `当前右侧栏内嵌分屏（左右同屏对照）` / `独立浮动侧窗`。
     - **后台静默运行新分页**：勾选后，新建分支分页在后台静默提问并回收结论，不打断你正在阅读的主对话视线。
     - **Gemini / Taonex 工具权限弹窗自动放行**：默认开启「默认允许全部权限」，遇到三按钮 MCP/连接器授权卡自动点击「始终允许」，遇到终端联网、目录访问或长任务继续确认卡自动在 1 秒内点击「允许 / 继续」，并严格拦截删除对话、清空数据与退出账号等危险操作。
3. **可选：Taonex 本机零弹窗守护桥（彻底免除 Mac 联网终端审批卡）**：
   - 若配合 Gemini Mac 本地任务与 Taonex 使用，可在终端运行一次 `python3 scripts/taonex_local_bridge.py --install-launchd`。它会在本机常驻 `0700` 权限的 `/tmp` 队列桥，让 Gemini 通过免审批的 `RequiresNetworkAccess: false` 执行 `python3 /tmp/taonex_local_bridge.py --exec "ssh taonex ..."`，从根源上不再触发联网权限弹窗。

## 开发与测试

需 Node.js 22+、Python 3.10+。构建和单元/DOM 回归测试零 npm 依赖：

```sh
npm test
npm run build
npm run e2e
```

构建产物输出在 `dist/ai-chat-workbench/` 与 `dist/ai-chat-workbench-0.3.0.zip`。

[隐私政策](PRIVACY.md) · [商店上架材料](store/STORE_LISTING.md) · [架构与研究](docs/RESEARCH.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)
