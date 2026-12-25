import {
  route, flatten, merge, compose, markdown, packet,
  normalizeSettings, DEFAULT_SETTINGS, formatBranchChatTitle, cleanParentTitle,
  parseDurationMs, AGENT_SCHEDULE_PROTOCOL_HINT, TAONEX_SWARM_ORIGIN, taonexBrief,
  sameConversationTarget
} from './core.js'

const $ = id => document.getElementById(id)
const {local, session} = chrome.storage
const windowId = (await chrome.windows.getCurrent()).id
const key = 'focus:' + windowId
let nodes = [], library = [], notebooks = [], schedules = [], settings = {...DEFAULT_SETTINGS}, stats = {approvedCount: 0}, selected, timer
let activeBranchTabs = {}
let activeTab = 'tree'
let activeEmbedNodeId = ''
let currentEmbedUrl = ''
let liveFrameUrl = ''
let lastEmbedSeq = -1
let boundConvTitle = ''
let reuseWatchdog = null

const current = () => nodes.find(x => x.id === selected)
const fields = ['title', 'question', 'context', 'note', 'project']

function toast(text) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => { $('toast').hidden = true }, 2800)
}

async function send(type, props = {}) {
  const r = await chrome.runtime.sendMessage({type, id: selected, windowId, ...props})
  if (r.error) throw Error(r.error)
  return r.value
}

function on(id, callback) {
  $(id).onclick = async () => {
    $(id).disabled = true
    try { await callback() } catch (e) { toast(e.message) }
    finally { $(id).disabled = false }
  }
}

function switchTab(which) {
  activeTab = which
  const isChat = which === 'chat'
  $('mainWrap').hidden = isChat
  $('embedBox').classList.toggle('offscreen', !isChat)
  $('tree').hidden = which !== 'tree'
  $('schedPane').hidden = which !== 'sched'
  $('lib').hidden = which !== 'lib'
  $('settingsPane').hidden = which !== 'set'
  $('treeTab').ariaPressed = String(which === 'tree')
  $('chatTab').ariaPressed = String(isChat)
  $('schedTab').ariaPressed = String(which === 'sched')
  $('libTab').ariaPressed = String(which === 'lib')
  $('setTab').ariaPressed = String(which === 'set')
  if (isChat && !notebooks.length) {
    discoverNotebooksFromTabs(false).catch(() => {})
  }
  if (which === 'sched') {
    refreshActiveConversationBinding(false).catch(() => {})
    renderSchedulesUI()
  }
}

function element(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}

function nodeBadgeText(n) {
  if (n.status === 'answering') return '生成中'
  if (n.status === 'done' || n.note?.trim()) return '完成'
  if (n.url) return '已关联'
  return '草稿'
}

function conciseEmbedLabel(n, url) {
  if (n) {
    const topic = (n.question || n.title || '').replace(/\s+/g, ' ').trim()
    if (topic) return topic.slice(0, 36)
  }
  const parsed = route(url || '')
  if (parsed?.notebookId) {
    const nb = notebooks.find(x => x.id === parsed.notebookId)
    const name = cleanParentTitle(nb?.title || '')
    return name || 'Notebook'
  }
  return url ? '侧边对话' : '未开启会话'
}

function updateChatNamePreview(n) {
  if (!n) return
  const preview = formatBranchChatTitle(n, settings.branchPrefix)
  $('chatNamePreview').hidden = !settings.autoRenameBranch
  $('chatNamePreview').textContent = '重命名为 ' + preview
}

// ============================================================================
// Scheduled Tasks UI & Live Countdown
// ============================================================================
function formatCountdown(nextRunAt, status) {
  if (status === 'running') return '⚡ 正在定位并注入唤起…'
  if (status === 'paused') return '已暂停'
  if (status === 'done') return '已完成 ✓'
  if (status === 'cancelled') return '已取消'
  const diff = Math.max(0, Number(nextRunAt || 0) - Date.now())
  const sec = Math.ceil(diff / 1000)
  if (sec <= 0) return '即将唤起…'
  if (sec < 60) return `${sec} 秒后唤起`
  const min = Math.floor(sec / 60)
  const remSec = sec % 60
  if (min < 60) return `${min} 分 ${String(remSec).padStart(2, '0')} 秒后`
  const hr = Math.floor(min / 60)
  return `${hr} 小时 ${min % 60} 分后`
}

async function refreshActiveConversationBinding(announce = false) {
  const active = await send('getActiveConversation').catch(() => null)
  if (active?.url && route(active.url)?.id) {
    $('schedTargetUrl').value = active.url
    boundConvTitle = active.title || '当前 Gemini 对话'
    $('schedBoundBadge').textContent = `已绑定对话：${boundConvTitle}`
    if (announce) toast(`已绑定「${boundConvTitle}」`)
    return
  }
  if (currentEmbedUrl && route(currentEmbedUrl)?.id) {
    $('schedTargetUrl').value = currentEmbedUrl
    boundConvTitle = $('embedTitle').textContent || '当前侧边对话'
    $('schedBoundBadge').textContent = `已绑定侧边对话：${boundConvTitle}`
    return
  }
  if (!$('schedTargetUrl').value) {
    $('schedBoundBadge').textContent = '请先打开一个具体的 Gemini 对话（或粘贴会话链接）'
  }
}

function renderSchedulesUI() {
  const activeCount = schedules.filter(s => s.status === 'scheduled' || s.status === 'running').length
  $('schedCount').hidden = activeCount === 0
  $('schedCount').textContent = String(activeCount)

  const box = $('schedList')
  box.replaceChildren()
  $('schedEmpty').hidden = schedules.length > 0

  for (const s of schedules) {
    const item = element('article', '')
    item.className = 'schedItem'
    item.dataset.scheduleId = s.id

    const head = element('div', '')
    head.className = 'schedHead'

    const badge = element('span', s.origin === 'agent' ? '🤖 Gemini 自设' : '⏰ 定时唤起')
    badge.className = 'schedBadge' + (s.origin === 'agent' ? ' agent' : '') + ((s.status === 'done' || s.status === 'cancelled') ? ' done' : '')

    const runMeta = element('span', s.maxRuns > 1 ? `进度 ${s.runCount || 0}/${s.maxRuns}` : (s.runCount ? '已执行 1/1' : '单次'))
    runMeta.style.cssText = 'font-size:11px;color:#64748b'

    const cd = element('span', formatCountdown(s.nextRunAt, s.status))
    cd.className = 'schedCountdown'
    cd.dataset.nextRunAt = String(s.nextRunAt || 0)
    cd.dataset.status = s.status

    head.append(badge, runMeta, cd)

    const chatLine = element('div', `绑定对话：${s.chatTitle || 'Gemini 对话'} (${s.targetId || ''})`)
    chatLine.className = 'schedChatLink'

    const body = element('div', s.prompt)
    body.className = 'schedPromptPreview'

    const actions = element('div', '')
    actions.className = 'schedActions'

    const fireNowBtn = element('button', '⚡ 立即唤起')
    fireNowBtn.onclick = async () => {
      fireNowBtn.disabled = true
      try {
        await send('triggerScheduleNow', {scheduleId: s.id})
        toast('已立即定位对话并触发注入唤起')
      } catch (e) { toast(e.message) }
      finally { fireNowBtn.disabled = false }
    }

    const focusBtn = element('button', '定位对话 ↗')
    focusBtn.onclick = async () => {
      const res = await send('focusScheduleConversation', {scheduleId: s.id})
      if (res?.embedUrl) showEmbed(res.embedUrl, '', true, s.chatTitle || '', false)
    }

    actions.append(fireNowBtn, focusBtn)

    if (s.status === 'scheduled' || s.status === 'paused' || s.status === 'running') {
      const pauseBtn = element('button', s.status === 'paused' ? '恢复' : '暂停')
      pauseBtn.onclick = async () => {
        await send('toggleSchedulePause', {scheduleId: s.id})
      }
      actions.append(pauseBtn)
    }

    const delBtn = element('button', '删除')
    delBtn.className = 'ghostBtn danger'
    delBtn.style.marginLeft = 'auto'
    delBtn.onclick = async () => {
      await send('deleteSchedule', {scheduleId: s.id})
    }
    actions.append(delBtn)

    item.append(head, chatLine, body, actions)
    box.append(item)
  }
}

setInterval(() => {
  if (activeTab !== 'sched') return
  for (const el of document.querySelectorAll('.schedCountdown')) {
    el.textContent = formatCountdown(Number(el.dataset.nextRunAt || 0), el.dataset.status || '')
  }
}, 1000)

for (const btn of document.querySelectorAll('#delayPresets button')) {
  btn.onclick = () => {
    $('schedDelay').value = btn.dataset.delay
    for (const b of document.querySelectorAll('#delayPresets button')) {
      b.classList.toggle('activeChip', b === btn)
    }
  }
}

on('bindActiveConv', () => refreshActiveConversationBinding(true))
on('injectAgentProto', async () => {
  await send('injectProtocolToActive', {text: AGENT_SCHEDULE_PROTOCOL_HINT, autoSend: false})
  toast('已注入协议到 Gemini 输入框，直接输入你的定时要求发送即可')
})
on('copyAgentProto', async () => {
  await navigator.clipboard.writeText(AGENT_SCHEDULE_PROTOCOL_HINT)
  toast('已复制 Agent 定时自唤起协议')
})
on('createScheduleBtn', async () => {
  let targetUrl = $('schedTargetUrl').value.trim()
  if (!targetUrl) {
    await refreshActiveConversationBinding(false)
    targetUrl = $('schedTargetUrl').value.trim()
  }
  const delayMs = parseDurationMs($('schedDelay').value.trim())
  if (!delayMs) throw Error('请输入有效的延迟时间（例如 10s、3m、1h）')
  const maxRuns = Number($('schedRepeatMode').value) || 1
  const prompt = $('schedPrompt').value.trim()
  if (!prompt) throw Error('请输入到点要自动发送给该对话的任务内容')

  await send('createSchedule', {
    spec: {
      targetUrl,
      chatTitle: boundConvTitle,
      delayMs,
      intervalMs: maxRuns > 1 ? Math.max(5000, delayMs) : 0,
      maxRuns,
      prompt
    }
  })
  $('schedPrompt').value = ''
  toast('定时任务已创建，到点将自动定位该对话并注入唤起')
})

function renderNotebooksUI() {
  const selectEl = $('quickSwitch')
  const grid = $('emptyNbList')
  selectEl.replaceChildren()
  grid.replaceChildren()

  const parsed = route(currentEmbedUrl)
  const activeNbId = parsed?.notebookId || ''

  const optCurrent = element('option', currentEmbedUrl ? (activeNbId ? '当前 Notebook' : '⑂ 当前分支') : '选择会话…')
  optCurrent.value = '__current__'
  selectEl.append(optCurrent)

  const validNbs = notebooks.filter(nb => nb?.id && nb?.url)
  for (const nb of validNbs) {
    const displayTitle = cleanParentTitle(nb.title) || `Notebook ${nb.id.slice(0, 6)}`
    const opt = element('option', '📓 ' + displayTitle)
    opt.value = 'nb:' + nb.url
    if (nb.id === activeNbId) opt.selected = true
    selectEl.append(opt)

    const chip = element('button', '📓 ' + displayTitle)
    chip.className = 'nbChip'
    chip.onclick = () => openDirectNotebook(nb.url, displayTitle)
    grid.append(chip)
  }

  const optBlank = element('option', '＋ 新建空白对话')
  optBlank.value = '__blank__'
  const optSync = element('option', '↻ 同步 Notebook 列表')
  optSync.value = '__sync__'
  selectEl.append(optBlank, optSync)

  if (!activeNbId) selectEl.value = '__current__'

  if (parsed?.notebookId) {
    $('toggleNbSurface').hidden = false
    $('toggleNbSurface').textContent = parsed.kind === 'notebooklm' ? 'Gemini 视图' : '资料视图'
  } else {
    $('toggleNbSurface').hidden = true
  }
}

$('quickSwitch').onchange = async () => {
  const val = $('quickSwitch').value
  if (val === '__current__') return
  if (val === '__blank__') {
    await openDirectNotebook('https://gemini.google.com/app', '新空白对话')
    return
  }
  if (val === '__sync__') {
    $('quickSwitch').value = '__current__'
    const res = await discoverNotebooksFromTabs(true)
    const count = res?.notebooks?.length || 0
    toast(count ? `已同步 ${count} 个 Notebook` : '未检测到已打开的 Gemini 页面')
    return
  }
  if (val.startsWith('nb:')) {
    const url = val.slice(3)
    const nb = notebooks.find(x => x.url === url)
    await openDirectNotebook(url, cleanParentTitle(nb?.title || ''))
  }
}

async function openDirectNotebook(url, title = '') {
  const ev = await send('openDirectEmbed', {url, title})
  if (typeof ev?.seq === 'number') lastEmbedSeq = ev.seq
  showEmbed(ev.url, '', true, title || '', true)
}

async function discoverNotebooksFromTabs(expand = false) {
  const res = await send('discoverNotebooks', {expand})
  if (Array.isArray(res?.notebooks)) {
    notebooks = res.notebooks
    renderNotebooksUI()
  }
  return res
}

function renderSettingsUI() {
  const modeNames = {embed: '侧边页面', tab: 'Chrome 分页', popup: '独立侧窗'}
  $('modeBadge').textContent = modeNames[settings.openMode] || '侧边页面'
  const count = Number(stats.approvedCount) || 0
  if (settings.permissionPolicy === 'off') {
    $('permBadge').textContent = '手动权限'
    $('permBadge').className = 'permPill off'
  } else {
    $('permBadge').textContent = count > 0 ? `⚡ 自动 · ${count}` : '⚡ 自动'
    $('permBadge').className = 'permPill ok'
  }
  $('approveStat').textContent = '已放行 ' + count + ' 次'
  $('statLine').textContent = `累计自动放行 ${count} 次权限确认弹窗`

  $('openMode').value = settings.openMode
  $('backgroundTab').checked = Boolean(settings.backgroundTab)
  $('autoSubmit').checked = Boolean(settings.autoSubmit)
  $('autoCloseTab').checked = Boolean(settings.autoCloseTab)
  $('autoRenameBranch').checked = Boolean(settings.autoRenameBranch)
  if (document.activeElement !== $('branchPrefix')) $('branchPrefix').value = settings.branchPrefix || '分支'
  $('foldSidebarBranches').checked = Boolean(settings.foldSidebarBranches)
  $('permissionPolicy').value = settings.permissionPolicy

  const targetLabel = settings.openMode === 'embed' ? '侧栏' : settings.openMode === 'popup' ? '侧窗' : '新分页'
  $('native').textContent = `在${targetLabel}创建分支并回答`
  if (current()) {
    updateChatNamePreview(current())
    status(current())
  }
}

let navBounceTimer = null
function hasActiveEmbedDocument() {
  const frame = $('embedFrame')
  const attrSrc = frame.getAttribute('src') || ''
  return !frame.hidden && Boolean(attrSrc && attrSrc !== 'about:blank' && /^https:\/\//.test(attrSrc))
}

function navigateEmbedFrame(url, forceReload = false) {
  const frame = $('embedFrame')
  clearTimeout(navBounceTimer)
  clearTimeout(reuseWatchdog)
  const attrSrc = frame.getAttribute('src') || ''
  const alreadyShowingSame = hasActiveEmbedDocument() && (
    liveFrameUrl === url ||
    (liveFrameUrl && sameConversationTarget(liveFrameUrl, url)) ||
    frame.src === url ||
    attrSrc === url
  )
  if (!forceReload && alreadyShowingSame) return

  liveFrameUrl = url
  if (forceReload && (frame.src === url || attrSrc === url)) {
    frame.src = 'about:blank'
    navBounceTimer = setTimeout(() => { frame.src = url }, 16)
  } else {
    frame.src = url
  }
}

function showEmbed(url, nodeId = '', focusView = true, customTitle = '', forceReload = false, reuseLiveFrame = false) {
  if (!url) return
  currentEmbedUrl = url
  activeEmbedNodeId = nodeId || ''
  const n = activeEmbedNodeId ? nodes.find(x => x.id === activeEmbedNodeId) : null
  $('embedTitle').textContent = customTitle || conciseEmbedLabel(n, url)
  $('embedEmpty').hidden = true
  $('embedFrame').hidden = false
  $('liveDot').hidden = false

  if (reuseLiveFrame && hasActiveEmbedDocument()) {
    // Frame is already live on this exact conversation! Wake gemini.js directly via verified extension-origin postMessage
    // (since chrome.storage.session has TRUSTED_CONTEXTS accessLevel and does not fire onChanged in content scripts).
    const pingEmbed = () => {
      try {
        const targetOrigin = new URL(url).origin
        $('embedFrame').contentWindow?.postMessage({source: 'acw-panel', type: 'ACW_EMBED_WAKE', nodeId}, targetOrigin)
      } catch {}
    }
    pingEmbed()
    setTimeout(pingEmbed, 65)
    clearTimeout(reuseWatchdog)
    reuseWatchdog = setTimeout(async () => {
      const job = (await session.get('job:embed'))['job:embed']
      if (job && job.id === nodeId && !job.claimedByInstance && !job.boundInstance) {
        navigateEmbedFrame(url, true)
      }
    }, 1600)
  } else {
    navigateEmbedFrame(url, forceReload)
  }

  renderNotebooksUI()
  if (focusView) switchTab('chat')
}

function hideEmbed() {
  activeEmbedNodeId = ''
  currentEmbedUrl = ''
  liveFrameUrl = ''
  clearTimeout(navBounceTimer)
  clearTimeout(reuseWatchdog)
  $('embedFrame').src = 'about:blank'
  $('embedFrame').hidden = true
  $('embedEmpty').hidden = false
  $('embedTitle').textContent = '未开启会话'
  $('liveDot').hidden = true
  renderNotebooksUI()
  send('closeEmbed').catch(() => {})
}

async function refreshTrackedTabs() {
  const all = await session.get(null)
  const map = {}
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('branchTab:') && typeof v === 'number') {
      map[k.slice('branchTab:'.length)] = v
    }
  }
  activeBranchTabs = map
  if (current()) status(current())
}

function list() {
  const box = $('list')
  box.replaceChildren()
  $('empty').hidden = !!nodes.length
  $('export').hidden = !nodes.length
  const q = $('search').value.toLowerCase().trim()
  for (const {item: n, depth} of flatten(nodes)) {
    if (![n.quote, n.chatTitle, n.notebookTitle, ...fields.map(f => n[f])].join(' ').toLowerCase().includes(q)) continue
    const b = element('button', '')
    b.style.paddingLeft = (10 + Math.min(depth, 6) * 14) + 'px'
    b.setAttribute('aria-current', n.id === selected)
    const icon = depth ? '└' : '⑂'
    b.append(element('i', icon), element('span', n.title), element('small', nodeBadgeText(n)))
    b.onclick = () => select(n.id)
    box.append(b)
  }
  if (q && !box.children.length) box.append(element('p', '没有匹配的分支'))
  const projNames = [...new Set([...nodes.map(n => n.project), ...notebooks.map(nb => cleanParentTitle(nb.title))].filter(Boolean))]
  $('projects').replaceChildren(...projNames.map(s => element('option', s)))
}

function status(n) {
  const from = route(n.source)
  const hasNb = Boolean(n.notebookUrl || from?.notebookUrl)
  $('launch').hidden = !!n.url
  $('native').hidden = Boolean(from?.isWorkspace) || !n.anchor || n.role !== 'answer'
  $('notebookLaunch').hidden = !hasNb
  if (hasNb) {
    const nbName = cleanParentTitle(n.notebookTitle || notebooks.find(x => x.url === (n.notebookUrl || from?.notebookUrl))?.title || '') || 'Notebook'
    $('notebookLaunch').textContent = `${nbName.slice(0, 10)} 新对话`
  }
  $('resumeBar').hidden = !n.url
  $('resume').textContent = settings.openMode === 'embed' ? '在侧栏继续对话' : '打开分支 ↗'
  $('liveTabActions').hidden = !activeBranchTabs[n.id]
  $('materialsTitle').textContent = '补充资料' + (n.context ? ` (${n.context.length})` : '')
  $('contextFold').open = !n.url && !n.note?.trim()
}

function select(id) {
  selected = id
  if (!current()) selected = nodes[0]?.id
  const n = current()
  $('detail').hidden = !n
  list()
  if (!n) return
  session.set({[key]: selected})
  for (const f of fields) {
    if (document.activeElement !== $(f)) $(f).value = n[f] || ''
  }
  const srcRoute = route(n.source)
  const nbLabel = cleanParentTitle(n.notebookTitle || '')
  const badgePrefix = (n.notebookUrl || srcRoute?.notebookId)
    ? (nbLabel ? nbLabel.slice(0, 12) : 'Notebook')
    : (srcRoute?.site || 'Gemini')
  $('site').textContent = badgePrefix
  $('quote').textContent = n.quote
  $('url').value = ''
  $('saved').textContent = n.status === 'answering' ? '生成中…' : '已保存'
  $('materials').open = !!n.context
  updateChatNamePreview(n)
  status(n)
  $('list').querySelector('[aria-current=true]')?.scrollIntoView({block: 'nearest'})
}

let revision = 0
async function save(f) {
  const value = $(f).value
  const rev = ++revision
  $('saved').textContent = '保存中'
  try {
    await send('save', {fields: {[f]: value}})
    if (current()) updateChatNamePreview(current())
    if (rev === revision) $('saved').textContent = '已保存'
  } catch (e) {
    $('saved').textContent = '保存失败'
    toast(e.message)
  }
}
for (const f of fields) $(f).oninput = () => save(f)

function download(name, text) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function renderLibrary() {
  $('library').replaceChildren()
  for (const item of library) {
    const card = element('article', '')
    const prompt = item.kind === 'prompt'
    const add = element('button', prompt ? '填入追问' : '填入补充资料')
    const del = element('button', '删除')
    add.onclick = async () => {
      if (!current()) return toast('请先选择一个分支')
      const name = prompt ? 'question' : 'context'
      const field = $(name)
      const value = [field.value, item.text].filter(Boolean).join('\n\n')
      if (value.length > field.maxLength) return toast('超出长度限制')
      field.value = value
      await save(name)
      switchTab('tree')
      $('contextFold').open = true
      if (!prompt) $('materials').open = true
      field.focus()
    }
    del.onclick = () => {
      if (confirm('删除此条目？')) send('remove', {id: item.id}).catch(e => toast(e.message))
    }
    card.append(element('b', prompt ? '提示词' : '资料'), element('p', item.text), add, del)
    $('library').append(card)
  }
}

async function updateSetting(patch) {
  settings = await send('setSettings', {settings: patch})
  renderSettingsUI()
}

on('treeTab', () => switchTab('tree'))
on('chatTab', () => switchTab('chat'))
on('schedTab', () => switchTab('sched'))
on('libTab', () => switchTab('lib'))
on('setTab', () => switchTab('set'))
on('goSideChat', async () => {
  switchTab('chat')
  const res = await discoverNotebooksFromTabs(true).catch(() => null)
  if (!currentEmbedUrl && res?.activeNotebook?.url) {
    await openDirectNotebook(res.activeNotebook.url, cleanParentTitle(res.activeNotebook.title))
  }
})

on('openBlankEmbed', () => openDirectNotebook('https://gemini.google.com/app', '空白对话'))
on('refreshNotebooks', async () => {
  const res = await discoverNotebooksFromTabs(true)
  const count = res?.notebooks?.length || 0
  toast(count ? `已同步 ${count} 个 Notebook` : '未检测到已打开的 Gemini 页面')
})
on('openDirectNb', async () => {
  const raw = $('directNbUrl').value.trim()
  if (!raw) return toast('请粘贴有效的链接')
  await openDirectNotebook(raw)
  $('directNbUrl').value = ''
})
on('toggleNbSurface', async () => {
  const parsed = route(currentEmbedUrl)
  if (!parsed?.notebookId) return
  const nextUrl = parsed.kind === 'notebooklm' ? parsed.notebookUrl : parsed.notebookLmUrl
  const matchedNb = notebooks.find(x => x.id === parsed.notebookId)
  await openDirectNotebook(nextUrl, cleanParentTitle(matchedNb?.title || ''))
})

$('permBadge').onclick = async () => {
  const nextPolicy = settings.permissionPolicy === 'off' ? 'always' : 'off'
  await updateSetting({permissionPolicy: nextPolicy})
  toast(nextPolicy === 'always' ? '已开启权限自动放行' : '已切换为手动确认权限')
}

$('openMode').onchange = () => updateSetting({openMode: $('openMode').value})
$('backgroundTab').onchange = () => updateSetting({backgroundTab: $('backgroundTab').checked})
$('autoSubmit').onchange = () => updateSetting({autoSubmit: $('autoSubmit').checked})
$('autoCloseTab').onchange = () => updateSetting({autoCloseTab: $('autoCloseTab').checked})
$('autoRenameBranch').onchange = () => updateSetting({autoRenameBranch: $('autoRenameBranch').checked})
$('branchPrefix').oninput = () => updateSetting({branchPrefix: $('branchPrefix').value})
$('foldSidebarBranches').onchange = () => updateSetting({foldSidebarBranches: $('foldSidebarBranches').checked})
$('permissionPolicy').onchange = () => updateSetting({permissionPolicy: $('permissionPolicy').value})

on('closeEmbed', () => hideEmbed())
on('popOutTab', async () => {
  const n = nodes.find(x => x.id === activeEmbedNodeId) || current()
  const fallbackUrl = currentEmbedUrl
  hideEmbed()
  if (n?.url) await send('open', {id: n.id, mode: 'resume', forceTab: true})
  else if (fallbackUrl) chrome.tabs.create({windowId, url: fallbackUrl, active: true})
})

on('new', () => { $('invalid').textContent = ''; $('manual').showModal() })
on('cancel', () => $('manual').close())
on('create', async () => {
  try {
    const id = await send('manual', {source: $('source').value, quote: $('passage').value})
    $('manual').close()
    $('source').value = $('passage').value = $('search').value = ''
    nodes = (await local.get('nodes')).nodes
    select(id)
  } catch (e) { $('invalid').textContent = e.message }
})

for (const [btnId, mode] of [['native', 'native'], ['notebookLaunch', 'notebook'], ['fresh', 'fresh'], ['resume', 'resume'], ['parent', 'parent']]) {
  on(btnId, async () => {
    const res = await send('open', {mode})
    if (res?.embedUrl) showEmbed(res.embedUrl, res.nodeId || selected, true, '', true)
  })
}

on('pullClose', async () => {
  const got = await send('pullAndClose')
  await refreshTrackedTabs()
  toast(got ? '已提取结论并关闭分页' : '已关闭分页')
})
on('justClose', async () => {
  await send('closeBranchTab')
  await refreshTrackedTabs()
  toast('已关闭分页')
})

async function dispatchCurrentNodeToTaonex() {
  const n = current()
  if (!n) return toast('请先选择一个分支')
  const text = taonexBrief(n)
  if (!text) return toast('暂无可派发的方案内容')
  try { await navigator.clipboard.writeText(text) } catch {}
  const res = await send('dispatchToTaonex', {
    title: n.title || 'Gemini 分支方案',
    text,
    url: n.url || n.source || ''
  }).catch(() => ({delivered: 'web'}))
  if (res?.delivered === 'companion') {
    toast('🚀 已送入道生 Companion 侧边栏（可在侧栏顶部切换至道生发送）')
    return
  }
  const snippet = text.slice(0, 1500)
  const targetUrl = `${TAONEX_SWARM_ORIGIN}/?swarm=1&prefill=${encodeURIComponent(snippet)}`
  const win = window.open(targetUrl, '_blank')
  if (win) {
    for (const delay of [700, 1600, 2900]) {
      setTimeout(() => {
        try { win.postMessage({type: 'TAONEX_PREFILL_COMPOSE', text}, TAONEX_SWARM_ORIGIN) } catch {}
      }, delay)
    }
  }
  toast('🚀 已打开道生 Swarm 工作台并预填完整方案')
}

on('toTaonex', dispatchCurrentNodeToTaonex)
on('handoffTaonex', dispatchCurrentNodeToTaonex)
on('handoff', async () => {
  await navigator.clipboard.writeText(compose(current()))
  await send('open', {mode: 'handoff'})
  toast('已复制追问并打开 ChatGPT')
})
on('link', () => send('link', {url: $('url').value.trim()}))
on('star', async () => { await send('add', {text: current().quote, kind: 'clip'}); toast('已收藏到资料库') })
on('copy', async () => { await navigator.clipboard.writeText(compose(current())); toast('已复制追问') })
on('merge', async () => {
  if (!current().note.trim()) return toast('暂无结论可复制')
  await navigator.clipboard.writeText(merge(current()))
  await send('open', {mode: 'parent'})
  toast('已复制结论并切回原对话')
})
on('delete', async () => {
  if (confirm('删除此本地分支记录？（云端官方对话不会删除）')) await send('delete')
})
on('export', () => download('workbench.md', markdown(nodes)))
on('packet', () => download('context.json', JSON.stringify(packet(current()), null, 2)))
for (const id of ['add', 'prompt']) on(id, async () => {
  await send('add', {text: $('clip').value, kind: id})
  $('clip').value = ''
})
on('import', () => $('file').click())
$('file').onchange = async () => {
  const file = $('file').files[0]
  $('file').value = ''
  if (!file) return
  if (!/\.(txt|md)$/i.test(file.name) || file.size > 96000) return toast('请选择小于 96 KB 的 TXT 或 MD 文件')
  const text = await file.text()
  if (text.length > 24000) return toast('内容请控制在 24000 字符以内')
  $('clip').value = text
}
$('search').oninput = list

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session') {
    if (changes[key]?.newValue && changes[key].newValue !== selected) {
      const id = changes[key].newValue
      nodes = (await local.get('nodes')).nodes || []
      $('search').value = ''
      select(id)
    }
    if (changes.embedView?.newValue?.url) {
      const ev = changes.embedView.newValue
      if (ev.windowId && windowId && ev.windowId !== windowId) return
      // Critical fix: internal SPA URL syncs (pushState after Branch in new chat / Notebook send)
      // must ONLY update UI state and NEVER reset frame.src!
      if (ev.internalSync && hasActiveEmbedDocument()) {
        currentEmbedUrl = ev.url
        liveFrameUrl = ev.url
        if (ev.nodeId) activeEmbedNodeId = ev.nodeId
        const n = nodes.find(x => x.id === activeEmbedNodeId) || current()
        $('embedTitle').textContent = conciseEmbedLabel(n, ev.url)
        renderNotebooksUI()
        return
      }
      const isNewSeq = typeof ev.seq === 'number' && ev.seq !== lastEmbedSeq
      if (typeof ev.seq === 'number') lastEmbedSeq = ev.seq
      if (ev.reuseLiveFrame && hasActiveEmbedDocument()) {
        showEmbed(ev.url, ev.nodeId, true, '', false, true)
        return
      }
      const shouldReload = Boolean(ev.forceReload && isNewSeq)
      const alreadyRunningSameNode = !shouldReload && activeEmbedNodeId && activeEmbedNodeId === ev.nodeId && hasActiveEmbedDocument()
      if (!alreadyRunningSameNode) {
        showEmbed(ev.url, ev.nodeId, true, '', shouldReload, false)
      } else {
        currentEmbedUrl = ev.url
        liveFrameUrl = ev.url
        const n = nodes.find(x => x.id === ev.nodeId) || current()
        $('embedTitle').textContent = conciseEmbedLabel(n, ev.url)
        renderNotebooksUI()
        if (activeTab !== 'chat') switchTab('chat')
      }
    } else if (changes.embedView && !changes.embedView.newValue) {
      $('liveDot').hidden = true
    }
    if (changes.wakeEmbed?.newValue && hasActiveEmbedDocument()) {
      try {
        const targetOrigin = new URL(currentEmbedUrl || changes.wakeEmbed.newValue.targetUrl).origin
        $('embedFrame').contentWindow?.postMessage({source: 'acw-panel', type: 'ACW_EMBED_WAKE'}, targetOrigin)
      } catch {}
    }
    if (Object.keys(changes).some(k => k.startsWith('branchTab:'))) {
      await refreshTrackedTabs()
    }
  }
  if (area === 'local') {
    if (changes.schedules) {
      schedules = changes.schedules.newValue || []
      renderSchedulesUI()
    }
    if (changes.notebooks) {
      notebooks = changes.notebooks.newValue || []
      renderNotebooksUI()
      list()
      if (current()) status(current())
    }
    if (changes.nodes) {
      nodes = changes.nodes.newValue || []
      if (!current()) select(nodes[0]?.id)
      else {
        if (document.activeElement !== $('note')) $('note').value = current().note || ''
        $('saved').textContent = current().status === 'answering' ? '生成中…' : '已保存'
        updateChatNamePreview(current())
        list()
        status(current())
      }
      if (activeEmbedNodeId) {
        const en = nodes.find(x => x.id === activeEmbedNodeId)
        if (en) $('embedTitle').textContent = conciseEmbedLabel(en, currentEmbedUrl)
      }
    }
    if (changes.library) {
      library = changes.library.newValue || []
      renderLibrary()
    }
    if (changes.settings) {
      settings = normalizeSettings(changes.settings.newValue)
      renderSettingsUI()
    }
    if (changes.stats) {
      stats = changes.stats.newValue || {approvedCount: 0}
      renderSettingsUI()
    }
  }
})

const started = await send('getSettings')
settings = normalizeSettings(started?.settings)
stats = started?.stats || {approvedCount: 0}
notebooks = Array.isArray(started?.notebooks) ? started.notebooks : []
schedules = Array.isArray(started?.schedules) ? started.schedules : []
const initData = await local.get(['nodes', 'library'])
nodes = initData.nodes || []
library = initData.library || []
await refreshTrackedTabs()
renderSettingsUI()
renderNotebooksUI()
renderSchedulesUI()
select((await session.get(key))[key])
const initialEmbed = (await session.get('embedView')).embedView
if (initialEmbed?.url && settings.openMode === 'embed') {
  if (typeof initialEmbed.seq === 'number') lastEmbedSeq = initialEmbed.seq
  showEmbed(initialEmbed.url, initialEmbed.nodeId, true, '', false, false)
}
discoverNotebooksFromTabs(false).catch(() => {})
renderLibrary()
