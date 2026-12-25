import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {
  branch, route, pageUrl, compose, flatten, packet, markdown, validateChild,
  normalizeSettings, DEFAULT_SETTINGS, matchApprovalGroup, cleanApprovalToken,
  cleanParentTitle, formatBranchChatTitle, isSidebarBranchTitle, isGenericPlaceholderTitle,
  sameConversationTarget, parseDurationMs, extractAgentScheduleDirectives,
  createScheduleTask, formatWakePrompt, AGENT_SCHEDULE_PROTOCOL_HINT, taonexBrief,
  stripZeroWidth
} from '../extension/core.js'

const source = 'https://gemini.google.com/u/1/app/root'
const root = branch([], {source, quote: '  开始研究  '}, 'first')
const linked = {...root, url: 'https://gemini.google.com/u/1/app/child', project: '物理'}

test('canonical links retain the account path, strip query & hash', () => {
  assert.equal(route(source + '/?secret=1#fragment').url, source)
  assert.equal(route('https://chatgpt.com/c/id-2').id, 'id-2')
  assert.equal(route(source).home, 'https://gemini.google.com/u/1/app')
})

test('Gemini Notebook, Notebook sub-chat (/c/, /chat/, /app/), Gem, and notebook.google.com addresses route cleanly', () => {
  const notebook = 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294'
  assert.equal(route(notebook + '?hl=en-GB#top').url, notebook)
  assert.equal(route(notebook).id, '4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294')
  assert.equal(route(notebook).kind, 'notebook')
  assert.equal(route(notebook).isWorkspace, true)
  assert.equal(route(notebook).notebookUrl, notebook)
  assert.equal(route(notebook).home, 'https://gemini.google.com/app')

  const acctNb = route('https://gemini.google.com/u/1/notebook/nb-1')
  assert.equal(acctNb.home, 'https://gemini.google.com/u/1/app')
  assert.equal(acctNb.url, 'https://gemini.google.com/u/1/notebook/nb-1')
  assert.equal(acctNb.notebookLmUrl, 'https://notebook.google.com/u/1/notebook/nb-1')

  for (const subUrl of [
    'https://gemini.google.com/u/1/notebook/nb-1/chat-99?hl=zh',
    'https://gemini.google.com/u/1/notebook/nb-1/c/chat-99?hl=zh',
    'https://gemini.google.com/u/1/notebook/nb-1/chat/chat-99?hl=zh',
    'https://gemini.google.com/u/1/notebook/nb-1/app/chat-99'
  ]) {
    const nbSubChat = route(subUrl)
    assert.equal(nbSubChat.kind, 'notebook-chat')
    assert.equal(nbSubChat.isWorkspace, false)
    assert.equal(nbSubChat.id, 'chat-99')
    assert.equal(nbSubChat.notebookUrl, 'https://gemini.google.com/u/1/notebook/nb-1')
  }

  const standaloneNb = route('https://notebook.google.com/u/1/notebook/nb-1?authuser=1')
  assert.equal(standaloneNb.kind, 'notebooklm')
  assert.equal(standaloneNb.isWorkspace, true)
  assert.equal(standaloneNb.notebookUrl, 'https://gemini.google.com/u/1/notebook/nb-1')
  assert.equal(standaloneNb.home, 'https://gemini.google.com/u/1/app')

  const legacyNbLm = route('https://notebooklm.google.com/notebook/nb-legacy')
  assert.equal(legacyNbLm.kind, 'notebooklm')
  assert.equal(legacyNbLm.notebookUrl, 'https://gemini.google.com/notebook/nb-legacy')

  const gemChat = route('https://gemini.google.com/gem/my-gem/c/c-88')
  assert.equal(gemChat.kind, 'gem-chat')
  assert.equal(gemChat.isWorkspace, false)
  assert.equal(gemChat.id, 'c-88')
})

test('stripZeroWidth purges Lexical/Quill zero-width markers cleanly across quotes, questions, titles, and directives', () => {
  assert.equal(stripZeroWidth('\u200b\u200c\ufeff'), '')
  assert.equal(stripZeroWidth('\u200b夜盘对齐\u200b'), '夜盘对齐')
  assert.throws(() => branch([], {source, quote: ' \u200b\ufeff '}), /选段长度异常/)
  const b = branch([], {source, quote: '\u200b核心选段\u200b', question: '\u200b怎么处理？\ufeff'})
  assert.equal(b.quote, '核心选段')
  assert.equal(b.question, '怎么处理？')
  assert.equal(isGenericPlaceholderTitle('\u200bConversation with Gemini\u200b'), true)
})

test('sameConversationTarget and sub-branch inheritance work seamlessly across /u/0 and root conversation URLs', () => {
  assert.equal(
    sameConversationTarget('https://gemini.google.com/app/2e86e4bb386faa8e', 'https://gemini.google.com/u/0/app/2e86e4bb386faa8e?hl=en-GB#end'),
    true
  )
  assert.equal(
    sameConversationTarget('https://gemini.google.com/app/2e86e4bb386faa8e', 'https://gemini.google.com/u/1/app/2e86e4bb386faa8e'),
    false
  )
  assert.equal(
    sameConversationTarget('https://gemini.google.com/app/2e86e4bb386faa8e', 'https://gemini.google.com/app/other-thread'),
    false
  )
  assert.equal(
    sameConversationTarget('https://gemini.google.com/app', 'https://gemini.google.com/app'),
    false
  )

  // Parent branch bound at /u/0/app/branch-1 -> sub-branch captured from /app/branch-1 inherits parent, project & notebookUrl!
  const b1 = {
    ...branch([], {
      source: 'https://gemini.google.com/app/main-nb-chat',
      notebookUrl: 'https://gemini.google.com/notebook/nb-taoquant',
      notebookTitle: 'TaoQuant',
      quote: '第一层选段',
      question: '第一层问题'
    }, 'b1'),
    url: 'https://gemini.google.com/u/0/app/branch-1'
  }
  const sub2 = branch([b1], {
    source: 'https://gemini.google.com/app/branch-1',
    quote: '第二层子分支选段',
    question: '第二层子分支追问',
    canNativeFork: false
  }, 'b2')
  assert.equal(sub2.parent, 'b1', 'Sub-branch links to b1 despite /u/0 path difference')
  assert.equal(sub2.notebookUrl, 'https://gemini.google.com/notebook/nb-taoquant', 'Sub-branch inherits parent Notebook URL')
  assert.equal(sub2.project, 'TaoQuant', 'Sub-branch inherits parent Notebook project')
  assert.equal(sub2.canNativeFork, false)
})

test('Agent scheduled task parser extracts fenced, DOM-rendered, JSON, and inline directives while ignoring protocol hint templates', () => {
  const now = 1_700_000_000_000
  assert.equal(parseDurationMs('10s'), 10000)
  assert.equal(parseDurationMs('3m'), 180000)
  assert.equal(parseDurationMs('1.5h'), 5400000)
  assert.equal(parseDurationMs('15秒'), 15000)
  assert.equal(parseDurationMs('2分钟'), 120000)

  assert.deepEqual(extractAgentScheduleDirectives(AGENT_SCHEDULE_PROTOCOL_HINT, now), [])

  const d1 = extractAgentScheduleDirectives(
    '好的，我 3 分钟后回来检查。\n```acw-schedule\n{"delay":"3m","prompt":"检查 @qrt-c 合并进度并继续"}\n```',
    now
  )
  assert.equal(d1.length, 1)
  assert.equal(d1[0].action, 'create')
  assert.equal(d1[0].delayMs, 180000)
  assert.equal(d1[0].runAt, now + 180000)
  assert.equal(d1[0].prompt, '检查 @qrt-c 合并进度并继续')
  assert.equal(d1[0].maxRuns, 1)

  const d2 = extractAgentScheduleDirectives(
    '正在后台编译...\nacw-schedule\nCopy code\n{"delay": "30s", "every": "2m", "repeat": 4, "prompt": "轮询 epoch 43 收据状态"}',
    now
  )
  assert.equal(d2.length, 1)
  assert.equal(d2[0].delayMs, 30000)
  assert.equal(d2[0].intervalMs, 120000)
  assert.equal(d2[0].maxRuns, 4)

  const d3 = extractAgentScheduleDirectives('[ACW_SCHEDULE: delay=45s | prompt=核查交易网关健康检查]', now)
  assert.equal(d3.length, 1)
  assert.equal(d3[0].delayMs, 45000)
  assert.equal(d3[0].prompt, '核查交易网关健康检查')

  const dCancel = extractAgentScheduleDirectives('[ACW_SCHEDULE: action=cancel]', now)
  assert.equal(dCancel.length, 1)
  assert.equal(dCancel[0].action, 'cancel')

  const task = createScheduleTask({
    targetUrl: 'https://gemini.google.com/u/0/app/2e86e4bb386faa8e?hl=en-GB',
    chatTitle: '量化平台架构优化 - Google Gemini',
    delayMs: 10000,
    prompt: '检查 @qrt-c 收口状态',
    origin: 'agent'
  }, now, 'sched-1')
  assert.equal(task.targetUrl, 'https://gemini.google.com/u/0/app/2e86e4bb386faa8e')
  assert.equal(task.targetId, '2e86e4bb386faa8e')
  assert.equal(task.chatTitle, '量化平台架构优化')
  assert.equal(task.origin, 'agent')
  assert.match(formatWakePrompt(task), /\[⏰ 定时任务唤起\] 检查 @qrt-c 收口状态/)
  assert.throws(() => createScheduleTask({targetUrl: 'https://gemini.google.com/app', prompt: 'x'}), /具体/)
})

test('deny other origins, credentials, ports and unsupported routes', () => {
  for (const addr of [
    'https://gemini.google.com.example.org/app/x', 'http://chatgpt.com/',
    'https://user@chatgpt.com/', 'https://chatgpt.com:8443/', 'javascript:alert(1)',
    'https://gemini.google.com/share/thing', 'https://example.com/c/id', 'https://chatgpt.com/c/x/more',
    'https://gemini.google.com/notebooks/view', 'https://gemini.google.com/notebooks/create',
    'https://gemini.google.com/notebook/', 'https://notebook.google.com/notebook/'
  ]) assert.equal(route(addr), null)
})

test('SPA capture prefers the live tab URL over the first document URL, while subframes use frame URL', () => {
  assert.equal(pageUrl({url: 'https://gemini.google.com/app',
    tab: {url: 'https://gemini.google.com/app/parent?hl=en#position'}}),
    'https://gemini.google.com/app/parent?hl=en#position')
  assert.equal(pageUrl({frameId: 2, url: 'https://gemini.google.com/app/embedded-child',
    tab: {url: 'chrome-extension://abc/panel.html'}}),
    'https://gemini.google.com/app/embedded-child')
})

test('requires a persistent parent and bounded selection, supports inline question and Notebook metadata', () => {
  for (const quote of ['', 'x'.repeat(12001)])
    assert.throws(() => branch([], {source, quote}), /选段长度异常/)
  assert.throws(() => branch([], {source: route(source).home, quote: '短选段'}), /无法识别会话地址/)
  const quick = branch([], {source: 'https://gemini.google.com/app/parent', quote: '长段原文', question: '这个 key 在哪找？'})
  assert.equal(quick.question, '这个 key 在哪找？')
  assert.equal(quick.title, '这个 key 在哪找？')

  const nbNode = branch([], {
    source: 'https://notebook.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294',
    notebookTitle: 'TaoQuant - Gemini Notebook',
    quote: '多因子尾部假设检验',
    question: '这个因子在夜盘怎么对齐？'
  })
  assert.equal(nbNode.notebookUrl, 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294')
  assert.equal(nbNode.project, 'TaoQuant')
  assert.equal(nbNode.chatTitle, '[分支·TaoQuant] 这个因子在夜盘怎么对齐？')
})

test('settings default to Side Panel embed view, branch prefix renaming, sidebar folding, and full permission auto-approve', () => {
  assert.deepEqual(normalizeSettings(), {
    openMode: 'embed',
    backgroundTab: false,
    autoSubmit: true,
    autoCloseTab: true,
    permissionPolicy: 'always',
    autoRenameBranch: true,
    branchPrefix: '分支',
    foldSidebarBranches: true
  })
  assert.equal(normalizeSettings({openMode: 'tab', permissionPolicy: 'once'}).openMode, 'tab')
  assert.equal(normalizeSettings({openMode: 'invalid', permissionPolicy: 'bad'}).openMode, DEFAULT_SETTINGS.openMode)
})

test('branch titles get clean [分支·原对话] prefix, reject generic placeholders like Conversation with Gemini, and sidebar matcher identifies branch rows', () => {
  assert.equal(isGenericPlaceholderTitle('Conversation with Gemini'), true)
  assert.equal(isGenericPlaceholderTitle('Google Gemini'), true)
  assert.equal(isGenericPlaceholderTitle('New chat'), true)
  assert.equal(isGenericPlaceholderTitle('TaoQuant'), false)

  assert.equal(cleanParentTitle('Conversation with Gemini'), '')
  assert.equal(cleanParentTitle('Conversation with Gemini - Google Gemini'), '')
  assert.equal(cleanParentTitle('分支 · 彩票尾部假设因子的拆分与重构 - Google Gemini'), '彩票尾部假设因子的拆分与重构')
  assert.equal(cleanParentTitle('[分支·量化平台] 适合orchestrator吗？'), '适合orchestrator吗？')
  const b1 = branch([], {
    source: 'https://gemini.google.com/app/parent',
    parentTitle: '量化平台架构优化与重构 - Google Gemini',
    quote: '主线串行批处理',
    question: '适合orchestrator吗？这个和swarm有区别吗'
  })
  assert.equal(b1.chatTitle, '[分支·量化平台架构优化与重构] 适合orchestrator吗？这个和swarm有区别吗')
  assert.equal(isSidebarBranchTitle(b1.chatTitle), true)
  assert.equal(isSidebarBranchTitle('分支 · 彩票尾部假设因子的拆分与重构'), true)
  assert.equal(isSidebarBranchTitle('Branch · Branch Test'), true)
  assert.equal(isSidebarBranchTitle('量化平台架构优化与重构'), false)
  assert.equal(isSidebarBranchTitle('OWL platform'), false)
})

test('permission matcher approves 2-button, 3-button, and 4-button collapsed Gemini/Taonex cards cleanly', () => {
  assert.equal(matchApprovalGroup(['拒绝', '允许'], 'always'), 1)
  assert.equal(matchApprovalGroup(['Deny', 'Allow'], 'once'), 1)
  assert.equal(matchApprovalGroup(['Cancel', 'Allow'], 'always'), 1)
  assert.equal(matchApprovalGroup(['取消', '连接'], 'always'), 1)
  assert.equal(matchApprovalGroup(['停止', '继续'], 'always'), 1)
  assert.equal(matchApprovalGroup(['Stop', 'Continue'], 'once'), 1)

  assert.equal(matchApprovalGroup(['不允许', '允许一次', '始终允许'], 'always'), 2)
  assert.equal(matchApprovalGroup(['不允许', '允许一次', '始终允许'], 'once'), 1)
  assert.equal(matchApprovalGroup(["Don't allow", 'Allow once', 'Always allow'], 'always'), 2)
  assert.equal(matchApprovalGroup(['Don\u2019t allow', 'Allow once', 'Always allow'], 'once'), 1)

  assert.equal(
    matchApprovalGroup(['查看工具调用详情：taonex_ssh_exec', 'tab_stop_不允许', 'tab_stop_允许一次', 'tab_stop_始终允许'], 'always'),
    3
  )
  assert.equal(
    matchApprovalGroup(['查看工具调用详情：taonex_ssh_exec', 'tab_stop_不允许', 'tab_stop_允许一次', 'tab_stop_始终允许'], 'once'),
    2
  )
  assert.equal(cleanApprovalToken('tab_stop_Don\u2019t allow'), "don't allow")
})

test('permission matcher strictly rejects off policy, destructive modals, and generic toolbars', () => {
  assert.equal(matchApprovalGroup(['拒绝', '允许'], 'off'), -1)
  assert.equal(matchApprovalGroup(['取消', '删除'], 'always'), -1)
  assert.equal(matchApprovalGroup(['Cancel', 'Delete'], 'always'), -1)
  assert.equal(matchApprovalGroup(['取消', '删除对话'], 'always'), -1)
  assert.equal(matchApprovalGroup(['Cancel', 'Remove'], 'always'), -1)
  assert.equal(matchApprovalGroup(['取消', '退出账号'], 'always'), -1)
  assert.equal(matchApprovalGroup(['Cancel', 'Sign out'], 'always'), -1)
  assert.equal(matchApprovalGroup(['取消', '清空'], 'always'), -1)
  assert.equal(matchApprovalGroup(['Copy', 'Share', 'Retry'], 'always'), -1)
  assert.equal(matchApprovalGroup(['允许'], 'always'), -1)
  assert.equal(matchApprovalGroup(['a', 'b', 'c', 'd', '拒绝', '允许'], 'always'), -1)
})

test('refuses parent, duplicate child, different account, wrong site, workspace root and blank, while remaining idempotent on self', () => {
  for (const url of [
    source,
    linked.url,
    source.replace('/1/', '/2/'),
    route(source).home,
    'https://gemini.google.com/u/1/notebook/nb-workspace',
    'https://chatgpt.com/c/test'
  ]) assert.throws(() => validateChild([linked], root, url, 'Gemini'))
  assert.equal(validateChild([root], root, linked.url, 'Gemini'), linked.url)
  assert.equal(validateChild([linked], linked, linked.url, 'Gemini'), linked.url, 'Re-validating already-bound node against itself is idempotent')
})

test('restores nested nodes independent of storage order', () => {
  const nested = branch([linked], {source: linked.url, quote: '追问'}, 'second')
  assert.equal(nested.project, '物理')
  assert.deepEqual(flatten([nested, linked]).map(x => [x.item.id, x.depth]), [['first', 0], ['second', 1]])
  assert.match(markdown([nested, linked]), /↳ 追问/)
})

test('handoff contains only opt-in text, no source or metadata, and taonexBrief formats Swarm brief cleanly', () => {
  const n = {...linked, title: 'D6 指针审计', question: '为什么？', context: '参考', note: '1. 合入 master\n2. 自动验绿'}
  assert.match(compose(n), /参考.*为什么/s)
  assert.doesNotMatch(compose(n), /结论|https/)
  assert.deepEqual(Object.keys(packet(n)), ['schema', 'quote', 'context', 'question', 'conclusion'])
  assert.match(taonexBrief(n), /## D6 指针审计.*1\. 合入 master/s)
  const draftOnly = {...linked, title: '草稿方案', question: '并行拆解两仓', note: ''}
  assert.match(taonexBrief(draftOnly), /并行拆解两仓.*开始研究/s)
})

test('extension capabilities and destinations are closed by default', () => {
  const manifest = JSON.parse(readFileSync('extension/manifest.json'))
  assert.deepEqual(manifest.host_permissions, [
    'https://gemini.google.com/*',
    'https://notebook.google.com/*',
    'https://notebooklm.google.com/*'
  ])
  assert.deepEqual(manifest.permissions, ['sidePanel', 'storage', 'declarativeNetRequest', 'scripting', 'alarms'])
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/)
  assert.match(manifest.content_security_policy.extension_pages, /frame-src https:\/\/gemini\.google\.com https:\/\/notebook\.google\.com https:\/\/notebooklm\.google\.com/)
  for (const file of readdirSync('extension').filter(x => /\.(js|html)$/.test(x))) {
    const code = readFileSync('extension/' + file, 'utf8')
    assert.doesNotMatch(code, /\b(fetch|XMLHttpRequest|WebSocket|eval|sendBeacon|innerHTML)\b/)
    for (const [, host] of code.matchAll(/https?:\/\/([\w.-]+)/g))
      assert.ok(['gemini.google.com', 'notebook.google.com', 'notebooklm.google.com', 'chatgpt.com'].includes(host), host)
  }
})

test('package uses the restricted license and provides all assets', () => {
  assert.equal(JSON.parse(readFileSync('package.json')).license, 'SEE LICENSE IN LICENSE')
  const terms = readFileSync('LICENSE', 'utf8')
  assert.match(terms, /LicenseRef-ACW-MITNC-Strict-1.0/)
  assert.match(terms, /EVERY individual/)
  assert.match(terms, /EVERY organization/)
  const m = JSON.parse(readFileSync('extension/manifest.json'))
  for (const file of [...Object.values(m.icons), m.side_panel.default_path, m.background.service_worker])
    assert.ok(readFileSync('extension/' + file).length)
})
