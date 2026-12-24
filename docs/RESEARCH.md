# 原生分支实验与架构决策

## 2026-12-24 · 已登录的桌面 Chrome

以 [Google 的原生分支说明](https://support.google.com/gemini/answer/13666746?hl=en) 为基线，在全新测试对话使用合成短语。下面是页面本身的交互实验，未加载本项目扩展。未记录账号、真实会话 ID、登录信息或用户聊天内容。

| 操作 | 观察 | 设计影响 |
| --- | --- | --- |
| 让 Gemini 只回答一个合成标记 | 得到 ORCHID 27，地址为 /app/独立标识 | 只接受可恢复的会话地址 |
| 在回答下选择 Branch in new chat | 同一标签地址变化，新会话显示来源标记和历史回答 | 在独立窗口加载原链接副本，再在副本内触发原生功能 |
| 追问尚未生成完就离开，再次打开 | 本次未看到未完成追问，原因未确证 | 提示等生成完成再关闭 |
| 在分支要求复述上条答案并加一片叶子 | 追问中没有原标记，得到 ORCHID 27 🍃 | 原生分支能继承该测试上下文 |
| 分别重开两个地址 | 父会话一条回答，分支两条，地址各自稳定 | 保存父子边和官网链接，不复制整段历史 |

真实页面上观察到 `message-content`、`response-container`、`[data-test-id="more-menu-button"]`、`[data-test-id="branch-button"]`、`branch-info` 和 `rich-textarea .ql-editor`。这些是易变化的界面细节。一次实验不能证明所有地区、账号、订阅及页面版本都具备此能力。没有验证计费或具体会员档位。

## 参考项目源码核查

以下为浅克隆时核查的固定版本。由各项目根 LICENSE 判断主项目条款。没有将任何参考仓库的代码、素材或依赖打包到本项目，也未假设其所有第三方组件均为相同许可。

| 项目与快照 | 核查入口 | 采用的设计与限制 |
| --- | --- | --- |
| [Voyager](https://github.com/voyager-crew/voyager/tree/a45bcfc4649f48c30b61f7834f55fd12a6735f28) · GPL v3 | src/pages/content/fork 下的 forkLaunch.ts、forkControls.ts、linkFinisher.ts | 把启动与链接确认分开。这里用短期窗口任务及原生分支，避免移植 GPL 源码和整段历史重放。 |
| [Panelize](https://github.com/Manho/Panelize/tree/d2a3b5f4347c48d09c0fdc97ab1cf3edf9ff5f25) · MIT | modules/gemini-account.js、provider-open-url.js、frame-header-rules.js | 保留账号路径，按站点限制 URL。放弃移除框架安全头的方案，官网只在顶层打开。 |
| [AskAside](https://github.com/neoludolph/ask-aside/tree/19c0cde90b530a152a94c3dc07f45d019173fecf) · MIT | ask-aside-chrome/adapters.js、background.js | 将回答正文和引用选段分开定位。没有采用其密钥及推理请求流程。 |
| [AI Thread System](https://github.com/tayyab-ai/Ai-Thread-System/tree/56e626bd093b266d6192ce70f795b1b364fd844e) · MIT | source/src/adapters/gemini.ts、lib/types.ts | 先记录来源和锚点，确认新地址后再关联。不操作官方删除菜单。 |
| [ConvoPort](https://github.com/Governs-AI/ConvoPort/tree/1740ced377db7e375415ed9dec6ab67a769143d2) · MIT | shared/contracts.js、content/gemini.js | 独立定义交接字段和角色。只迁移明确选择的内容，移除自动提交路径。 |

## MV3 执行边界

1. `gemini.js` 是唯一的[站点内容脚本](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)。在隔离环境中读取一次用户选段及该条正文的本地指纹。点击操作后发消息，不监听网络或读取网站存储。
2. `worker.js` 在手势事件中调用 [Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)，区分扩展页面与站点消息。以串行队列写入 [chrome.storage.local](https://developer.chrome.com/docs/extensions/reference/api/storage)，限制到可信扩展上下文。
3. `panel.js` 管理编辑和预览，选择原生、空白或手动交接。原生分支在新的 [popup 窗口](https://developer.chrome.com/docs/extensions/reference/api/windows) 运行，窗口可能覆盖主窗口右侧。未调整主窗口尺寸。侧栏本身没有内嵌第三方网页。
4. 建立空窗口，先按 tabId 登记十分钟任务再导航。副本内同时匹配选段和归一化正文指纹，仅匹配一条时才允许走原生菜单。新地址、来源标记、当前标签 URL、账号路径与树内唯一性均通过检查后绑定。重复、超时或菜单不可用可改用新会话。手动粘贴链接时用户自行确认语义上的父子关系。
5. 用户点击「填入草稿」才尝试写入已关联分支或空白新会话的空编辑器。网站可能拒绝填入，保留剪贴板回退。扩展没有发送按钮操作。原始会话只显示选段操作浮层。
6. `core.js` 只处理数据。节点含 id、parent、source、url、role、anchor、quote、project、title、question、context、note、created。source 匹配已绑定 url 时自动接到该节点下。来自同一外部会话的一级分支共享来源链接，按森林显示。手动补绑不会追溯重排已存在的孤立节点。
7. 节点与资料库留在 local，待处理任务与当前窗口选择放在 session。浏览器重启后未完成任务需重新打开。存储使用数组整批更新，适合小型本地资料库。多窗口同时编辑同一字段最后一次保存生效，暂无合并冲突检测或加密。
8. 离线接口 `workbench.context.v1` 只包含 schema、quote、context、question、conclusion。未提供远端工具注册、推理请求、令牌或自动调用。

## 测试与待验证项

`tests/browser.py` 把打包目录加载进全新 Chromium，拦截测试站点请求，用模拟 HTML 验证选段按钮、真正的 worker、面板页面、弹窗、草稿、父窗口隔离、恢复与嵌套、搜索导出、删除、重复答案回退、空白会话关联及浏览器重启。面板 HTML 在扩展标签中断言，未验证操作系统原生侧栏的视觉呈现。早期测试发现显示器边界拒绝自定义坐标，现由浏览器在此情况下重选位置。

真实网站实验和离线扩展测试互为补充。仍需在已登录 Chrome 中完成整个打包版本的联调，尤其是网站是否接受扩展触发的菜单点击和富文本填入。若异常，请立即停止在副本输入，改用空白会话并手动关联。

遵循 [Google 条款](https://policies.google.com/terms) 和 [OpenAI 使用条款](https://openai.com/policies/terms-of-use/) 所设限制。ChatGPT 由用户手动摘录和粘贴，不注入脚本或自动提取输出。发布新适配器或变更自动化范围前需重新核查当时条款。
