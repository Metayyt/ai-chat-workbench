# AI Chat Workbench · v0.3.1

在 Gemini 或 **Gemini Notebook** 回复中选中一句话，直接在**右侧边栏页面内（无需新开标签页）**自动发起分支或 **Notebook 侧边对话**、自动填入发送追问、自动放行 Gemini / Taonex 工具权限弹窗，并自动将分支对话重命名为 `[分支·原对话名] 侧边问题`、在左侧历史栏自动折叠收纳分支对话、回答完成后自动提取结论回工作台。

**使用受限** · 安装、使用和贡献前请阅读 [许可原文](LICENSE) 与 [中文说明](docs/LICENSE.zh-CN.md)。任何使用 Anthropic 产品的个人和组织均不获授权，即使有关使用与本项目完全无关。此版本采用定制许可 `LicenseRef-ACW-MITNC-Strict-1.0`。

<img src="store/screenshot-1-branch-workflow-1280x800.png" alt="侧边栏分支追问与自动回收结论示意" width="100%">

## 在 Google Chrome 中安装（两种方式任选其一）

### 方式一：下载 Release 发布包
1. 前往本仓库 [Releases](https://github.com/Metayyt/ai-chat-workbench/releases) 页面，下载最新附件 `ai-chat-workbench-0.3.1.zip`，解压到电脑上一个固定不删的文件夹。
2. 在桌面版 Google Chrome（116+）地址栏输入 `chrome://extensions` 并回车，打开右上角的 **「开发者模式」** 开关。
3. 点击左上角 **「加载已解压的扩展程序」**，选中刚刚解压出来的文件夹（里面直接包含 `manifest.json`）。
4. 点击浏览器右上角拼图图标把 **AI Chat Workbench** 固定到工具栏即可使用（插件会自动热接管已打开的 [Gemini](https://gemini.google.com/app) 与 [Gemini Notebook](https://notebook.google.com) 标签页）。

### 方式二：克隆或下载源码直接加载（零编译依赖）
1. 克隆仓库 `git clone https://github.com/Metayyt/ai-chat-workbench.git`（或点击页面右上角 `Code → Download ZIP` 解压）。
2. 打开 Chrome 的 `chrome://extensions` 并开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，直接选中仓库目录下的 **`extension` 文件夹**即可（`extension/` 内含完整可直接运行的源码与图标，无需构建）。
4. 后续更新代码后，在 `git pull` 后回到 `chrome://extensions` 点击该插件卡片上的 **刷新（⟳）** 按钮即可立即热生效。

## 日常怎么使用

1. **右侧边栏内直接回答（零新开标签页、零弹窗）**：
   - 在任意 Gemini 对话或 **Gemini Notebook** 页面中选中一段话，旁边会自动弹出深绿色追问条。
   - 输入问题按 **`Enter` 回车**（或点击 **「⑂ 侧边回答」 / 「⑂ Notebook 侧边回答」**）。
   - 右侧 Chrome 边栏会自动切到 **「侧边回答」** 视图，直接在侧边页面内完成创建分支、自动发送、自动放行权限，并在回答完成后把完整回答自动同步回 **「对话树 → 分支结论」**。
2. **完整支持 Gemini Notebook 侧边对话**：
   - **选段直接带资料库追问**：无论你在 `gemini.google.com/notebook/...`、归属于某个 Notebook（如 `TaoQuant`、`Taonex`）的对话，还是独立版 `notebook.google.com` 选中文字提问，都会直接在右侧栏打开对应 Notebook 的侧边对话，自动继承该 Notebook 内的全部上传资料、自定义指令与 Notebook 跨对话记忆（遇到不支持原生分叉菜单的 Notebook 会话也会自动无缝切入该 Notebook 新对话，不再卡在报错）。
   - **随时一键开启/切换 Notebook 侧边对话**：在右侧栏 **「侧边回答」** 顶部的 `📓 Notebook 侧边对话` 快捷栏中，会自动同步你左侧 Gemini 的全部 Notebook（如 `📓 TaoQuant`、`📓 Taonex`），不选文字也能随时点一下直接在右侧栏开启 Notebook 侧边对话，还支持一键在 **Gemini 模型对话视图** 与 **NotebookLM 资料引用视图** 之间切换。
3. **自动添加 `[分支·原对话]` 前缀 + 左侧历史栏自动折叠收纳**：
   - 新开的侧边分支会自动重命名为 **`[分支·<原对话或Notebook名>] <你的侧边问题>`**，一眼区分主线对话与侧边追问。
   - 在左侧 Gemini 对话历史列表顶部，所有侧边分支会自动折叠收进 **`⑂ 已折叠收纳 N 条侧边分支 · 点击展开`** 胶囊按钮里，不会弄乱你的主线对话列表（且绝不会折叠或隐藏左侧的 `Notebooks` 列表）。
4. **Gemini / Taonex 工具权限自动放行 + 本机零弹窗守护桥**：
   - 默认开启「全权限自动放行」，自动点击 MCP 三按钮授权卡的「始终允许」及终端/目录/继续确认卡的「允许 / 继续」，严格拦截删除、清空与登出操作。
   - 可选运行 `python3 scripts/taonex_local_bridge.py --install-launchd` 开启本机 `/tmp` 零弹窗队列桥。

## 开发与测试

需 Node.js 22+、Python 3.10+。构建和单元/DOM 回归测试零 npm 依赖：

```sh
npm test
npm run build
```

构建产物输出在 `dist/ai-chat-workbench/` 与 `dist/ai-chat-workbench-0.3.1.zip`。

[隐私政策](PRIVACY.md) · [商店上架材料](store/STORE_LISTING.md) · [架构与研究](docs/RESEARCH.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)
