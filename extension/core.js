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

const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g

export function stripZeroWidth(raw) {
  return typeof raw === 'string' ? raw.replace(ZERO_WIDTH_RE, '') : ''
}

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const prefixRaw = typeof src.branchPrefix === 'string'
    ? stripZeroWidth(src.branchPrefix).replace(/[\[\]\r\n]/g, '').trim().slice(0, 12)
    : ''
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
  return GENERIC_PLACEHOLDER_TITLE.test(stripZeroWidth(raw).replace(/\s+/g, ' ').trim())
}

export function cleanParentTitle(raw) {
  if (typeof raw !== 'string') return ''
  let t = stripZeroWidth(raw)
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
  const tag = (typeof prefix === 'string' && prefix.trim() ? stripZeroWidth(prefix).trim() : '分支').replace(/[\[\]]/g, '').slice(0, 12)
  const parentShort = cleanParentTitle(node?.parentTitle || node?.notebookTitle || '').slice(0, 12)
  const topicRaw = stripZeroWidth(node?.question || node?.title || node?.quote || '')
    .replace(/\s+/g, ' ')
    .replace(/^\[(?:分支|侧边|侧边分支|Branch)[^\]]*\]\s*/i, '')
    .trim()
  const topic = (topicRaw || '侧边追问').slice(0, 34)
  const head = parentShort ? `[${tag}·${parentShort}]` : `[${tag}]`
  return `${head} ${topic}`.slice(0, 68)
}

export function isSidebarBranchTitle(rawTitle) {
  if (typeof rawTitle !== 'string') return false
  const t = stripZeroWidth(rawTitle).replace(/\s+/g, ' ').trim()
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
  return stripZeroWidth(raw)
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
    const notebook = url.pathname.match(/^(\/u\/\d+)?\/notebook\/([\w-]+)(?:\/(?:(?:app|c|chat)\/)?([\w-]+))?\/?$/)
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

    const gemRoute = url.pathname.match(/^(\/u\/\d+)?\/gem\/([\w-]+)(?:\/(?:(?:app|c|chat)\/)?([\w-]+))?\/?$/)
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

export function sameConversationTarget(urlA, urlB) {
  const a = route(urlA)
  const b = route(urlB)
  if (!a?.id || !b?.id || a.site !== b.site) return false
  if (a.site === 'Gemini' && !sameGeminiAccount(a.home, b.home)) return false
  if (a.isWorkspace !== b.isWorkspace) return false
  if (a.isWorkspace && a.kind !== b.kind) return false
  return a.id === b.id
}

const MAX_SCHEDULE_DELAY_MS = 30 * 24 * 60 * 60 * 1000
const MIN_SCHEDULE_DELAY_MS = 1000

export function parseDurationMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0) return 0
    return Math.min(MAX_SCHEDULE_DELAY_MS, Math.max(MIN_SCHEDULE_DELAY_MS, Math.round(raw * 60000)))
  }
  if (typeof raw !== 'string') return 0
  const s = stripZeroWidth(raw).trim().toLowerCase()
  if (!s) return 0
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(ms|毫秒|s|sec|secs|second|seconds|秒|m|min|mins|minute|minutes|分|分钟|分鐘|h|hr|hrs|hour|hours|小时|小時|d|day|days|天)?$/i)
  if (!m) return 0
  const val = Number(m[1])
  if (!Number.isFinite(val) || val <= 0) return 0
  const unit = (m[2] || 'm').toLowerCase()
  let mult = 60000
  if (unit === 'ms' || unit === '毫秒') mult = 1
  else if (/^(s|sec|secs|second|seconds|秒)$/.test(unit)) mult = 1000
  else if (/^(m|min|mins|minute|minutes|分|分钟|分鐘)$/.test(unit)) mult = 60000
  else if (/^(h|hr|hrs|hour|hours|小时|小時)$/.test(unit)) mult = 3600000
  else if (/^(d|day|days|天)$/.test(unit)) mult = 86400000
  return Math.min(MAX_SCHEDULE_DELAY_MS, Math.max(MIN_SCHEDULE_DELAY_MS, Math.round(val * mult)))
}

function parseTimestampMs(raw, now = Date.now()) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > now) return Math.round(raw)
  if (typeof raw !== 'string' || !raw.trim()) return 0
  const txt = stripZeroWidth(raw).trim()
  const clock = txt.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (clock) {
    const d = new Date(now)
    d.setHours(Number(clock[1]), Number(clock[2]), Number(clock[3] || 0), 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  const parsed = Date.parse(txt)
  return Number.isFinite(parsed) && parsed > now ? parsed : 0
}

const PLACEHOLDER_PROMPTS = new Set([
  '...',
  '…',
  '下一次要检查或执行的任务',
  '到点后注入本对话让你继续执行的具体指令',
  '在此填写到点要注入执行的任务指令'
])

function normalizeDirectiveObject(obj, rawSig, now = Date.now()) {
  if (!obj || typeof obj !== 'object') return null
  const actionRaw = String(obj.action || (obj.cancel ? 'cancel' : 'create')).trim().toLowerCase()
  if (actionRaw === 'cancel' || actionRaw === 'stop' || actionRaw === 'clear') {
    return {
      action: 'cancel',
      targetId: typeof obj.cancel === 'string' ? obj.cancel : (obj.id || 'all'),
      rawSignature: rawSig
    }
  }

  const prompt = stripZeroWidth(String(obj.prompt ?? obj.task ?? obj.message ?? obj.instruction ?? '')).trim().slice(0, 8000)
  if (!prompt || PLACEHOLDER_PROMPTS.has(prompt)) return null

  let delayMs = 0
  if (obj.delayMs && Number.isFinite(Number(obj.delayMs))) {
    delayMs = Math.min(MAX_SCHEDULE_DELAY_MS, Math.max(MIN_SCHEDULE_DELAY_MS, Math.round(Number(obj.delayMs))))
  } else if (obj.inSeconds != null && Number.isFinite(Number(obj.inSeconds))) {
    delayMs = parseDurationMs(String(obj.inSeconds) + 's')
  } else if (obj.inMinutes != null && Number.isFinite(Number(obj.inMinutes))) {
    delayMs = parseDurationMs(Number(obj.inMinutes))
  } else if (obj.delay != null || obj.in != null || obj.after != null) {
    delayMs = parseDurationMs(obj.delay ?? obj.in ?? obj.after)
  }

  let intervalMs = 0
  if (obj.intervalMs && Number.isFinite(Number(obj.intervalMs))) {
    intervalMs = Math.max(5000, Math.round(Number(obj.intervalMs)))
  } else if (obj.intervalMinutes != null && Number.isFinite(Number(obj.intervalMinutes)) && Number(obj.intervalMinutes) > 0) {
    intervalMs = Math.max(5000, parseDurationMs(Number(obj.intervalMinutes)))
  } else if (obj.every != null || obj.interval != null) {
    const parsedEvery = parseDurationMs(obj.every ?? obj.interval)
    if (parsedEvery > 0) intervalMs = Math.max(5000, parsedEvery)
  }

  let runAt = parseTimestampMs(obj.at ?? obj.runAt, now)
  if (!runAt) {
    const effectiveDelay = delayMs || intervalMs
    if (!effectiveDelay) return null
    runAt = now + effectiveDelay
  }

  const rawMax = Number(obj.repeat ?? obj.maxRuns ?? (intervalMs > 0 ? 5 : 1))
  const maxRuns = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(50, Math.round(rawMax)) : 1
  const title = stripZeroWidth(String(obj.title || prompt)).replace(/\s+/g, ' ').trim().slice(0, 60)

  return {
    action: 'create',
    title,
    prompt,
    runAt,
    delayMs: Math.max(MIN_SCHEDULE_DELAY_MS, runAt - now),
    intervalMs: maxRuns > 1 ? intervalMs : 0,
    maxRuns: intervalMs > 0 ? maxRuns : 1,
    allowSelfReschedule: obj.allowSelfReschedule !== false,
    rawSignature: rawSig
  }
}

export function extractAgentScheduleDirectives(text, now = Date.now()) {
  if (typeof text !== 'string' || !text.trim()) return []
  const cleanedText = stripZeroWidth(text)
  const out = []
  const seen = new Set()

  const fenceRe = /```(?:acw-schedule|acw_schedule|json)?\s*\r?\n?([\s\S]*?)```/gi
  for (const m of cleanedText.matchAll(fenceRe)) {
    const full = m[0]
    const inner = (m[1] || '').trim()
    const isExplicitFence = /^```(?:acw-schedule|acw_schedule)\b/i.test(full)
    if (!inner.startsWith('{')) continue
    try {
      const parsed = JSON.parse(inner)
      if (!isExplicitFence && !parsed.acwSchedule && parsed.type !== 'acw-schedule') continue
      const sig = inner.replace(/\s+/g, ' ').slice(0, 300)
      if (seen.has(sig)) continue
      const norm = normalizeDirectiveObject(parsed, sig, now)
      if (norm) {
        seen.add(sig)
        out.push(norm)
      }
    } catch {}
  }

  const renderedRe = /(?:acw[-_]schedule(?:\s+(?:copy(?:\s+code)?|复制(?:代码)?))?\s*)?(\{[^{}]{10,2000}\})/gi
  for (const m of cleanedText.matchAll(renderedRe)) {
    const fullMatch = m[0]
    const jsonCandidate = (m[1] || '').trim()
    const hasHeader = /^acw[-_]schedule\b/i.test(fullMatch.trim())
    if (!hasHeader && !/"acwSchedule"\s*:\s*true/i.test(jsonCandidate) && !/"type"\s*:\s*"acw-schedule"/i.test(jsonCandidate)) {
      continue
    }
    try {
      const parsed = JSON.parse(jsonCandidate)
      const sig = jsonCandidate.replace(/\s+/g, ' ').slice(0, 300)
      if (seen.has(sig)) continue
      const norm = normalizeDirectiveObject(parsed, sig, now)
      if (norm) {
        seen.add(sig)
        out.push(norm)
      }
    } catch {}
  }

  const tagRe = /\[ACW[-_]SCHEDULE\s*:\s*([^\]]+)\]/gi
  for (const m of cleanedText.matchAll(tagRe)) {
    const body = (m[1] || '').trim()
    if (!body) continue
    const obj = {}
    for (const part of body.split(/\s*\|\s*/)) {
      const eq = part.indexOf('=')
      if (eq <= 0) continue
      const k = part.slice(0, eq).trim()
      const v = part.slice(eq + 1).trim()
      if (k && v) obj[k] = v
    }
    const sig = body.replace(/\s+/g, ' ').slice(0, 300)
    if (seen.has(sig)) continue
    const norm = normalizeDirectiveObject(obj, sig, now)
    if (norm) {
      seen.add(sig)
      out.push(norm)
    }
  }

  return out
}

export function createScheduleTask(spec = {}, now = Date.now(), id = crypto.randomUUID()) {
  const target = route(spec.targetUrl || '')
  if (!target?.id || target.site !== 'Gemini') {
    throw Error('定时任务必须绑定一个具体的已保存 Gemini 或 Notebook 会话')
  }
  const prompt = typeof spec.prompt === 'string' ? stripZeroWidth(spec.prompt).trim().slice(0, 8000) : ''
  if (!prompt) throw Error('请输入到点要发送的定时任务内容')

  let nextRunAt = Number(spec.runAt) || 0
  if (!nextRunAt || nextRunAt <= now) {
    const dMs = Number(spec.delayMs) > 0 ? Number(spec.delayMs) : parseDurationMs(spec.delay ?? spec.inMinutes ?? 1)
    if (!dMs) throw Error('请设置有效的定时延迟或触发时间')
    nextRunAt = now + Math.max(MIN_SCHEDULE_DELAY_MS, dMs)
  }

  let intervalMs = Number(spec.intervalMs) > 0 ? Math.max(5000, Math.round(Number(spec.intervalMs))) : 0
  if (!intervalMs && spec.every) {
    const parsedEvery = parseDurationMs(spec.every)
    if (parsedEvery > 0) intervalMs = Math.max(5000, parsedEvery)
  }
  const rawMax = Number(spec.maxRuns ?? (intervalMs > 0 ? 5 : 1))
  const maxRuns = intervalMs > 0 ? Math.min(50, Math.max(1, Math.round(rawMax || 5))) : 1

  const chatTitle = cleanParentTitle(spec.chatTitle || '') || (target.notebookId ? 'Notebook 会话' : 'Gemini 对话')
  const title = stripZeroWidth(typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : prompt)
    .replace(/\s+/g, ' ')
    .slice(0, 60)

  return {
    id,
    targetUrl: target.url,
    targetId: target.id,
    chatTitle,
    title,
    prompt,
    origin: spec.origin === 'agent' ? 'agent' : 'user',
    surface: spec.surface === 'embed' ? 'embed' : 'tab',
    nextRunAt: Math.round(nextRunAt),
    intervalMs,
    maxRuns,
    runCount: 0,
    status: 'scheduled',
    allowSelfReschedule: spec.allowSelfReschedule !== false,
    createdAt: now,
    lastTriggeredAt: 0,
    lastRunAt: 0
  }
}

export const AGENT_SCHEDULE_PROTOCOL_HINT = [
  '【AI Chat Workbench 定时自唤起协议】',
  '当你需要设定定时任务、稍后自动回到当前对话继续检查或执行下一步时，请在回复末尾输出如下代码块（delay 支持 10s / 3m / 1h，可选 every 与 repeat）：',
  '```acw-schedule',
  '{"acwSchedule": true, "delay": "3m", "prompt": "到点后注入本对话让你继续执行的具体指令"}',
  '```'
].join('\n')

export function formatWakePrompt(task) {
  const stepTag = task.maxRuns > 1
    ? `[⏰ 定时任务唤起 · 第 ${(task.runCount || 0) + 1}/${task.maxRuns} 次]`
    : '[⏰ 定时任务唤起]'
  const lines = [`${stepTag} ${task.prompt}`]
  if (task.allowSelfReschedule && (!task.intervalMs || (task.runCount || 0) + 1 >= task.maxRuns)) {
    lines.push(
      '（若本次检查后仍需延迟跟进，可在回复末尾附 `acw-schedule` 代码块设定下一次自动唤起；若已完成则无需再附。）'
    )
  }
  return lines.join('\n\n')
}

export function pageUrl(sender) {
  if (sender?.frameId > 0) return sender?.url || sender?.tab?.url || ''
  return sender?.tab?.url || sender?.url || ''
}

export function validateChild(nodes, node, address, site) {
  const next = route(address)
  const from = route(node?.source)
  if (!next?.id || next.isWorkspace || next.site !== site) throw Error('请提供有效的官方会话链接')
  if (site === 'Gemini' && from?.site === site && !sameGeminiAccount(next.home, from.home))
    throw Error('Google 账号路径已变化，请检查账号')
  if (from && !from.isWorkspace && from.site === next.site && from.id === next.id)
    throw Error('该会话已在树中，请选择独立的新会话')
  if (node?.url && sameConversationTarget(node.url, next.url)) return next.url
  if (nodes.some(n => [n.url, n.source].some(link => {
    const r = route(link)
    return r?.site === next.site && !r.isWorkspace && r.id === next.id
  }))) throw Error('该会话已在树中，请选择独立的新会话')
  return next.url
}

export function branch(nodes, capture, id = crypto.randomUUID()) {
  const src = route(capture.source)
  const quote = stripZeroWidth(capture.quote || '').trim()
  if (!src?.id) throw Error('无法识别会话地址')
  if (!quote || quote.length > 12000) throw Error('选段长度异常')
  const question = typeof capture.question === 'string' ? stripZeroWidth(capture.question).trim().slice(0, 8000) : ''
  const titleBase = (question || quote).replace(/\s+/g, ' ').slice(0, 40)
  const parent = nodes.find(n => n.url && sameConversationTarget(n.url, src.url))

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
    canNativeFork: capture.canNativeFork !== false,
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

export const TAONEX_SWARM_ORIGIN = ['https:', '', 'hk.app.taonex.cloud'].join('/')

export function taonexBrief(n) {
  if (!n) return ''
  const title = (n.title || n.question || '方案落地').replace(/\s+/g, ' ').trim()
  const note = (n.note || '').trim()
  if (note) {
    return [
      `请按以下已敲定的方案拆解并行 Swarm 任务落地执行：\n\n## ${title}`,
      note,
      n.question?.trim() ? `补充上下文：${n.question.trim()}` : ''
    ].filter(Boolean).join('\n\n')
  }
  return [
    `请按以下讨论要点拆解并行 Swarm 任务落地执行：\n\n## ${title}`,
    n.question?.trim() ? `核心要求：\n${n.question.trim()}` : '',
    n.quote?.trim() ? `参考方案选段：\n${n.quote.trim()}` : '',
    n.context?.trim() ? `补充资料：\n${n.context.trim()}` : ''
  ].filter(Boolean).join('\n\n')
}
