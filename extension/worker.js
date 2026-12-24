import {
  route, pageUrl, validateChild, branch, compose, normalizeSettings,
  formatBranchChatTitle, cleanParentTitle, sameGeminiAccount
} from './core.js'

const {local, session} = chrome.storage
const panel = chrome.runtime.getURL('panel.html')
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true})
const ready = local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'})

if (chrome.declarativeNetRequest?.updateSessionRules) {
  chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          {header: 'x-frame-options', operation: 'remove'},
          {header: 'content-security-policy', operation: 'remove'},
          {header: 'frame-options', operation: 'remove'}
        ]
      },
      condition: {
        requestDomains: ['gemini.google.com', 'notebook.google.com', 'notebooklm.google.com'],
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ['sub_frame']
      }
    }]
  }).catch(() => {})
}

const migrated = ready.then(async () => {
  const {settings, settingsVersion = 0} = await local.get(['settings', 'settingsVersion'])
  if (settingsVersion < 3) {
    const cur = settings && typeof settings === 'object' ? settings : {}
    const nextMode = cur.openMode === 'popup' ? 'popup' : 'embed'
    await local.set({
      settings: normalizeSettings({...cur, openMode: nextMode}),
      settingsVersion: 3
    })
  }
}).catch(() => {})

export async function reinjectOpenGeminiTabs() {
  if (!chrome.scripting?.executeScript || !chrome.tabs?.query) return
  const tabs = await chrome.tabs.query({
    url: ['https://gemini.google.com/*', 'https://notebook.google.com/*', 'https://notebooklm.google.com/*']
  }).catch(() => [])
  for (const t of tabs) {
    if (typeof t?.id === 'number') {
      chrome.scripting.executeScript({
        target: {tabId: t.id, allFrames: true},
        files: ['gemini.js']
      }).catch(() => {})
    }
  }
}
reinjectOpenGeminiTabs()
chrome.runtime.onInstalled?.addListener(() => { reinjectOpenGeminiTabs() })

const tabJobKey = tabId => 'job:' + tabId
const embedJobKey = 'job:embed'
const ownerKey = tabId => 'owner:' + tabId
const parentTabKey = tabId => 'parentTab:' + tabId
const branchTabKey = nodeId => 'branchTab:' + nodeId

chrome.tabs.onRemoved.addListener(async id => {
  const all = await session.get(null)
  const removeKeys = [tabJobKey(id), ownerKey(id), parentTabKey(id)]
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('branchTab:') && v === id) removeKeys.push(k)
  }
  await session.remove(removeKeys)
})

function isFallbackNbTitle(t) {
  return !t || /^Notebook\s+[0-9a-f_-]{3,12}$/i.test(t) || /^Conversation\s+with\s+Gemini$/i.test(t)
}

function mergeNotebooks(existing = [], incoming = []) {
  // Process existing first to keep known good titles, then upgrade from incoming without losing real names
  const byId = new Map()
  for (const item of existing) {
    const r = route(item?.url || '')
    if (!r?.notebookUrl || !r?.notebookId) continue
    const cleanTitle = cleanParentTitle(item?.title || '') || `Notebook ${r.notebookId.slice(0, 6)}`
    byId.set(r.notebookId, {
      id: r.notebookId,
      title: cleanTitle,
      url: r.notebookUrl,
      notebookLmUrl: r.notebookLmUrl,
      updatedAt: item?.updatedAt || Date.now()
    })
  }
  for (const item of incoming) {
    const r = route(item?.url || '')
    if (!r?.notebookUrl || !r?.notebookId) continue
    const cleanTitle = cleanParentTitle(item?.title || '')
    const prev = byId.get(r.notebookId)
    if (!prev) {
      byId.set(r.notebookId, {
        id: r.notebookId,
        title: cleanTitle || `Notebook ${r.notebookId.slice(0, 6)}`,
        url: r.notebookUrl,
        notebookLmUrl: r.notebookLmUrl,
        updatedAt: Date.now()
      })
    } else if (cleanTitle && !isFallbackNbTitle(cleanTitle)) {
      // Only overwrite an existing title when incoming cleanTitle is a real non-fallback name
      prev.title = cleanTitle
      prev.url = r.notebookUrl
      prev.updatedAt = Date.now()
    }
  }
  return [...byId.values()].slice(0, 40)
}

async function getSettingsAndStats() {
  await migrated
  const {settings, stats, notebooks = []} = await local.get(['settings', 'stats', 'notebooks'])
  // Self-heal any previously cached "Conversation with Gemini" Notebook title
  const cleanedNb = mergeNotebooks(Array.isArray(notebooks) ? notebooks : [], [])
  return {
    settings: normalizeSettings(settings),
    stats: stats && typeof stats === 'object' ? stats : {approvedCount: 0, lastLabel: '', lastAt: 0},
    notebooks: cleanedNb
  }
}

async function focusExistingTab(windowId, canonicalUrl) {
  if (!windowId || !canonicalUrl || !chrome.tabs?.query) return false
  const tabs = await chrome.tabs.query({windowId})
  const hit = tabs.find(t => route(t.url)?.url === canonicalUrl)
  if (!hit?.id) return false
  await chrome.tabs.update(hit.id, {active: true})
  return true
}

async function openPopup(targetUrl, windowId, job) {
  const base = await chrome.windows.get(windowId)
  const width = Math.min(560, base.width)
  const options = {type: 'popup', url: 'about:blank', width, height: base.height}
  let win
  try {
    win = await chrome.windows.create({...options, left: base.left + base.width - width, top: base.top})
  } catch (error) {
    if (!/bounds/i.test(error.message)) throw error
    win = await chrome.windows.create(options)
  }
  const tabId = win.tabs[0].id
  await session.set({[ownerKey(tabId)]: windowId})
  if (job) {
    await session.set({
      [tabJobKey(tabId)]: {...job, phase: 'init', expires: Date.now() + 600000},
      [branchTabKey(job.id)]: tabId
    })
  }
  await chrome.tabs.update(tabId, {url: targetUrl})
  return {opened: 'popup', tabId}
}

async function openInWindowTab(targetUrl, windowId, job, cfg, originTabId = null) {
  let originTab = null
  if (originTabId) originTab = await chrome.tabs.get(originTabId).catch(() => null)
  if (!originTab && windowId && chrome.tabs?.query) {
    const activeTabs = await chrome.tabs.query({windowId, active: true})
    originTab = activeTabs[0] || null
  }
  const createOpts = {
    url: 'about:blank',
    active: job ? !cfg.backgroundTab : true
  }
  if (windowId) createOpts.windowId = windowId
  if (typeof originTab?.index === 'number') createOpts.index = originTab.index + 1
  if (typeof originTab?.id === 'number') createOpts.openerTabId = originTab.id

  const created = await chrome.tabs.create(createOpts)
  const tabId = created.id
  const state = {}
  if (windowId) state[ownerKey(tabId)] = windowId
  if (typeof originTab?.id === 'number') state[parentTabKey(tabId)] = originTab.id
  if (job) {
    state[tabJobKey(tabId)] = {...job, phase: 'init', expires: Date.now() + 600000}
    state[branchTabKey(job.id)] = tabId
  }
  await session.set(state)
  await chrome.tabs.update(tabId, {url: targetUrl})
  return {opened: 'tab', tabId}
}

let launchSeq = 0
async function openSurface(url, windowId, job, cfg, originTabId = null, resumeId = '', forceEmbedReload = false) {
  const target = route(url)
  if (!target) throw Error('不允许访问此地址')

  if (cfg.openMode === 'embed' && target.site === 'Gemini') {
    const seq = ++launchSeq
    const state = {
      embedView: {
        url: target.url,
        nodeId: job?.id || resumeId || '',
        ts: Date.now(),
        seq,
        ...(forceEmbedReload ? {forceReload: true} : {})
      }
    }
    if (job) state[embedJobKey] = {...job, seq, phase: 'init', expires: Date.now() + 600000}
    else await session.remove(embedJobKey)
    await session.set(state)
    if (windowId) chrome.sidePanel.open({windowId}).catch(() => {})
    return {opened: 'embed', embedUrl: target.url, nodeId: job?.id || resumeId || ''}
  }

  if (cfg.openMode === 'popup') return openPopup(target.url, windowId, job)
  if (!job && await focusExistingTab(windowId, target.url)) return {opened: 'tab', reused: true}
  return openInWindowTab(target.url, windowId, job, cfg, originTabId)
}

function resolveNotebookUrlForNode(n) {
  const nb = route(n?.notebookUrl || '')
  if (nb?.notebookUrl) return nb.notebookUrl
  const from = route(n?.source || '')
  return from?.notebookUrl || ''
}

async function launchBranchNode(n, requestedMode, windowId, cfg, originTabId = null) {
  const from = route(n.source)
  if (n.url) throw Error('此分支已关联，请恢复会话')
  const nbUrl = resolveNotebookUrlForNode(n)

  let effectiveMode = requestedMode
  let start = ''

  if (requestedMode === 'notebook') {
    if (!nbUrl) throw Error('未检测到关联的 Notebook 地址')
    effectiveMode = 'notebook'
    start = nbUrl
  } else if (requestedMode === 'native') {
    if (from?.isWorkspace) {
      if (nbUrl) {
        effectiveMode = 'notebook'
        start = nbUrl
      } else if (from.gemUrl) {
        effectiveMode = 'fresh'
        start = from.gemUrl
      } else {
        effectiveMode = 'fresh'
        start = from.home
      }
    } else {
      if (!n.anchor || n.role !== 'answer' || from?.site !== 'Gemini') {
        throw Error('此节点仅支持选段追问')
      }
      effectiveMode = 'native'
      start = n.source
    }
  } else {
    if (nbUrl) {
      effectiveMode = 'notebook'
      start = nbUrl
    } else if (from?.gemUrl) {
      effectiveMode = 'fresh'
      start = from.gemUrl
    } else {
      effectiveMode = 'fresh'
      start = from?.site === 'Gemini' ? from.home : 'https://gemini.google.com/app'
    }
  }

  const job = {
    mode: effectiveMode,
    targetUrl: start,
    id: n.id,
    autoSubmit: Boolean(cfg.autoSubmit),
    autoClose: Boolean(cfg.autoCloseTab && cfg.openMode !== 'embed')
  }
  return openSurface(start, windowId, job, cfg, originTabId, n.id, true)
}

async function closeTrackedTab(tabId) {
  if (typeof tabId !== 'number') return false
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  const parentId = (await session.get(parentTabKey(tabId)))[parentTabKey(tabId)]
  if (tab?.active && typeof parentId === 'number') {
    await chrome.tabs.update(parentId, {active: true}).catch(() => {})
  }
  await chrome.tabs.remove(tabId).catch(() => {})
  return true
}

function appendNote(existing, answer) {
  const clean = typeof answer === 'string' ? answer.trim() : ''
  if (!clean) return existing || ''
  const cur = (existing || '').trim()
  if (!cur) return clean.slice(0, 24000)
  if (cur.includes(clean.slice(0, Math.min(120, clean.length)))) return cur
  return (cur + '\n\n' + clean).slice(0, 24000)
}

async function handle(m, sender) {
  await ready
  await migrated
  const [{nodes = [], library = []}, {settings: cfg, stats, notebooks}] = await Promise.all([
    local.get(['nodes', 'library']),
    getSettingsAndStats()
  ])

  const isSubFrame = typeof sender?.frameId === 'number' && sender.frameId > 0
  const liveUrl = (isSubFrame || m?.inPanelEmbed) && m?.href && route(m.href)?.site === 'Gemini'
    ? m.href
    : (pageUrl(sender) || m?.href || '')
  const src = route(liveUrl)
  const tab = sender.tab
  const isEmbedGemini = src?.site === 'Gemini' && (
    Boolean(m?.inPanelEmbed) ||
    (isSubFrame && (!tab || tab.id < 0 || tab.url === panel))
  )
  const isTopGemini = !isEmbedGemini && src?.site === 'Gemini' && Boolean(tab) && (sender.frameId === 0 || sender.frameId === undefined)

  if (isTopGemini || isEmbedGemini) {
    if (m.type === 'embedUrlSync' && isEmbedGemini) {
      const cur = (await session.get('embedView')).embedView
      if (cur && cur.url !== src.url) {
        await session.set({embedView: {...cur, url: src.url, forceReload: false, ts: Date.now()}})
      }
      return true
    }
    if (m.type === 'syncNotebooks') {
      if (Array.isArray(m.notebooks) && m.notebooks.length) {
        const merged = mergeNotebooks(notebooks, m.notebooks)
        if (JSON.stringify(merged) !== JSON.stringify(notebooks)) {
          await local.set({notebooks: merged})
        }
        return merged
      }
      return notebooks
    }
    if (m.type === 'getSettings') {
      const branchSummaries = nodes
        .filter(x => x.url && !route(x.url)?.isWorkspace)
        .map(x => ({
          id: x.id,
          url: x.url,
          chatId: route(x.url)?.id || '',
          chatTitle: x.chatTitle || formatBranchChatTitle(x, cfg.branchPrefix),
          renamed: Boolean(x.renamed),
          status: x.status || 'linked'
        }))
      return {settings: cfg, stats, branches: branchSummaries, notebooks}
    }
    if (m.type === 'markRenamed') {
      const target = nodes.find(x => x.id === m.id || (m.url && route(x.url)?.id === route(m.url)?.id))
      if (target && !target.renamed) {
        target.renamed = true
        await local.set({nodes})
      }
      return true
    }
    if (m.type === 'approved') {
      const nextStats = {
        approvedCount: (Number(stats.approvedCount) || 0) + 1,
        lastLabel: String(m.label || '允许').slice(0, 40),
        lastAt: Date.now()
      }
      await local.set({stats: nextStats})
      return nextStats
    }
    if (m.type === 'capture') {
      const captureSource = isEmbedGemini ? liveUrl : (pageUrl(sender) || liveUrl)
      let mergedNb = notebooks
      if (m.notebookUrl && route(m.notebookUrl)?.notebookUrl) {
        mergedNb = mergeNotebooks(notebooks, [{url: m.notebookUrl, title: m.notebookTitle || ''}])
        if (JSON.stringify(mergedNb) !== JSON.stringify(notebooks)) {
          await local.set({notebooks: mergedNb})
        }
      }
      const matchedStoredNb = m.notebookUrl ? mergedNb.find(nb => nb.id === route(m.notebookUrl)?.notebookId) : null
      const resolvedNbTitle = cleanParentTitle(m.notebookTitle || '') || matchedStoredNb?.title || ''
      const n = branch(nodes, {...m, notebookTitle: resolvedNbTitle, source: captureSource, branchPrefix: cfg.branchPrefix})
      const nextNodes = [n, ...nodes]
      await local.set({nodes: nextNodes})
      const owner = tab?.id && tab.id >= 0
        ? ((await session.get(ownerKey(tab.id)))[ownerKey(tab.id)] ?? tab.windowId)
        : (await chrome.windows.getLastFocused().catch(() => ({id: null}))).id
      if (owner) await session.set({['focus:' + owner]: n.id})
      if (m.launch) {
        let launchMode = 'fresh'
        if (m.useNotebook && resolveNotebookUrlForNode(n)) {
          launchMode = 'notebook'
        } else if (route(n.source)?.isWorkspace && resolveNotebookUrlForNode(n)) {
          launchMode = 'notebook'
        } else if (n.anchor && n.role === 'answer') {
          launchMode = 'native'
        }
        const launched = await launchBranchNode(n, launchMode, owner, cfg, isTopGemini ? tab.id : null)
        return {id: n.id, ...launched}
      }
      return {id: n.id}
    }

    const slotKey = isEmbedGemini ? embedJobKey : tabJobKey(tab.id)
    const job = (await session.get(slotKey))[slotKey]
    if (!job || Date.now() > job.expires) return null
    const n = nodes.find(x => x.id === job.id)
    if (!n || (route(n.source)?.site === 'Gemini' && !sameGeminiAccount(route(n.source).home, src.home))) return null

    if (m.type === 'hello') {
      const chatTitle = n.chatTitle || formatBranchChatTitle(n, cfg.branchPrefix)
      const payload = {
        id: n.id,
        seq: job.seq || 0,
        source: n.source,
        notebookUrl: resolveNotebookUrlForNode(n),
        notebookTitle: n.notebookTitle || '',
        quote: n.quote,
        anchor: n.anchor,
        turnIndex: typeof n.turnIndex === 'number' ? n.turnIndex : -1,
        draft: compose(n),
        chatTitle,
        autoRename: Boolean(cfg.autoRenameBranch),
        autoSubmit: Boolean(job.autoSubmit),
        autoClose: Boolean(job.autoClose && !isEmbedGemini),
        isEmbed: isEmbedGemini,
        settings: cfg
      }
      if (job.phase === 'init') {
        if (job.mode === 'native') {
          const expectedSrc = route(n.source)
          if (src.id !== expectedSrc?.id || src.kind !== expectedSrc?.kind) return null
          await session.set({[slotKey]: {...job, phase: 'forking'}})
          return {...payload, mode: 'native'}
        }
        if (job.mode === 'notebook') {
          const expectedNbId = route(job.targetUrl || resolveNotebookUrlForNode(n))?.notebookId
          if (!src.notebookId || (expectedNbId && src.notebookId !== expectedNbId)) return null
          n.status = job.autoSubmit ? 'answering' : n.status
          await local.set({nodes})
          await session.set({[slotKey]: {...job, phase: 'answering'}})
          return {...payload, mode: 'notebook'}
        }
        if (job.mode === 'fresh' && src.id && !src.isWorkspace) return null
        await session.set({[slotKey]: {...job, phase: 'forking'}})
        return {...payload, mode: job.mode}
      }
      if (job.phase === 'forking' && job.mode === 'native' && src.id && !src.isWorkspace && src.id !== route(n.source)?.id && !n.url) {
        n.url = validateChild(nodes, n, src.url, 'Gemini')
        n.chatTitle = chatTitle
        n.status = job.autoSubmit ? 'answering' : 'linked'
        await local.set({nodes})
        await session.set({[slotKey]: {...job, phase: 'answering'}})
        return {...payload, mode: 'bound'}
      }
      return null
    }

    if (m.type === 'bind' && (job.phase === 'forking' || job.phase === 'answering')) {
      const rawActual = isEmbedGemini ? (m.url || liveUrl) : (await chrome.tabs.get(tab.id)).url
      const actual = route(rawActual)
      if (!actual?.id || actual.isWorkspace || actual.id !== route(m.url)?.id || !sameGeminiAccount(actual.home, src.home)) {
        throw Error('会话地址未确认，请稍后再试')
      }
      if (!n.url) n.url = validateChild(nodes, n, actual.url, 'Gemini')
      n.chatTitle = n.chatTitle || formatBranchChatTitle(n, cfg.branchPrefix)
      n.status = job.autoSubmit ? 'answering' : 'linked'
      await local.set({nodes})
      const nextState = {[slotKey]: {...job, phase: 'answering'}}
      if (isEmbedGemini) nextState.embedView = {url: actual.url, nodeId: n.id, ts: Date.now()}
      else nextState[branchTabKey(n.id)] = tab.id
      await session.set(nextState)
      return true
    }

    if (m.type === 'complete') {
      if (typeof m.answer === 'string' && m.answer.trim()) {
        n.note = appendNote(n.note, m.answer)
      }
      if (!n.url && src?.id) {
        if (!src.isWorkspace && src.id !== route(n.source)?.id) {
          try { n.url = validateChild(nodes, n, src.url, 'Gemini') } catch {}
        } else if (src.isWorkspace) {
          n.url = src.url
        }
      }
      n.chatTitle = n.chatTitle || formatBranchChatTitle(n, cfg.branchPrefix)
      if (m.renamed) n.renamed = true
      n.status = 'done'
      await local.set({nodes})
      await session.remove(slotKey)
      if (m.closeTab && !isEmbedGemini && tab?.id) {
        await session.remove(branchTabKey(n.id))
        await closeTrackedTab(tab.id)
      }
      return true
    }

    if (m.type === 'fallback' && (job.mode === 'native' || job.mode === 'notebook')) {
      const nbUrl = resolveNotebookUrlForNode(n)
      const from = route(n.source)
      const targetUrl = (job.mode === 'native' && nbUrl)
        ? nbUrl
        : (from?.gemUrl || src.home)
      const nextMode = (job.mode === 'native' && nbUrl) ? 'notebook' : 'fresh'
      const seq = ++launchSeq
      await session.set({[slotKey]: {...job, mode: nextMode, targetUrl, seq, phase: 'init'}})
      if (isEmbedGemini) {
        await session.set({embedView: {url: targetUrl, nodeId: n.id, seq, ts: Date.now(), forceReload: true}})
      } else {
        await chrome.tabs.update(tab.id, {url: targetUrl})
      }
      return true
    }

    if (m.type === 'cancel') {
      await session.remove(slotKey)
      if (m.closeTab && !isEmbedGemini && tab?.id) {
        await session.remove(branchTabKey(n.id))
        await closeTrackedTab(tab.id)
      }
      return true
    }
    return null
  }

  if (sender.url !== panel) throw Error('请求来源无效')
  if (m.type === 'getSettings') return {settings: cfg, stats, notebooks}
  if (m.type === 'setSettings') {
    const next = normalizeSettings({...cfg, ...(m.settings || {})})
    await local.set({settings: next, settingsVersion: 3})
    return next
  }
  if (m.type === 'openDirectEmbed') {
    const target = route(m.url || 'https://gemini.google.com/app')
    if (!target || target.site !== 'Gemini') throw Error('请输入有效的 Gemini 或 Notebook 链接')
    if (target.notebookUrl && m.title) {
      const merged = mergeNotebooks(notebooks, [{url: target.notebookUrl, title: m.title}])
      await local.set({notebooks: merged})
    }
    await session.remove(embedJobKey)
    const seq = ++launchSeq
    const embedView = {url: target.url, nodeId: m.nodeId || '', seq, ts: Date.now(), forceReload: true}
    await session.set({embedView})
    return embedView
  }
  if (m.type === 'discoverNotebooks') {
    if (!chrome.tabs?.query) return {notebooks, activeNotebook: null}
    const gTabs = await chrome.tabs.query({
      url: ['https://gemini.google.com/*', 'https://notebook.google.com/*', 'https://notebooklm.google.com/*']
    }).catch(() => [])
    let merged = notebooks
    let activeNotebook = null
    for (const t of gTabs) {
      if (typeof t?.id !== 'number') continue
      const resp = await chrome.tabs.sendMessage(t.id, {type: 'scanNotebooks', expand: Boolean(m.expand)}).catch(() => null)
      if (Array.isArray(resp?.notebooks) && resp.notebooks.length) {
        merged = mergeNotebooks(merged, resp.notebooks)
      }
      if (!activeNotebook && resp?.activeNotebook && (t.active || gTabs.length === 1)) {
        activeNotebook = resp.activeNotebook
      }
    }
    if (JSON.stringify(merged) !== JSON.stringify(notebooks)) {
      await local.set({notebooks: merged})
    }
    return {notebooks: merged, activeNotebook}
  }
  if (m.type === 'closeEmbed') {
    await session.remove([embedJobKey, 'embedView'])
    return true
  }
  if (m.type === 'add') {
    if (!m.text?.trim() || m.text.length > 24000) throw Error('资料长度须在 1–24000 字符以内')
    return local.set({library: [{id: crypto.randomUUID(), text: m.text.trim(), kind: m.kind}, ...library]})
  }
  if (m.type === 'remove') return local.set({library: library.filter(x => x.id !== m.id)})
  if (m.type === 'manual') {
    const fresh = branch(nodes, {source: m.source, quote: m.quote, question: m.question, branchPrefix: cfg.branchPrefix})
    await local.set({nodes: [fresh, ...nodes]})
    return fresh.id
  }

  const n = nodes.find(x => x.id === m.id)
  if (!n) throw Error('找不到分支')
  switch (m.type) {
    case 'save':
      for (const [key, limit] of Object.entries({title: 100, project: 60, question: 8000, note: 24000, context: 48000})) {
        if (typeof m.fields[key] === 'string') n[key] = m.fields[key].slice(0, limit)
      }
      n.title = n.title.trim() || (n.question || n.quote).replace(/\s+/g, ' ').slice(0, 40)
      if (!n.renamed) n.chatTitle = formatBranchChatTitle(n, cfg.branchPrefix)
      return local.set({nodes})
    case 'delete': {
      if (nodes.some(x => x.parent === n.id)) throw Error('请先删除下级分支')
      const trackedId = (await session.get(branchTabKey(n.id)))[branchTabKey(n.id)]
      if (typeof trackedId === 'number') await session.remove([branchTabKey(n.id), tabJobKey(trackedId)])
      return local.set({nodes: nodes.filter(x => x !== n)})
    }
    case 'link':
      if (n.url) throw Error('已经关联会话')
      n.url = validateChild(nodes, n, m.url, route(m.url)?.site)
      n.chatTitle = n.chatTitle || formatBranchChatTitle(n, cfg.branchPrefix)
      n.status = 'linked'
      return local.set({nodes})
    case 'closeBranchTab': {
      const trackedId = (await session.get(branchTabKey(n.id)))[branchTabKey(n.id)]
      await session.remove(branchTabKey(n.id))
      if (typeof trackedId === 'number') {
        await session.remove(tabJobKey(trackedId))
        return closeTrackedTab(trackedId)
      }
      return false
    }
    case 'pullAndClose': {
      const trackedId = (await session.get(branchTabKey(n.id)))[branchTabKey(n.id)]
      if (typeof trackedId !== 'number') throw Error('该分支分页已关闭')
      const resp = await chrome.tabs.sendMessage(trackedId, {type: 'harvest'}).catch(() => null)
      if (resp?.answer) {
        n.note = appendNote(n.note, resp.answer)
        n.status = 'done'
        await local.set({nodes})
      }
      await session.remove([branchTabKey(n.id), tabJobKey(trackedId)])
      await closeTrackedTab(trackedId)
      return Boolean(resp?.answer)
    }
    case 'open': {
      const from = route(n.source)
      if (m.mode === 'parent') {
        if (await focusExistingTab(m.windowId, from.url)) return {reused: true}
        return chrome.tabs.create({windowId: m.windowId, url: from.url, active: true}).then(() => ({opened: 'tab'}))
      }
      if (m.mode === 'resume' && n.url) {
        const resumeCfg = m.forceTab ? {...cfg, openMode: 'tab'} : cfg
        return openSurface(n.url, m.windowId, null, resumeCfg, null, n.id, true)
      }
      if (n.url) throw Error('此分支已关联，请恢复会话')
      if (m.mode === 'handoff') {
        return chrome.tabs.create({windowId: m.windowId, url: 'https://chatgpt.com/', active: true}).then(() => ({opened: 'tab'}))
      }
      if (['fresh', 'native', 'notebook'].includes(m.mode)) {
        return launchBranchNode(n, m.mode, m.windowId, cfg)
      }
    }
  }
  throw Error('操作无效')
}

let cachedOpenMode = 'embed'
migrated.then(() => local.get('settings')).then(({settings}) => {
  cachedOpenMode = normalizeSettings(settings).openMode
}).catch(() => {})
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.settings?.newValue) {
    cachedOpenMode = normalizeSettings(changes.settings.newValue).openMode
  }
})

let queue = Promise.resolve()
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'capture' && sender.tab && sender.tab.id >= 0 && (!m.launch || cachedOpenMode === 'embed')) {
    chrome.sidePanel.open({windowId: sender.tab.windowId}).catch(() => {})
  }
  queue = queue.then(() => handle(m, sender)).then(value => reply({value}), e => reply({error: e.message}))
  return true
})
