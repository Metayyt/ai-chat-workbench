import {
  route, flatten, merge, compose, markdown, packet,
  normalizeSettings, DEFAULT_SETTINGS, formatBranchChatTitle, cleanParentTitle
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

function renderNotebooksUI() {
  const selectEl = $('quickSwitch')
  const grid = $('emptyNbList')
  selectEl.replaceChildren()
  grid.replaceChildren()

  const parsed = route(currentEmbedUrl)
  const activeNbId = parsed?.notebookId || ''

  // Build compact quick-switcher options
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
function navigateEmbedFrame(url, forceReload = false) {
  const frame = $('embedFrame')
  clearTimeout(navBounceTimer)
  const attrSrc = frame.getAttribute('src') || ''
  if (!forceReload && (frame.src === url || attrSrc === url)) return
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
  $('embedTitle').textContent = customTitle || conciseEmbedLabel(n, url)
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
  // Auto-open disclosure only for brand-new drafts without conclusion yet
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
      const isNewSeq = Boolean(ev.forceReload) && (typeof ev.seq !== 'number' || ev.seq !== lastEmbedSeq)
      if (typeof ev.seq === 'number') lastEmbedSeq = ev.seq
      const alreadyRunningSameNode = !isNewSeq && activeEmbedNodeId && activeEmbedNodeId === ev.nodeId && !$('embedFrame').hidden
      if (!alreadyRunningSameNode) {
        showEmbed(ev.url, ev.nodeId, true, '', isNewSeq)
      } else {
        currentEmbedUrl = ev.url
        const n = nodes.find(x => x.id === ev.nodeId) || current()
        $('embedTitle').textContent = conciseEmbedLabel(n, ev.url)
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
