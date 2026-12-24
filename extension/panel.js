import {
  route, flatten, merge, compose, markdown, packet,
  normalizeSettings, DEFAULT_SETTINGS, formatBranchChatTitle
} from './core.js'

const $ = id => document.getElementById(id)
const {local, session} = chrome.storage
const windowId = (await chrome.windows.getCurrent()).id
const key = 'focus:' + windowId
let nodes = [], library = [], notebooks = [], settings = {...DEFAULT_SETTINGS}, stats = {approvedCount: 0}, selected, timer
let activeBranchTabs = {}
let activeTab = 'tree'
let activeEmbedNodeId = ''
let currentEmbedUrl = ''
let lastEmbedSeq = -1

const current = () => nodes.find(x => x.id === selected)
const fields = ['title', 'question', 'context', 'note', 'project']

function toast(text) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => { $('toast').hidden = true }, 3500)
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
  $('lib').hidden = which !== 'lib'
  $('settingsPane').hidden = which !== 'set'
  $('treeTab').ariaPressed = String(which === 'tree')
  $('chatTab').ariaPressed = String(isChat)
  $('libTab').ariaPressed = String(which === 'lib')
  $('setTab').ariaPressed = String(which === 'set')
  if (isChat && !notebooks.length) {
    discoverNotebooksFromTabs(false).catch(() => {})
  }
}

function element(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}

function nodeBadgeText(n) {
  if (n.status === 'answering') return '回答中…'
  if (n.status === 'done' || n.note?.trim()) return '已回答 ✓'
  if (n.url) return route(n.url)?.notebookId ? 'Notebook' : (route(n.url)?.site || '已关联')
  return '草稿'
}

function updateChatNamePreview(n) {
  if (!n) return
  const preview = formatBranchChatTitle(n, settings.branchPrefix)
  $('chatNamePreview').hidden = !settings.autoRenameBranch
  $('chatNamePreview').textContent = '会话名标识：' + preview
}

function renderNotebooksUI() {
  const strip = $('notebookPills')
  const grid = $('emptyNbList')
  strip.replaceChildren()
  grid.replaceChildren()
  const activeNbId = route(currentEmbedUrl)?.notebookId || ''

  for (const nb of notebooks) {
    const label = '📓 ' + (nb.title || 'Notebook')
    const chip = element('button', label)
    chip.className = 'nbChip' + (nb.id === activeNbId ? ' active' : '')
    chip.title = '在侧边页面打开 Notebook：' + nb.title
    chip.onclick = () => openDirectNotebook(nb.url, nb.title)
    strip.append(chip)

    const cardBtn = element('button', label)
    cardBtn.className = 'nbChip'
    cardBtn.onclick = () => openDirectNotebook(nb.url, nb.title)
    grid.append(cardBtn)
  }

  if (!notebooks.length) {
    const hint = element('span', '点右侧「↻ 同步」自动读取左侧 Gemini 的 Notebook')
    hint.style.fontSize = '11.5px'
    hint.style.color = '#6b7e75'
    strip.append(hint)
  }

  const parsed = route(currentEmbedUrl)
  if (parsed?.notebookId) {
    $('toggleNbSurface').hidden = false
    const isLm = parsed.kind === 'notebooklm'
    $('toggleNbSurface').textContent = isLm ? '⇄ Gemini 对话' : '⇄ 资料引用视图'
  } else {
    $('toggleNbSurface').hidden = true
  }
}

async function openDirectNotebook(url, title = '') {
  const ev = await send('openDirectEmbed', {url, title})
  if (typeof ev?.seq === 'number') lastEmbedSeq = ev.seq
  showEmbed(ev.url, '', true, title ? '📓 ' + title + ' · 侧边对话' : '', true)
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
  const permNames = {
    always: '⚡ 全权限自动放行',
    once: '⚡ 单次自动放行',
    off: '手动确认权限'
  }
  $('permBadge').textContent = permNames[settings.permissionPolicy] || permNames.always
  $('permBadge').className = 'pill ' + (settings.permissionPolicy === 'off' ? 'off' : 'ok')
  $('approveStat').textContent = '已放行 ' + (Number(stats.approvedCount) || 0) + ' 次'

  $('openMode').value = settings.openMode
  $('backgroundTab').checked = Boolean(settings.backgroundTab)
  $('autoSubmit').checked = Boolean(settings.autoSubmit)
  $('autoCloseTab').checked = Boolean(settings.autoCloseTab)
  $('autoRenameBranch').checked = Boolean(settings.autoRenameBranch)
  if (document.activeElement !== $('branchPrefix')) $('branchPrefix').value = settings.branchPrefix || '分支'
  $('foldSidebarBranches').checked = Boolean(settings.foldSidebarBranches)
  $('permissionPolicy').value = settings.permissionPolicy

  const targetLabel = settings.openMode === 'embed' ? '右侧边栏' : settings.openMode === 'popup' ? '侧窗' : 'Chrome 分页'
  $('native').textContent = settings.autoSubmit
    ? `在${targetLabel}创建分支并自动回答`
    : `在${targetLabel}创建 Gemini 原生分支`
  if (current()) {
    updateChatNamePreview(current())
    status(current())
  }
}

let navBounceTimer = null
function navigateEmbedFrame(url, forceReload = false) {
  const frame = $('embedFrame')
  clearTimeout(navBounceTimer)
  const attrSrc = frame.getAttribute('src') || ''
  if (!forceReload && (frame.src === url || attrSrc === url)) return
  // If iframe previously started at `url` and then navigated internally via SPA pushState
  // (e.g. to a child branch or Notebook), outer `frame.src` still equals `url`!
  // Bouncing through about:blank forces Chromium to navigate cleanly to `url`.
  if (forceReload && (frame.src === url || attrSrc === url)) {
    frame.src = 'about:blank'
    navBounceTimer = setTimeout(() => { frame.src = url }, 20)
  } else {
    frame.src = url
  }
}

function showEmbed(url, nodeId = '', focusView = true, customTitle = '', forceReload = false) {
  if (!url) return
  currentEmbedUrl = url
  activeEmbedNodeId = nodeId || ''
  const n = activeEmbedNodeId ? nodes.find(x => x.id === activeEmbedNodeId) : null
  const parsed = route(url)
  const matchedNb = parsed?.notebookId ? notebooks.find(x => x.id === parsed.notebookId) : null
  const label = customTitle ||
    (n ? formatBranchChatTitle(n, settings.branchPrefix) : '') ||
    (matchedNb ? `📓 ${matchedNb.title} · 侧边对话` : 'Gemini 侧边对话')
  $('embedTitle').textContent = label
  $('embedEmpty').hidden = true
  $('embedFrame').hidden = false
  $('liveDot').hidden = false
  navigateEmbedFrame(url, forceReload)
  renderNotebooksUI()
  if (focusView) switchTab('chat')
}

function hideEmbed() {
  activeEmbedNodeId = ''
  currentEmbedUrl = ''
  clearTimeout(navBounceTimer)
  $('embedFrame').src = 'about:blank'
  $('embedFrame').hidden = true
  $('embedEmpty').hidden = false
  $('embedTitle').textContent = '当前尚无活动侧边对话'
  $('liveDot').hidden = true
  renderNotebooksUI()
  if (activeTab === 'chat') switchTab('tree')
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
    const icon = n.notebookUrl ? '📓' : (depth ? '└' : '⑂')
    b.append(element('i', icon), element('span', n.title), element('small', nodeBadgeText(n)))
    b.onclick = () => select(n.id)
    box.append(b)
  }
  if (q && !box.children.length) box.append(element('p', '没有匹配的分支'))
  const projNames = [...new Set([...nodes.map(n => n.project), ...notebooks.map(nb => nb.title)].filter(Boolean))]
  $('projects').replaceChildren(...projNames.map(s => element('option', s)))
}

function status(n) {
  const from = route(n.source)
  const hasNb = Boolean(n.notebookUrl || from?.notebookUrl)
  $('launch').hidden = !!n.url
  $('native').hidden = Boolean(from?.isWorkspace) || !n.anchor || n.role !== 'answer'
  $('notebookLaunch').hidden = !hasNb
  if (hasNb) {
    const nbName = n.notebookTitle || notebooks.find(x => x.url === (n.notebookUrl || from?.notebookUrl))?.title || 'Notebook'
    $('notebookLaunch').textContent = `📓 在 ${nbName.slice(0, 14)} 新对话中回答`
  }
  $('resumeBar').hidden = !n.url
  const targetLabel = settings.openMode === 'embed' ? '在侧边页面打开分支' : '恢复 ' + (route(n.url)?.site || '') + ' 分支 ↗'
  $('resume').textContent = targetLabel
  $('liveTabActions').hidden = !activeBranchTabs[n.id]
  $('materialsTitle').textContent = '补充资料' + (n.context ? ' · ' + n.context.length + ' 字符' : '')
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
  const badgePrefix = (n.notebookUrl || srcRoute?.notebookId)
    ? 'Notebook' + (n.notebookTitle ? ' · ' + n.notebookTitle.slice(0, 10) : '')
    : (srcRoute?.site || 'Gemini')
  $('site').textContent = badgePrefix + ' / ' + (n.role === 'answer' ? '回答' : '提问')
  $('quote').textContent = n.quote
  $('url').value = ''
  $('saved').textContent = n.status === 'answering' ? '侧边回答中…' : '已保存'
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
    const add = element('button', prompt ? '加入追问' : '加入补充资料')
    const del = element('button', '删除')
    add.onclick = async () => {
      if (!current()) return toast('请先创建一个分支')
      const name = prompt ? 'question' : 'context'
      const field = $(name)
      const value = [field.value, item.text].filter(Boolean).join('\n\n')
      if (value.length > field.maxLength) return toast('已超出长度限制')
      field.value = value
      await save(name)
      switchTab('tree')
      if (!prompt) $('materials').open = true
      field.focus()
    }
    del.onclick = () => {
      if (confirm('从资料库删除此条目？')) send('remove', {id: item.id}).catch(e => toast(e.message))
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
on('libTab', () => switchTab('lib'))
on('setTab', () => switchTab('set'))
on('backTree', () => switchTab('tree'))
on('goSideChat', async () => {
  switchTab('chat')
  const res = await discoverNotebooksFromTabs(true).catch(() => null)
  if (!currentEmbedUrl && res?.activeNotebook?.url) {
    await openDirectNotebook(res.activeNotebook.url, res.activeNotebook.title)
  }
})

on('openBlankEmbed', () => openDirectNotebook('https://gemini.google.com/app', '新空白会话'))
on('refreshNotebooks', async () => {
  const res = await discoverNotebooksFromTabs(true)
  const count = res?.notebooks?.length || 0
  toast(count ? `已同步 ${count} 个 Notebook` : '未检测到已打开的 Gemini 标签页或 Notebook')
})
on('openDirectNb', async () => {
  const raw = $('directNbUrl').value.trim()
  if (!raw) return toast('请粘贴 Gemini 或 Notebook 链接')
  await openDirectNotebook(raw)
  $('directNbUrl').value = ''
})
on('toggleNbSurface', async () => {
  const parsed = route(currentEmbedUrl)
  if (!parsed?.notebookId) return
  const nextUrl = parsed.kind === 'notebooklm' ? parsed.notebookUrl : parsed.notebookLmUrl
  const matchedNb = notebooks.find(x => x.id === parsed.notebookId)
  await openDirectNotebook(nextUrl, matchedNb?.title || '')
})

$('modeBadge').onclick = async () => {
  const nextMode = settings.openMode === 'embed' ? 'tab' : 'embed'
  await updateSetting({openMode: nextMode})
  toast(nextMode === 'embed' ? '已切换为：直接在右侧边栏页面回答' : '已切换为：在 Chrome 新标签页回答')
}
$('permBadge').onclick = async () => {
  const nextPolicy = settings.permissionPolicy === 'off' ? 'always' : 'off'
  await updateSetting({permissionPolicy: nextPolicy})
  toast(nextPolicy === 'always' ? '已开启默认全权限自动放行' : '已切换为手动确认权限')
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
  toast(got ? '已提取最新回答到结论并关闭分支分页' : '已关闭分支分页')
})
on('justClose', async () => {
  await send('closeBranchTab')
  await refreshTrackedTabs()
  toast('已关闭分支分页')
})

on('handoff', async () => {
  await navigator.clipboard.writeText(compose(current()))
  await send('open', {mode: 'handoff'})
  toast('已复制追问并在新分页打开 ChatGPT')
})
on('link', () => send('link', {url: $('url').value.trim()}))
on('star', async () => { await send('add', {text: current().quote, kind: 'clip'}); toast('已加入资料库') })
on('copy', async () => { await navigator.clipboard.writeText(compose(current())); toast('追问已复制') })
on('merge', async () => {
  if (!current().note.trim()) return toast('请先填写或等待分支结论')
  await navigator.clipboard.writeText(merge(current()))
  await send('open', {mode: 'parent'})
  toast('结论已复制并切回原会话')
})
on('delete', async () => {
  if (confirm('删除本地记录和草稿？官方会话会保留。')) await send('delete')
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
  if (!/\.(txt|md)$/i.test(file.name) || file.size > 96000) return toast('请选择小于 96 KB 的 TXT 或 Markdown 文件')
  const text = await file.text()
  if (text.length > 24000) return toast('请截取不超过 24000 字符的资料')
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
      const isNewSeq = Boolean(ev.forceReload) && (typeof ev.seq !== 'number' || ev.seq !== lastEmbedSeq)
      if (typeof ev.seq === 'number') lastEmbedSeq = ev.seq
      const alreadyRunningSameNode = !isNewSeq && activeEmbedNodeId && activeEmbedNodeId === ev.nodeId && !$('embedFrame').hidden
      if (!alreadyRunningSameNode) {
        showEmbed(ev.url, ev.nodeId, true, '', isNewSeq)
      } else {
        currentEmbedUrl = ev.url
        const n = nodes.find(x => x.id === ev.nodeId) || current()
        if (n) $('embedTitle').textContent = formatBranchChatTitle(n, settings.branchPrefix)
        renderNotebooksUI()
        if (activeTab !== 'chat') switchTab('chat')
      }
    } else if (changes.embedView && !changes.embedView.newValue) {
      $('liveDot').hidden = true
    }
    if (Object.keys(changes).some(k => k.startsWith('branchTab:'))) {
      await refreshTrackedTabs()
    }
  }
  if (area === 'local') {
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
        $('saved').textContent = current().status === 'answering' ? '侧边回答中…' : '已保存'
        updateChatNamePreview(current())
        list()
        status(current())
      }
      if (activeEmbedNodeId) {
        const en = nodes.find(x => x.id === activeEmbedNodeId)
        if (en) $('embedTitle').textContent = formatBranchChatTitle(en, settings.branchPrefix)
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
const initData = await local.get(['nodes', 'library'])
nodes = initData.nodes || []
library = initData.library || []
await refreshTrackedTabs()
renderSettingsUI()
renderNotebooksUI()
select((await session.get(key))[key])
const initialEmbed = (await session.get('embedView')).embedView
if (initialEmbed?.url && settings.openMode === 'embed') {
  if (typeof initialEmbed.seq === 'number') lastEmbedSeq = initialEmbed.seq
  showEmbed(initialEmbed.url, initialEmbed.nodeId, true, '', false)
}
discoverNotebooksFromTabs(false).catch(() => {})
renderLibrary()
