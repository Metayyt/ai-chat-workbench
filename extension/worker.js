import {
  route, pageUrl, validateChild, branch, compose, normalizeSettings,
  formatBranchChatTitle, cleanParentTitle, sameGeminiAccount,
  sameConversationTarget, createScheduleTask, formatWakePrompt,
  TAONEX_SWARM_ORIGIN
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

async function notifyGeminiTabsStateUpdated() {
  if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) return
  const tabs = await chrome.tabs.query({
    url: ['https://gemini.google.com/*', 'https://notebook.google.com/*', 'https://notebooklm.google.com/*']
  }).catch(() => [])
  for (const t of tabs) {
    if (typeof t?.id === 'number') {
      chrome.tabs.sendMessage(t.id, {type: 'acwStateUpdated'}).catch(() => {})
    }
  }
}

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
const wakeTabKey = tabId => 'wake:' + tabId
const wakeTargetKey = targetId => 'wakeTarget:' + targetId

chrome.tabs.onRemoved.addListener(async id => {
  const all = await session.get(null)
  const removeKeys = [tabJobKey(id), ownerKey(id), parentTabKey(id), wakeTabKey(id)]
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('branchTab:') && v === id) removeKeys.push(k)
  }
  await session.remove(removeKeys)
})

function isFallbackNbTitle(t) {
  return !t || /^Notebook\s+[0-9a-f_-]{3,12}$/i.test(t) || /^Conversation\s+with\s+Gemini$/i.test(t)
}

function mergeNotebooks(existing = [], incoming = []) {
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
      prev.title = cleanTitle
      prev.url = r.notebookUrl
      prev.updatedAt = Date.now()
    }
  }
  return [...byId.values()].slice(0, 40)
}

async function getSettingsAndStats() {
  await migrated
  const {settings, stats, notebooks = [], schedules = []} = await local.get(['settings', 'stats', 'notebooks', 'schedules'])
  const cleanedNb = mergeNotebooks(Array.isArray(notebooks) ? notebooks : [], [])
  return {
    settings: normalizeSettings(settings),
    stats: stats && typeof stats === 'object' ? stats : {approvedCount: 0, lastLabel: '', lastAt: 0},
    notebooks: cleanedNb,
    schedules: Array.isArray(schedules) ? schedules : []
  }
}

async function focusExistingTab(windowId, canonicalUrl) {
  if (!canonicalUrl || !chrome.tabs?.query) return false
  const queryOpts = windowId ? {windowId} : {}
  const tabs = await chrome.tabs.query(queryOpts).catch(() => [])
  const hit = tabs.find(t => t?.url && sameConversationTarget(t.url, canonicalUrl))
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
      [tabJobKey(tabId)]: {
        ...job,
        phase: 'init',
        draftSent: false,
        claimedByInstance: '',
        boundInstance: '',
        expires: Date.now() + 600000
      },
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
    state[tabJobKey(tabId)] = {
      ...job,
      phase: 'init',
      draftSent: false,
      claimedByInstance: '',
      boundInstance: '',
      expires: Date.now() + 600000
    }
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
    const curEmbed = (await session.get('embedView')).embedView
    // Fast-path: if #embedFrame is ALREADY live on the exact source conversation for a native fork,
    // fork in-place in 0ms without tearing down & re-downloading the 4MB Gemini SPA!
    const canReuseLiveEmbed = Boolean(
      job &&
      job.mode === 'native' &&
      curEmbed?.url &&
      sameConversationTarget(curEmbed.url, target.url)
    )
    const state = {
      embedView: {
        url: target.url,
        nodeId: job?.id || resumeId || '',
        windowId: windowId || null,
        ts: Date.now(),
        seq,
        reuseLiveFrame: canReuseLiveEmbed,
        forceReload: canReuseLiveEmbed ? false : Boolean(forceEmbedReload)
      }
    }
    if (job) {
      state[embedJobKey] = {
        ...job,
        seq,
        phase: 'init',
        draftSent: false,
        claimedByInstance: '',
        boundInstance: '',
        expires: Date.now() + 600000
      }
    } else {
      await session.remove(embedJobKey)
    }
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
    if (from?.isWorkspace || n.canNativeFork === false) {
      if (nbUrl) {
        effectiveMode = 'notebook'
        start = nbUrl
      } else if (from?.gemUrl) {
        effectiveMode = 'fresh'
        start = from.gemUrl
      } else {
        effectiveMode = 'fresh'
        start = from?.home || 'https://gemini.google.com/app'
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

// ============================================================================
// Scheduled Conversation Wake-Up Engine (chrome.alarms + sub-minute precision)
// ============================================================================
const NEXT_ALARM_NAME = 'acw-sched-next'
const WATCHDOG_ALARM_NAME = 'acw-sched-watchdog'
let precisionTimer = null

function clearPrecisionTimer() {
  if (precisionTimer) {
    clearTimeout(precisionTimer)
    precisionTimer = null
  }
}

async function syncScheduleAlarms() {
  await ready
  const {schedules = []} = await local.get('schedules')
  const list = Array.isArray(schedules) ? schedules : []
  const scheduled = list.filter(s => s && s.status === 'scheduled' && Number(s.nextRunAt) > 0)
  const activeAny = list.some(s => s && (s.status === 'scheduled' || s.status === 'running'))

  clearPrecisionTimer()

  if (!scheduled.length) {
    if (chrome.alarms) {
      await chrome.alarms.clear(NEXT_ALARM_NAME).catch(() => {})
      if (!activeAny) await chrome.alarms.clear(WATCHDOG_ALARM_NAME).catch(() => {})
    }
    return
  }

  const earliest = Math.min(...scheduled.map(s => Number(s.nextRunAt)))
  const now = Date.now()
  const delta = Math.max(0, earliest - now)

  if (delta <= 65000) {
    precisionTimer = setTimeout(() => {
      enqueueWork(() => processDueSchedules()).catch(() => {})
    }, delta)
  }

  if (chrome.alarms) {
    chrome.alarms.create(NEXT_ALARM_NAME, {when: Math.max(now + 500, earliest)})
    chrome.alarms.create(WATCHDOG_ALARM_NAME, {periodInMinutes: 1})
  }
}

async function deliverScheduleTask(taskId) {
  const {schedules = []} = await local.get('schedules')
  const list = Array.isArray(schedules) ? schedules : []
  const task = list.find(s => s.id === taskId)
  if (!task || task.status === 'cancelled' || task.status === 'done' || task.status === 'paused') {
    return null
  }

  const now = Date.now()
  if (task.status === 'running' && now - (task.lastTriggeredAt || 0) < 4000) {
    return {deliveredVia: 'already-running', task}
  }

  task.status = 'running'
  task.lastTriggeredAt = now
  await local.set({schedules: list})

  const ticket = {
    ticketId: `${task.id}:${now}`,
    taskId: task.id,
    targetUrl: task.targetUrl,
    targetId: task.targetId,
    chatTitle: task.chatTitle,
    prompt: formatWakePrompt(task),
    rawPrompt: task.prompt,
    runNumber: (task.runCount || 0) + 1,
    maxRuns: task.maxRuns,
    triggeredAt: now
  }

  const tKey = wakeTargetKey(task.targetId)

  if (task.surface === 'embed') {
    const curEmbed = (await session.get('embedView')).embedView
    const seq = ++launchSeq
    const sameAlready = Boolean(curEmbed?.url && sameConversationTarget(curEmbed.url, task.targetUrl))
    await session.set({
      wakeEmbed: ticket,
      [tKey]: ticket,
      embedView: {
        url: task.targetUrl,
        nodeId: curEmbed?.nodeId || '',
        seq,
        ts: now,
        forceReload: !sameAlready
      }
    })
    return {deliveredVia: 'embed', ticket}
  }

  const allTabs = chrome.tabs?.query ? await chrome.tabs.query({}).catch(() => []) : []
  const matchingTab = allTabs.find(t => t?.url && sameConversationTarget(t.url, task.targetUrl))

  if (matchingTab && typeof matchingTab.id === 'number') {
    await session.set({
      [wakeTabKey(matchingTab.id)]: ticket,
      [tKey]: ticket
    })
    if (!matchingTab.active || matchingTab.discarded) {
      await chrome.tabs.update(matchingTab.id, {active: true}).catch(() => {})
    }
    const direct = chrome.tabs.sendMessage
      ? await chrome.tabs.sendMessage(matchingTab.id, {type: 'executeWake', ticket}).catch(() => null)
      : null
    if (!direct?.accepted) {
      await chrome.tabs.update(matchingTab.id, {url: task.targetUrl, active: true}).catch(() => {})
    }
    return {deliveredVia: 'existing-tab', tabId: matchingTab.id, ticket}
  }

  const lastWin = chrome.windows?.getLastFocused
    ? await chrome.windows.getLastFocused().catch(() => null)
    : null
  const createOpts = {url: task.targetUrl, active: true}
  if (typeof lastWin?.id === 'number') createOpts.windowId = lastWin.id
  const created = await chrome.tabs.create(createOpts)
  if (typeof created?.id === 'number') {
    await session.set({
      [wakeTabKey(created.id)]: ticket,
      [tKey]: ticket
    })
  } else {
    await session.set({[tKey]: ticket})
  }
  return {deliveredVia: 'new-tab', tabId: created?.id ?? null, ticket}
}

async function processDueSchedules() {
  await ready
  const {schedules = []} = await local.get('schedules')
  const list = Array.isArray(schedules) ? schedules : []
  if (!list.length) return []

  const now = Date.now()
  let mutated = false
  for (const s of list) {
    if (s.status === 'running' && now - (s.lastTriggeredAt || 0) > 90000) {
      s.status = 'scheduled'
      s.nextRunAt = now
      mutated = true
    }
  }
  if (mutated) await local.set({schedules: list})

  const dueIds = list
    .filter(s => s.status === 'scheduled' && Number(s.nextRunAt) > 0 && Number(s.nextRunAt) <= now + 120)
    .sort((a, b) => a.nextRunAt - b.nextRunAt)
    .map(s => s.id)

  const fired = []
  for (const id of dueIds) {
    const res = await deliverScheduleTask(id)
    if (res) fired.push(res)
  }
  await syncScheduleAlarms()
  return fired
}

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm?.name?.startsWith('acw-sched')) {
      enqueueWork(() => processDueSchedules()).catch(() => {})
    }
  })
}

async function clearWakeTicketsForTarget(targetId, taskId = '') {
  const all = await session.get(null)
  const keys = []
  for (const [k, v] of Object.entries(all)) {
    if ((k === 'wakeEmbed' || k.startsWith('wake:') || k.startsWith('wakeTarget:')) && v) {
      if ((taskId && v.taskId === taskId) || (!taskId && v.targetId === targetId)) {
        keys.push(k)
      }
    }
  }
  if (keys.length) await session.remove(keys)
}

async function handle(m, sender) {
  await ready
  await migrated
  const [{nodes = [], library = [], schedules = [], seenScheduleSigs = []}, {settings: cfg, stats, notebooks}] = await Promise.all([
    local.get(['nodes', 'library', 'schedules', 'seenScheduleSigs']),
    getSettingsAndStats()
  ])
  const schedList = Array.isArray(schedules) ? schedules : []
  const sigList = Array.isArray(seenScheduleSigs) ? seenScheduleSigs : []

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
        await session.set({
          embedView: {
            ...cur,
            url: src.url,
            internalSync: true,
            reuseLiveFrame: false,
            forceReload: false,
            ts: Date.now()
          }
        })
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
    if (m.type === 'registerAgentSchedule') {
      if (!src?.id || !m.directive || typeof m.directive !== 'object') return {ignored: true}
      const sigKey = `${src.id}::${String(m.directive.rawSignature || '').slice(0, 300)}`
      if (sigList.includes(sigKey)) return {duplicate: true}

      const nextSigs = [sigKey, ...sigList].slice(0, 250)
      if (m.historical) {
        await local.set({seenScheduleSigs: nextSigs})
        return {recordedHistorical: true}
      }

      if (m.directive.action === 'cancel') {
        let cancelled = 0
        for (const s of schedList) {
          if ((s.status === 'scheduled' || s.status === 'running' || s.status === 'paused') &&
              sameConversationTarget(s.targetUrl, src.url)) {
            s.status = 'cancelled'
            s.nextRunAt = 0
            cancelled++
          }
        }
        await local.set({schedules: schedList, seenScheduleSigs: nextSigs})
        await clearWakeTicketsForTarget(src.id)
        await syncScheduleAlarms()
        return {cancelled}
      }

      const recentAgentCount = schedList.filter(s =>
        s.origin === 'agent' &&
        s.targetId === src.id &&
        Date.now() - (s.createdAt || 0) < 2 * 3600 * 1000
      ).length
      if (recentAgentCount >= 25) {
        await local.set({seenScheduleSigs: nextSigs})
        throw Error('单对话 2 小时内自动链式定时已达上限 (25 次)')
      }

      const task = createScheduleTask({
        ...m.directive,
        targetUrl: src.url,
        chatTitle: m.chatTitle || '',
        origin: 'agent',
        surface: isEmbedGemini ? 'embed' : 'tab'
      })
      const nextSchedules = [task, ...schedList].slice(0, 100)
      await local.set({schedules: nextSchedules, seenScheduleSigs: nextSigs})
      await syncScheduleAlarms()
      return {created: task}
    }
    if (m.type === 'checkPendingWake') {
      if (!src?.id) return null
      const primaryKey = isEmbedGemini ? 'wakeEmbed' : wakeTabKey(tab.id)
      const fallbackKey = wakeTargetKey(src.id)
      const bag = await session.get([primaryKey, fallbackKey])
      const ticket = bag[primaryKey] || bag[fallbackKey] || null
      if (!ticket) return null
      if (Date.now() - (ticket.triggeredAt || 0) > 300000) {
        await clearWakeTicketsForTarget(src.id, ticket.taskId)
        return null
      }
      if (!sameConversationTarget(src.url, ticket.targetUrl)) return null
      return ticket
    }
    if (m.type === 'scheduleDelivered') {
      const task = schedList.find(s => s.id === m.taskId)
      if (task) {
        task.runCount = (task.runCount || 0) + 1
        task.lastRunAt = Date.now()
        if (task.intervalMs > 0 && task.runCount < task.maxRuns && task.status !== 'cancelled' && task.status !== 'paused') {
          task.status = 'scheduled'
          task.nextRunAt = Date.now() + task.intervalMs
        } else {
          task.status = 'done'
          task.nextRunAt = 0
        }
        await local.set({schedules: schedList})
      }
      await clearWakeTicketsForTarget(src?.id || task?.targetId || '', m.taskId)
      await syncScheduleAlarms()
      return task || true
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
        } else if (n.canNativeFork === false && resolveNotebookUrlForNode(n)) {
          launchMode = 'notebook'
        } else if (n.anchor && n.role === 'answer' && n.canNativeFork !== false) {
          launchMode = 'native'
        }
        const launched = await launchBranchNode(n, launchMode, owner, cfg, isTopGemini ? tab.id : null)
        return {id: n.id, ...launched}
      }
      return {id: n.id}
    }
    if (m.type === 'relayTaonexFromEmbed' && chrome.tabs?.query && chrome.tabs?.sendMessage) {
      const winTabs = tab?.windowId
        ? await chrome.tabs.query({windowId: tab.windowId}).catch(() => [])
        : await chrome.tabs.query({}).catch(() => [])
      for (const t of winTabs.filter(x => route(x.url || '')?.site === 'Gemini')) {
        if (typeof t?.id !== 'number') continue
        const resp = await chrome.tabs.sendMessage(t.id, {
          type: 'relayToTaonex',
          title: m.title || '',
          text: m.text || '',
          url: m.url || ''
        }).catch(() => null)
        if (resp?.delivered === 'companion') return {delivered: 'companion'}
      }
      return {delivered: 'fallback'}
    }
    if (m.type === 'openTaonexFallback') {
      const snippet = String(m.text || '').trim().slice(0, 1600)
      const targetUrl = `${TAONEX_SWARM_ORIGIN}/?swarm=1${snippet ? '&prefill=' + encodeURIComponent(snippet) : ''}`
      const createOpts = {url: targetUrl, active: true}
      if (typeof tab?.windowId === 'number') createOpts.windowId = tab.windowId
      if (typeof tab?.index === 'number') createOpts.index = tab.index + 1
      await chrome.tabs.create(createOpts)
      return {opened: 'taonex'}
    }

    const slotKey = isEmbedGemini ? embedJobKey : tabJobKey(tab.id)
    const job = (await session.get(slotKey))[slotKey]
    if (!job || Date.now() > job.expires) return null
    const n = nodes.find(x => x.id === job.id)
    if (!n || (route(n.source)?.site === 'Gemini' && !sameGeminiAccount(route(n.source).home, src.home))) return null

    if (m.type === 'hello') {
      if (job.draftSent) return null
      const inst = typeof m.instanceId === 'string' ? m.instanceId : ''
      const chatTitle = n.chatTitle || formatBranchChatTitle(n, cfg.branchPrefix)
      const payload = {
        id: n.id,
        seq: job.seq || 0,
        source: n.source,
        notebookUrl: resolveNotebookUrlForNode(n),
        notebookTitle: n.notebookTitle || '',
        quote: n.quote,
        question: n.question || '',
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

      if (job.mode === 'native') {
        const expectedSrc = route(n.source)
        // 1. On the source conversation (including reloads or /u/0 redirects before fork finishes)
        if (src.id === expectedSrc?.id && !src.isWorkspace && !expectedSrc?.isWorkspace && !n.url) {
          if (inst && job.claimedByInstance === inst) return null
          await session.set({[slotKey]: {...job, phase: 'forking', claimedByInstance: inst}})
          return {...payload, mode: 'native'}
        }
        // 2. On the newly branched child conversation (whether SPA or full reload, even if bind already ran, until draftSent!)
        if (src.id && !src.isWorkspace && src.id !== expectedSrc?.id) {
          if (!n.url) {
            n.url = validateChild(nodes, n, src.url, 'Gemini')
            n.chatTitle = chatTitle
            n.status = job.autoSubmit ? 'answering' : 'linked'
            await local.set({nodes})
          }
          if (sameConversationTarget(src.url, n.url)) {
            if (inst && job.boundInstance === inst) return null
            const nextSession = {[slotKey]: {...job, phase: 'answering', boundInstance: inst}}
            if (isEmbedGemini) {
              const curEmbed = (await session.get('embedView')).embedView
              nextSession.embedView = {
                ...(curEmbed || {}),
                url: n.url,
                nodeId: n.id,
                internalSync: true,
                reuseLiveFrame: false,
                forceReload: false,
                ts: Date.now()
              }
            }
            await session.set(nextSession)
            return {...payload, mode: 'bound'}
          }
        }
        return null
      }

      if (job.mode === 'notebook') {
        const expectedNbId = route(job.targetUrl || resolveNotebookUrlForNode(n))?.notebookId
        if (src.notebookId && (!expectedNbId || src.notebookId === expectedNbId)) {
          if (inst && job.claimedByInstance === inst) return null
          n.status = job.autoSubmit ? 'answering' : n.status
          await local.set({nodes})
          await session.set({[slotKey]: {...job, phase: 'answering', claimedByInstance: inst}})
          return {...payload, mode: 'notebook'}
        }
        if (n.url && sameConversationTarget(src.url, n.url)) {
          if (inst && job.boundInstance === inst) return null
          await session.set({[slotKey]: {...job, phase: 'answering', boundInstance: inst}})
          return {...payload, mode: 'bound'}
        }
        return null
      }

      if (job.mode === 'fresh') {
        if (!src.id || src.isWorkspace) {
          if (inst && job.claimedByInstance === inst) return null
          await session.set({[slotKey]: {...job, phase: 'forking', claimedByInstance: inst}})
          return {...payload, mode: 'fresh'}
        }
        if (n.url && sameConversationTarget(src.url, n.url)) {
          if (inst && job.boundInstance === inst) return null
          await session.set({[slotKey]: {...job, phase: 'answering', boundInstance: inst}})
          return {...payload, mode: 'bound'}
        }
        return null
      }

      return null
    }

    if (m.type === 'markSent') {
      const nextJob = {...job, draftSent: true, phase: 'answering'}
      await session.set({[slotKey]: nextJob})
      if (n.status !== 'done') {
        n.status = 'answering'
        await local.set({nodes})
      }
      return true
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
      const curEmbed = isEmbedGemini ? (await session.get('embedView')).embedView : null
      const nextState = {[slotKey]: {...job, phase: 'answering', boundInstance: m.instanceId || job.boundInstance || ''}}
      if (isEmbedGemini) {
        nextState.embedView = {
          ...(curEmbed || {}),
          url: actual.url,
          nodeId: n.id,
          internalSync: true,
          reuseLiveFrame: false,
          forceReload: false,
          ts: Date.now()
        }
      } else {
        nextState[branchTabKey(n.id)] = tab.id
      }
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
      notifyGeminiTabsStateUpdated().catch(() => {})
      if (m.closeTab && !isEmbedGemini && tab?.id) {
        await session.remove(branchTabKey(n.id))
        await closeTrackedTab(tab.id)
      }
      return true
    }

    if (m.type === 'fallback' && (job.mode === 'native' || job.mode === 'notebook')) {
      if (typeof m.seq === 'number' && job.seq && m.seq !== job.seq) return false
      if (job.claimedByInstance && m.instanceId && m.instanceId !== job.claimedByInstance) return false
      const nbUrl = resolveNotebookUrlForNode(n)
      const from = route(n.source)
      const targetUrl = (job.mode === 'native' && nbUrl)
        ? nbUrl
        : (from?.gemUrl || src.home)
      const nextMode = (job.mode === 'native' && nbUrl) ? 'notebook' : 'fresh'
      const seq = ++launchSeq
      await session.set({
        [slotKey]: {
          ...job,
          mode: nextMode,
          targetUrl,
          seq,
          phase: 'init',
          draftSent: false,
          claimedByInstance: '',
          boundInstance: ''
        }
      })
      if (isEmbedGemini) {
        const curEv = (await session.get('embedView')).embedView
        await session.set({embedView: {url: targetUrl, nodeId: n.id, windowId: curEv?.windowId || null, seq, ts: Date.now(), forceReload: true}})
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
  if (m.type === 'getSettings') return {settings: cfg, stats, notebooks, schedules: schedList}
  if (m.type === 'setSettings') {
    const next = normalizeSettings({...cfg, ...(m.settings || {})})
    await local.set({settings: next, settingsVersion: 3})
    notifyGeminiTabsStateUpdated().catch(() => {})
    return next
  }
  if (m.type === 'getActiveConversation') {
    if (!chrome.tabs?.query) return null
    const winTabs = m.windowId
      ? await chrome.tabs.query({windowId: m.windowId}).catch(() => [])
      : await chrome.tabs.query({}).catch(() => [])
    const activeGem = winTabs.find(t => t.active && route(t.url || '')?.site === 'Gemini') ||
      winTabs.find(t => route(t.url || '')?.site === 'Gemini' && route(t.url || '')?.id)
    if (!activeGem) return null
    const parsed = route(activeGem.url)
    let info = null
    if (typeof activeGem.id === 'number' && chrome.tabs.sendMessage) {
      info = await chrome.tabs.sendMessage(activeGem.id, {type: 'inspectConversation'}).catch(() => null)
    }
    return {
      tabId: activeGem.id,
      url: info?.url && route(info.url)?.id ? route(info.url).url : parsed.url,
      id: route(info?.url || activeGem.url)?.id || '',
      title: cleanParentTitle(info?.title || activeGem.title || '') || (parsed?.notebookId ? 'Notebook 会话' : '当前 Gemini 对话')
    }
  }
  if (m.type === 'injectProtocolToActive') {
    if (!chrome.tabs?.query) throw Error('无法访问浏览器标签页')
    const winTabs = m.windowId
      ? await chrome.tabs.query({windowId: m.windowId}).catch(() => [])
      : await chrome.tabs.query({}).catch(() => [])
    const targetTab = (m.targetUrl && winTabs.find(t => t?.url && sameConversationTarget(t.url, m.targetUrl))) ||
      winTabs.find(t => t.active && route(t.url || '')?.site === 'Gemini') ||
      winTabs.find(t => route(t.url || '')?.site === 'Gemini')
    if (!targetTab || typeof targetTab.id !== 'number') {
      throw Error('未找到已打开的 Gemini 对话标签页')
    }
    await chrome.tabs.update(targetTab.id, {active: true}).catch(() => {})
    const resp = await chrome.tabs.sendMessage(targetTab.id, {
      type: 'injectScheduleProtocol',
      text: m.text || '',
      autoSend: Boolean(m.autoSend)
    }).catch(() => null)
    if (!resp?.ok) throw Error('注入失败，请确认 Gemini 页面已加载完成')
    return resp
  }
  if (m.type === 'createSchedule') {
    const task = createScheduleTask({...(m.spec || {}), origin: 'user'})
    const nextSchedules = [task, ...schedList].slice(0, 100)
    await local.set({schedules: nextSchedules})
    await syncScheduleAlarms()
    return task
  }
  if (m.type === 'triggerScheduleNow') {
    const task = schedList.find(s => s.id === m.scheduleId)
    if (!task) throw Error('找不到该定时任务')
    if (task.status === 'done' || task.status === 'cancelled') {
      task.status = 'scheduled'
      if (task.runCount >= task.maxRuns) task.maxRuns = task.runCount + 1
    }
    await local.set({schedules: schedList})
    const res = await deliverScheduleTask(task.id)
    await syncScheduleAlarms()
    return res
  }
  if (m.type === 'toggleSchedulePause') {
    const task = schedList.find(s => s.id === m.scheduleId)
    if (!task) throw Error('找不到该定时任务')
    if (task.status === 'paused') {
      task.status = 'scheduled'
      if (!task.nextRunAt || task.nextRunAt <= Date.now()) {
        task.nextRunAt = Date.now() + (task.intervalMs || 60000)
      }
    } else if (task.status === 'scheduled' || task.status === 'running') {
      task.status = 'paused'
      await clearWakeTicketsForTarget(task.targetId, task.id)
    }
    await local.set({schedules: schedList})
    await syncScheduleAlarms()
    return task
  }
  if (m.type === 'deleteSchedule') {
    const target = schedList.find(s => s.id === m.scheduleId)
    const nextSchedules = schedList.filter(s => s.id !== m.scheduleId)
    await local.set({schedules: nextSchedules})
    if (target) await clearWakeTicketsForTarget(target.targetId, target.id)
    await syncScheduleAlarms()
    return true
  }
  if (m.type === 'focusScheduleConversation') {
    const task = schedList.find(s => s.id === m.scheduleId)
    if (!task) throw Error('找不到该定时任务')
    if (task.surface === 'embed') {
      const seq = ++launchSeq
      const embedView = {url: task.targetUrl, nodeId: '', seq, ts: Date.now(), forceReload: false}
      await session.set({embedView})
      return {opened: 'embed', embedUrl: task.targetUrl}
    }
    if (await focusExistingTab(m.windowId, task.targetUrl)) return {opened: 'tab', reused: true}
    await chrome.tabs.create({windowId: m.windowId, url: task.targetUrl, active: true})
    return {opened: 'tab'}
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
  if (m.type === 'dispatchToTaonex') {
    if (chrome.tabs?.query && chrome.tabs?.sendMessage) {
      const winTabs = m.windowId
        ? await chrome.tabs.query({windowId: m.windowId}).catch(() => [])
        : await chrome.tabs.query({}).catch(() => [])
      const candidates = [
        ...winTabs.filter(t => t.active && route(t.url || '')?.site === 'Gemini'),
        ...winTabs.filter(t => !t.active && route(t.url || '')?.site === 'Gemini')
      ]
      for (const t of candidates) {
        if (typeof t?.id !== 'number') continue
        const resp = await chrome.tabs.sendMessage(t.id, {
          type: 'relayToTaonex',
          title: m.title || '',
          text: m.text || '',
          url: m.url || ''
        }).catch(() => null)
        if (resp?.delivered === 'companion') {
          return {delivered: 'companion'}
        }
      }
    }
    return {delivered: 'web'}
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
function enqueueWork(fn) {
  const next = queue.then(fn)
  queue = next.catch(() => {})
  return next
}

migrated.then(() => enqueueWork(() => processDueSchedules())).catch(() => {})

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'capture' && sender.tab && sender.tab.id >= 0 && (!m.launch || cachedOpenMode === 'embed')) {
    chrome.sidePanel.open({windowId: sender.tab.windowId}).catch(() => {})
  }
  enqueueWork(() => handle(m, sender)).then(value => reply({value}), e => reply({error: e.message}))
  return true
})
