# AI Chat Workbench

在 Gemini 回复中选一句话，沿着这个问题继续研究。Chrome 侧栏保存引用、问题和分支树，独立侧窗承载官方网页。沿用浏览器内的登录和模型选择，额度、历史和订阅仍由平台管理。

**使用受限** · 安装、使用和贡献前请阅读 [许可原文](LICENSE) 与 [中文说明](docs/LICENSE.zh-CN.md)。任何使用 Anthropic 产品的个人和组织均不获授权，即使有关使用与本项目完全无关。此版本采用定制许可 `LicenseRef-ACW-MITNC-Strict-1.0`。

<img src="docs/panel.png" alt="工作台中的两级光学问题分支和研究结论" width="320" align="right">

## 安装 v0.1.0 预览版

1. 在 [Releases](https://github.com/Metayyt/ai-chat-workbench/releases) 下载 `ai-chat-workbench-0.1.0.zip`，解压到固定目录，保留该目录。选择发布附件，GitHub 自动生成的源码包需要先构建。
2. 在桌面版 Chrome 116+ 打开 `chrome://extensions`，启用「开发者模式」，点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。
3. 固定扩展图标，刷新原先已打开的 [Gemini](https://gemini.google.com/app) 标签页。按平常方式登录。只在自己信任的配置文件中使用。

## 第一次追问

1. 打开有独立地址的已保存会话。等回答生成完毕，在一条回答内选中文字，点击「侧边追问」。未自动展开时点击工具栏图标。
2. 填写问题，选择「创建 Gemini 原生分支」。请等待侧窗显示「已关联原生分支」。若菜单仍打开，可手动点击官方分支项。**副本仍显示原会话地址时，请勿发送消息。**
3. 在侧窗点击「填入草稿」或复制粘贴，自行核对账号、模型和内容后发送。等待回复完成再关闭窗口。切回侧栏，点击「恢复 Gemini 分支」即可重开。
4. 在子会话再次选段可创建下级分支。点击标题直接改名，填写所属项目，或按选段、问题、项目和结论搜索。删除只影响本地叶节点。
5. 没有官方分支功能、回答重复或页面结构变化时，选择「Gemini 新会话」。它只带入选段、手选资料和问题。发送后点击「关联此会话」，也可将新会话地址粘回侧栏。

<br clear="right">

## 工作流与范围

| 功能 | 当前行为 |
| --- | --- |
| 研究与合并 | 手写或粘贴结论，点击「复制结论并打开原会话」，核对并自行粘贴发送。 |
| 资料与提示词 | 收藏选段，粘贴网页或论文摘录，导入 TXT / Markdown，按需组合。资料库在当前 Chrome 配置文件中共享。 |
| 跨模型交接 | 点击「复制到 ChatGPT」后在官网粘贴，发送后手动关联新链接。反向迁移用「新建」粘贴 ChatGPT 会话地址和选段，再开 Gemini 新会话。无 ChatGPT 页面脚本。 |
| 导出与集成 | Markdown 导出全部本地分支。单节点 JSON 仅含引用、手选资料、问题和结论，供离线交接。未接入外部 Agent 或 MCP 网络服务。 |

## 隐私与边界

- 权限只有 `sidePanel`、`storage` 及 Gemini 单一 HTTPS 主机。扩展不读取登录凭据，不调用推理 API，不改写网站安全头，不自动发送，不提供自定义模型入口。
- 选段、回答指纹、会话地址、个人笔记、资料和分支关系保存在本机 Chrome 配置文件，未额外加密。任何能访问该配置文件的人均可能读到这些数据。切换 Google 账号不会隔离资料。删除扩展前请先导出所需内容。
- 扩展不备份完整官方历史。会话过期、平台删除、账号变动或停用历史都可能导致链接失效。地址中的查询参数和片段不会保存。账号路径索引不代表身份验证。
- 复制会覆盖系统剪贴板。填入官网编辑器后网站即可接触草稿。导出文件可能含私人资料，请审阅后再分享。
- 官方网页分支已用合成问题手工验证。打包扩展在隔离 Chromium 和模拟页面中回归测试。尚未完成已登录环境中整套扩展的兼容性验收，见 [实验记录](docs/RESEARCH.md) 和 [#3](https://github.com/Metayyt/ai-chat-workbench/issues/3)。

## 开发

需 Node.js 22+、Python 3.10+。构建和单元测试不需要 npm 依赖。浏览器测试使用隔离环境和模拟站点。

```sh
npm test
npm run build
python3 -m venv .venv
. .venv/bin/activate
python -m pip install playwright==1.56.0
python -m playwright install chromium
npm run e2e
```

构建输出在 `dist/ai-chat-workbench/` 和同级 ZIP。CI 在每次推送及拉取请求时测试并上传构建附件。

[架构与研究](docs/RESEARCH.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [报告安全问题](SECURITY.md)
