# Chrome Web Store 上架填表与发布清单（v0.2.1）

> **重要平台规则说明（Google Chrome Web Store API v2，2026-12 最新规定）**：
> Google 已于 2026 年 12 月关闭旧版 v1 新建接口，**API v2 不支持通过命令行凭空创建首个扩展词条（First-time Create Item）**——首次上架必须在网页后台手工点一次「新增项」上传 ZIP，拿到 Google 分配的 `Extension ID` 后，后续所有版本升级即可用仓库内置的 `scripts/publish_cws.py` 一行命令自动上传发布。

## 一、上传文件与素材（已全部就绪，位于同目录）

1. **扩展安装包（ZIP 根目录直接含 `manifest.json`）**：`ai-chat-workbench-0.2.1.zip`
2. **商店截图（1280×800，24 位无透明通道 RGB PNG，符合商店强制像素与色彩格式要求）**：
   - `screenshot-1-branch-workflow-1280x800.png`
   - `screenshot-2-automation-permissions-1280x800.png`
3. **小型宣传图（440×280，24 位无透明通道 RGB PNG）**：
   - `small-promo-tile-440x280.png`

## 二、「商品详情 (Store Listing)」可直接复制粘贴的文案

- **类别 (Category)**：`Productivity`（生产力工具 / `Workflow & Planning`）
- **主要语言 (Language)**：`中文 (简体)`
- **简短描述 / Summary（上限 132 字符，已由 `manifest.json` 自动带入）**：
  ```text
  选中 Gemini 回答，在 Chrome 分页或侧栏分屏自动分支追问、自动放行工具权限并回收结论。
  ```
- **详细说明 / Detailed Description**：
  ```text
  AI Chat Workbench 让你在阅读 Gemini 长回答时，随时选中任意一句话深入追问，而不打断或污染当前主线对话。

  核心功能：
  1. 同窗口分页与侧栏内嵌分屏：默认在当前 Chrome 窗口紧邻原标签页新建分支分页（可选后台静默运行，也可切换为右侧栏内嵌分屏左右对照），告别杂乱的独立弹出小窗。
  2. 一步分支回答与自动回收关停：在选中文字浮层直接输入问题按回车，即可自动调用 Gemini 原生分支、填入并发送追问；待流式回答稳定完成后，自动将完整回答保存至工作台「分支结论」，并自动关闭临时分支分页、切回原对话。
  3. 多级分支树与资料库：支持多级嵌套子分支、按项目与关键词全文检索、提示词与参考文献片段复用、结论一键复制回填主对话，以及整棵研究树导出为 Markdown 或单节点 JSON。
  4. 可选工具权限弹窗自动确认：针对多步工具调用与连接器任务，提供可选的配对确认卡自动放行策略（支持「始终允许」「单次允许」或「手动确认」），并内置危险词黑名单与侧栏隔离保护，严格排除删除对话、清空数据与退出账号等操作。
  5. 纯本地隐私保护：所有选段、链接与研究笔记 100% 存储在本地浏览器（chrome.storage），扩展页面强制 connect-src 'none'，零外部服务器、零第三方统计、无需配置 API Key。
  ```

## 三、「隐私权规范 (Privacy Practices)」审核必填理由（直接复制粘贴）

- **单一用途说明 (Single Purpose Description)**：
  ```text
  Manage branched follow-up conversations and local research notes alongside Gemini web chats using Chrome's Side Panel and same-window tabs.
  ```
- **`sidePanel` 权限理由**：
  ```text
  Required to display the user's local conversation branch tree, reference snippet library, and workflow settings inside Chrome's native Side Panel alongside active Gemini chats.
  ```
- **`storage` 权限理由**：
  ```text
  Required to store user-captured text quotes, canonical conversation links, research notes, prompt snippets, and user preferences locally on the user's device via chrome.storage.local and chrome.storage.session. No data is transmitted externally.
  ```
- **`scripting` 权限理由**：
  ```text
  Used solely on extension install or update to re-inject the bundled gemini.js content script into already-open https://gemini.google.com/* tabs so users do not encounter 'Extension context invalidated' errors during active chats.
  ```
- **`declarativeNetRequest` 权限理由**：
  ```text
  Used solely for a session-scoped modifyHeaders rule restricted to initiatorDomains: [chrome.runtime.id] on https://gemini.google.com/* sub_frame responses, allowing users who opt into the Side Panel split-view mode to view their branched Gemini chat inside the extension's own Side Panel without affecting any third-party websites.
  ```
- **主机权限 (`https://gemini.google.com/*`) 理由**：
  ```text
  Required to run the content script on Gemini web chat pages so users can select passages to branch from, trigger Gemini's native "Branch in new chat" menu, optionally auto-fill/submit their follow-up draft and confirm paired inline tool prompts per user settings, and sync completed branch answers back to the local workbench.
  ```
- **是否使用远程代码 (Are you using remote code?)**：选择 **`否，我未使用远程代码 (No, I am not using Remote code)`**
- **数据使用披露 (Data usage)**：勾选 **`我不收集或传输任何用户数据`（所有数据仅保留在用户本地设备）**
- **隐私权政策网址 (Privacy Policy URL，2026-12 起所有扩展必填)**：
  （将本地提交 `git push` 到 GitHub 后直接填此公开链接）
  ```text
  https://github.com/Metayyt/ai-chat-workbench/blob/main/PRIVACY.md
  ```

## 四、首次在后台提交（约 3 分钟）与后续一行命令自动发版

1. 打开 [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)（若首次注册开发者账号，Google 会收取一次性 \$5 注册费；需开启 Google 账号两步验证）。
2. 点击右上角 **「新增项 (Add new item)」**，拖入 `ai-chat-workbench-0.2.1.zip`。
3. 按上面第二节、第三节粘贴文案、上传 2 张 `1280×800` 截图与 1 张 `440×280` 宣传图，点击 **「提交审核 (Submit for review)」**。
4. 记下后台生成的 **Publisher ID**（Account Settings → Publisher ID）与 **Extension ID**（32 位小写字母），后续版本升级直接运行：
   ```sh
   CWS_PUBLISHER_ID="..." CWS_EXTENSION_ID="..." \
   CWS_CLIENT_ID="..." CWS_CLIENT_SECRET="..." CWS_REFRESH_TOKEN="..." \
   python3 scripts/publish_cws.py --zip dist/ai-chat-workbench-0.2.1.zip --publish
   ```
