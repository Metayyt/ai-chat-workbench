# Privacy Policy / 隐私政策 — AI Chat Workbench

**Last Updated / 最后更新**: 2026-12-24

## 中文说明

**AI Chat Workbench** 是一款纯本地存储的浏览器研究辅助扩展程序。我们不运营任何后端服务器，不收集、不传输、不出售、也不分析任何用户的个人数据或聊天内容。

### 1. 数据收集与存储范围
- **100% 本地存储**：您在网页中主动选中的引用片段、回答内容摘要指纹（本地计算的 SHA-256）、官方会话链接（仅保留规范化路径，自动剥离 URL 查询参数与片段）、追问草稿、补充资料、研究结论以及自动化偏好设置，**仅保存在您本机 Chrome 配置文件的 `chrome.storage.local` 与 `chrome.storage.session` 中**。
- **零外部网络请求**：扩展页面配置了严格的内容安全策略（`connect-src 'none'`），不包含任何 `fetch`、`XMLHttpRequest`、`WebSocket`、`sendBeacon`、第三方统计 SDK、遥测脚本或远程托管代码。
- **不接触账号凭据**：扩展不读取 Cookie、登录令牌、密码或支付信息，所有对话与模型调用均在官方网页（`https://gemini.google.com`）您已登录的浏览器上下文中直接完成。

### 2. 权限用途说明
- `sidePanel`：在 Chrome 右侧边栏展示本地分支树、研究资料库与设置面板。
- `storage`：在本地保存分支节点、提示词资料、临时会话关联状态与自动化偏好设置。
- `scripting`：仅在扩展安装或更新重载时，将新版内容脚本热注入已打开的 `https://gemini.google.com/*` 标签页，免除用户刷新正在运行的长对话页面。
- `declarativeNetRequest`：仅当用户选择「右侧栏内嵌分屏」模式时，仅针对由本扩展自身页面发起的 `https://gemini.google.com/*` 子框架请求移除框架嵌套限制响应头，绝不影响任何第三方网站。
- `https://gemini.google.com/*` 主机权限与内容脚本：用于在用户选中回答片段时提供追问入口、触发原生分支菜单、按用户配置自动填入追问/放行工具确认卡并同步分支回答结论。

### 3. 数据导出与删除
- 您可以随时在扩展侧栏删除任意分支节点或资料条目，也可以导出为本地 Markdown 或 JSON 文件。卸载本扩展程序将由 Chrome 自动清除本扩展在本地存储中的全部数据。

---

## English Version

**AI Chat Workbench** is a strictly local-first browser extension for organizing branched research threads on Gemini web conversations. We operate **zero backend servers** and do **not** collect, transmit, sell, or analyze any personal information or conversation data.

### 1. Data Handling & Local Storage
- **Local-Only Storage**: Selected text passages, locally computed SHA-256 turn anchors, canonical conversation URLs (stripped of query strings and fragments), follow-up drafts, reference snippets, research conclusions, and user preferences are stored **exclusively on your device** inside `chrome.storage.local` and `chrome.storage.session`.
- **Zero External Network Transmission**: Extension pages enforce `connect-src 'none'` in `content_security_policy` and contain no `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, analytics telemetry, or remotely hosted code.
- **No Credential Access**: The extension never reads cookies, authentication tokens, passwords, or billing details. All interactions happen directly within your existing signed-in `https://gemini.google.com` browser session.

### 2. Permission Justifications
- `sidePanel`: Renders the local branch tree, reference snippet library, and workflow preferences in Chrome's native Side Panel.
- `storage`: Persists local branch trees, saved prompts/materials, ephemeral tab-binding state, and user settings locally in Chrome.
- `scripting`: Used solely on extension install/reload to re-inject the content script into already-open `https://gemini.google.com/*` tabs so active conversations keep working without a page reload.
- `declarativeNetRequest`: Uses a session rule strictly scoped to `initiatorDomains: [chrome.runtime.id]` on `https://gemini.google.com/*` `sub_frame` responses so the user can optionally view branched Gemini chats inside the extension's own Side Panel split view without affecting any external websites.
- `https://gemini.google.com/*` Host Permission: Runs the content script on Gemini web pages to capture user-selected passages, invoke Gemini's native branch menu, optionally fill/submit follow-up drafts and confirm paired tool-action prompts per user settings, and sync completed branch conclusions back to the local workbench.

### 3. Data Retention & Deletion
- All stored records remain on your local machine until you delete them in the extension UI or uninstall the extension (which automatically purges Chrome's extension storage).

### Contact
For privacy or security inquiries, please open an issue at `https://github.com/Metayyt/ai-chat-workbench/issues`.
