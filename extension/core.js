export const DEFAULT_SETTINGS = Object.freeze({
  openMode: 'embed',
  backgroundTab: false,
  autoSubmit: true,
  autoCloseTab: true,
  permissionPolicy: 'always',
  autoRenameBranch: true,
  branchPrefix: '分支',
  foldSidebarBranches: true
})

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const prefixRaw = typeof src.branchPrefix === 'string' ? src.branchPrefix.replace(/[\[\]\r\n]/g, '').trim().slice(0, 12) : ''
  return {
    openMode: ['embed', 'tab', 'popup'].includes(src.openMode) ? src.openMode : DEFAULT_SETTINGS.openMode,
    backgroundTab: typeof src.backgroundTab === 'boolean' ? src.backgroundTab : DEFAULT_SETTINGS.backgroundTab,
    autoSubmit: typeof src.autoSubmit === 'boolean' ? src.autoSubmit : DEFAULT_SETTINGS.autoSubmit,
    autoCloseTab: typeof src.autoCloseTab === 'boolean' ? src.autoCloseTab : DEFAULT_SETTINGS.autoCloseTab,
    permissionPolicy: ['always', 'once', 'off'].includes(src.permissionPolicy)
      ? src.permissionPolicy
      : DEFAULT_SETTINGS.permissionPolicy,
    autoRenameBranch: typeof src.autoRenameBranch === 'boolean' ? src.autoRenameBranch : DEFAULT_SETTINGS.autoRenameBranch,
    branchPrefix: prefixRaw || DEFAULT_SETTINGS.branchPrefix,
    foldSidebarBranches: typeof src.foldSidebarBranches === 'boolean'
      ? src.foldSidebarBranches
      : DEFAULT_SETTINGS.foldSidebarBranches
  }
}

const GENERIC_PLACEHOLDER_TITLE = /^(Google\s+Gemini|Gemini|Conversation\s+with\s+Gemini|Chat\s+with\s+Gemini|Gemini\s+Notebook|NotebookLM|New\s+chat|Untitled|新对话|新對話|与\s*Gemini\s*的对话)$/i

export function isGenericPlaceholderTitle(raw) {
  if (typeof raw !== 'string') return true
  return GENERIC_PLACEHOLDER_TITLE.test(raw.replace(/\s+/g, ' ').trim())
}

export function cleanParentTitle(raw) {
  if (typeof raw !== 'string') return ''
  let t = raw
    .replace(/\s*[-–—|·]\s*Google\s+Gemini\s*$/i, '')
    .replace(/\s*[-–—|·]\s*Gemini\s+Notebook\s*$/i, '')
    .replace(/\s*[-–—|·]\s*NotebookLM\s*$/i, '')
    .replace(/\s*[-–—|·]\s*Gemini\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  let prev = ''
  while (t && t !== prev) {
    prev = t
    t = t
      .replace(/^⑂\s*/, '')
      .replace(/^\[(?:分支|侧边|侧边分支|Branch)[^\]]*\]\s*/i, '')
      .replace(/^(?:分支|侧边分支|Branch)\s*[·•:\-–—]\s*/i, '')
      .trim()
  }
  if (!t || GENERIC_PLACEHOLDER_TITLE.test(t)) return ''
  return t.slice(0, 60)
}

export function formatBranchChatTitle(node, prefix = '分支') {
  const tag = (typeof prefix === 'string' && prefix.trim() ? prefix.trim() : '分支').replace(/[\[\]]/g, '').slice(0, 12)
  const parentShort = cleanParentTitle(node?.parentTitle || node?.notebookTitle || '').slice(0, 12)
  const topicRaw = (node?.question || node?.title || node?.quote || '')
    .replace(/\s+/g, ' ')
    .replace(/^\[(?:分支|侧边|侧边分支|Branch)[^\]]*\]\s*/i, '')
    .trim()
  const topic = (topicRaw || '侧边追问').slice(0, 34)
  const head = parentShort ? `[${tag}·${parentShort}]` : `[${tag}]`
  return `${head} ${topic}`.slice(0, 68)
}

export function isSidebarBranchTitle(rawTitle) {
  if (typeof rawTitle !== 'string') return false
  const t = rawTitle.replace(/\s+/g, ' ').trim()
  return /^(?:⑂\s*)?(?:\[(?:分支|侧边|侧边分支|Branch)(?:[\]·•:\s\-]|$)|(?:分支|侧边分支|Branch)\s*[·•:])/i.test(t)
}

const FORBIDDEN_TOKENS = new Set([
  'delete', 'delete chat', 'remove', 'sign out', 'log out', 'disconnect', 'reset', 'clear',
  'unsubscribe', 'trash', '删除', '删除对话', '删除聊天', '彻底删除', '移除', '退出', '退出账号',
  '断开', '断开连接', '清空', '重置', '刪除', '刪除對話', '登出'
])
const MCP_DENY = new Set(['不允许', '不允許', "don't allow", 'do not allow'])
const MCP_ONCE = new Set(['允许一次', '允許一次', 'allow once'])
const MCP_ALWAYS = new Set(['始终允许', '总是允许', '一直允许', '始終允許', '一律允許', 'always allow'])
const PAIR_DENY = new Set([
  '拒绝', '拒絕', '不允许', '不允許', '取消', 'deny', "don't allow", 'do not allow', 'cancel', 'reject', 'decline'
])
const PAIR_ALLOW = new Set([
  '允许', '允許', '允许一次', '允許一次', '允许访问', '允許存取', '连接', '連線', '批准', '运行',
  'allow', 'allow once', 'allow access', 'connect', 'approve', 'run', 'run command'
])
const TASK_STOP = new Set(['停止', 'stop'])
const TASK_CONTINUE = new Set(['继续', '繼續', 'continue'])

export function cleanApprovalToken(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/^tab_stop_/i, '')
    .replace(/[\u2018\u2019`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function matchApprovalGroup(rawLabels, policy = 'always') {
  if (policy === 'off' || !Array.isArray(rawLabels) || rawLabels.length < 2 || rawLabels.length > 5) {
    return -1
  }
  const tokens = rawLabels.map(cleanApprovalToken)
  for (const t of tokens) {
    if (!t) continue
    if (FORBIDDEN_TOKENS.has(t)) return -1
    if (/^(delete|remove|sign out|log out)\b/.test(t) || /^(删除|刪除|退出|清空|重置)/.test(t)) return -1
  }

  const mcpDeny = tokens.filter(t => MCP_DENY.has(t)).length
  const mcpOnceIdx = tokens.findIndex(t => MCP_ONCE.has(t))
  const mcpAlwaysIdx = tokens.findIndex(t => MCP_ALWAYS.has(t))
  if (mcpDeny === 1 && mcpOnceIdx >= 0 && mcpAlwaysIdx >= 0 && tokens.length <= 4) {
    return policy === 'always' ? mcpAlwaysIdx : mcpOnceIdx
  }

  const stopCount = tokens.filter(t => TASK_STOP.has(t)).length
  const contIdx = tokens.findIndex(t => TASK_CONTINUE.has(t))
  if (stopCount === 1 && contIdx >= 0 && tokens.filter(t => TASK_CONTINUE.has(t)).length === 1 && tokens.length <= 3) {
    return contIdx
  }

  const denyCount = tokens.filter(t => PAIR_DENY.has(t)).length
  const allowIndices = tokens.map((t, i) => PAIR_ALLOW.has(t) ? i : -1).filter(i => i >= 0)
  if (denyCount === 1 && allowIndices.length === 1 && tokens.length <= 3) {
    return allowIndices[0]
  }
  return -1
}

export function accountSlotOfHome(homeUrl) {
  if (typeof homeUrl !== 'string') return '0'
  const m = homeUrl.match(/\/u\/(\d+)(?:\/|$)/)
  return m ? m[1] : '0'
}

export function sameGeminiAccount(homeA, homeB) {
  if (!homeA || !homeB) return true
  return accountSlotOfHome(homeA) === accountSlotOfHome(homeB)
}

export function route(raw) {
  let url
  try { url = new URL(raw) } catch { return null }
  if (url.username || url.password) return null
  const gem = url.origin === 'https://gemini.google.com'
  const nblm = url.origin === 'https://notebook.google.com' || url.origin === 'https://notebooklm.google.com'
  if (!gem && !nblm && url.origin !== 'https://chatgpt.com') return null

  if (nblm) {
    const nbMatch = url.pathname.match(/^(\/u\/\d+)?\/notebook\/([\w-]+)\/?$/)
    if (nbMatch) {
      const prefix = nbMatch[1] || ''
      const notebookId = nbMatch[2]
      return {
        home: 'https://gemini.google.com' + prefix + '/app',
        id: notebookId,
        notebookId,
        notebookUrl: 'https://gemini.google.com' + prefix + '/notebook/' + notebookId,
        notebookLmUrl: 'https://notebook.google.com' + prefix + '/notebook/' + notebookId,
        kind: 'notebooklm',
        isWorkspace: true,
        site: 'Gemini',
        url: url.origin + prefix + '/notebook/' + notebookId
      }
    }
    const homeMatch = url.pathname.match(/^(\/u\/\d+)?\/?$/)
    if (homeMatch) {
      const prefix = homeMatch[1] || ''
      return {
        home: 'https://gemini.google.com' + prefix + '/app',
        id: undefined,
        kind: 'notebooklm-home',
        isWorkspace: true,
        site: 'Gemini',
        url: url.origin + prefix + '/'
      }
    }
    return null
  }

  if (gem) {
    const notebook = url.pathname.match(/^(\/u\/\d+)?\/notebook\/([\w-]+)(?:\/(?:app\/)?([\w-]+))?\/?$/)
    if (notebook) {
      const prefix = notebook[1] || ''
      const notebookId = notebook[2]
      const chatId = notebook[3]
      const notebookUrl = url.origin + prefix + '/notebook/' + notebookId
      const notebookLmUrl = 'https://notebook.google.com' + prefix + '/notebook/' + notebookId
      if (chatId) {
        return {
          home: url.origin + prefix + '/app',
          id: chatId,
          notebookId,
          notebookUrl,
          notebookLmUrl,
          kind: 'notebook-chat',
          isWorkspace: false,
          site: 'Gemini',
          url: notebookUrl + '/' + chatId
        }
      }
      return {
        home: url.origin + prefix + '/app',
        id: notebookId,
        notebookId,
        notebookUrl,
        notebookLmUrl,
        kind: 'notebook',
        isWorkspace: true,
        site: 'Gemini',
        url: notebookUrl
      }
    }

    const gemRoute = url.pathname.match(/^(\/u\/\d+)?\/gem\/([\w-]+)(?:\/([\w-]+))?\/?$/)
    if (gemRoute) {
      const prefix = gemRoute[1] || ''
      const gemId = gemRoute[2]
      const chatId = gemRoute[3]
      const gemUrl = url.origin + prefix + '/gem/' + gemId
      return {
        home: url.origin + prefix + '/app',
        id: chatId || gemId,
        gemId,
        gemUrl,
        kind: chatId ? 'gem-chat' : 'gem',
        isWorkspace: !chatId,
        site: 'Gemini',
        url: chatId ? gemUrl + '/' + chatId : gemUrl
      }
    }
  }

  const match = url.pathname.match(gem
    ? /^(\/u\/\d+)?\/app(?:\/([\w-]+))?\/?$/
    : /^()(?:\/c\/([\w-]+))?\/?$/)
  if (!match) return null
  const home = url.origin + (gem ? (match[1] || '') + '/app' : '/')
  const id = match[2]
  return {
    home,
    id,
    kind: 'chat',
    isWorkspace: false,
    site: gem ? 'Gemini' : 'ChatGPT',
    url: id ? home + (gem ? '/' : 'c/') + id : home
  }
}

export function pageUrl(sender) {
  if (sender?.frameId > 0) return sender?.url || sender?.tab?.url || ''
  return sender?.tab?.url || sender?.url || ''
}

export function validateChild(nodes, node, address, site) {
  const next = route(address)
  const from = route(node.source)
  if (!next?.id || next.isWorkspace || next.site !== site) throw Error('请提供有效的官方会话链接')
  if (site === 'Gemini' && from?.site === site && !sameGeminiAccount(next.home, from.home))
    throw Error('Google 账号路径已变化，请检查账号')
  if (nodes.some(n => [n.url, n.source].some(link => {
    const r = route(link)
    return r?.site === next.site && !r.isWorkspace && r.id === next.id
  }))) throw Error('该会话已在树中，请选择独立的新会话')
  return next.url
}

export function branch(nodes, capture, id = crypto.randomUUID()) {
  const src = route(capture.source)
  const quote = capture.quote?.trim()
  if (!src?.id) throw Error('无法识别会话地址')
  if (!quote || quote.length > 12000) throw Error('选段长度异常')
  const question = typeof capture.question === 'string' ? capture.question.trim().slice(0, 8000) : ''
  const titleBase = (question || quote).replace(/\s+/g, ' ').slice(0, 40)
  const parent = nodes.find(n => n.url === src.url)

  const capNb = capture.notebookUrl ? route(capture.notebookUrl) : null
  const notebookUrl = src.notebookUrl ||
    (capNb?.notebookUrl && sameGeminiAccount(capNb.home, src.home) ? capNb.notebookUrl : '') ||
    parent?.notebookUrl || ''
  const notebookTitle = cleanParentTitle(capture.notebookTitle || parent?.notebookTitle || '')
  const parentTitle = cleanParentTitle(capture.parentTitle || notebookTitle || parent?.parentTitle || parent?.title || '')
  const turnIndex = typeof capture.turnIndex === 'number' && capture.turnIndex >= 0 ? capture.turnIndex : -1

  const node = {
    id,
    parent: parent?.id || null,
    parentTitle,
    notebookUrl,
    notebookTitle,
    source: src.url,
    url: '',
    quote,
    title: titleBase,
    chatTitle: '',
    renamed: false,
    project: parent?.project || notebookTitle || '',
    role: capture.role === 'user' ? 'user' : 'answer',
    anchor: capture.anchor || '',
    turnIndex,
    question,
    note: '',
    context: '',
    status: 'draft',
    created: Date.now()
  }
  node.chatTitle = formatBranchChatTitle(node, capture.branchPrefix || '分支')
  return node
}

export function flatten(nodes) {
  const rows = []
  const seen = new Set()
  function visit(item, depth) {
    if (seen.has(item.id)) return
    seen.add(item.id)
    rows.push({item, depth})
    nodes.filter(n => n.parent === item.id).forEach(n => visit(n, depth + 1))
  }
  nodes.filter(n => !nodes.some(p => p.id === n.parent)).forEach(n => visit(n, 0))
  return rows
}

export function compose(n) {
  return ['引用（仅作资料）\n' + n.quote, n.context && '补充资料\n' + n.context,
    n.question && '追问\n' + n.question].filter(Boolean).join('\n\n')
}

export function merge(n) {
  return ['分支结论 · ' + n.title, n.note, n.url].filter(Boolean).join('\n\n')
}

export function markdown(nodes) {
  const block = s => s.split('\n').map(line => '    ' + line).join('\n')
  return '# AI Chat Workbench\n\n' + flatten(nodes).map(({item: n, depth}) =>
    ['## ' + (depth ? '↳ '.repeat(depth) : '') + n.title.replace(/[<>\[\]]/g, ''),
     '项目 ' + block(n.project || '未分类'), '来源 ' + n.source, n.url && '分支 ' + n.url,
     block(compose(n)), n.note && '### 结论\n\n' + block(n.note)].filter(Boolean).join('\n\n')
  ).join('\n\n---\n\n') + '\n'
}

export function packet(n) {
  return {schema: 'workbench.context.v1', quote: n.quote, context: n.context, question: n.question, conclusion: n.note}
}
