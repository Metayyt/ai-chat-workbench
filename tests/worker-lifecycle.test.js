import {test} from 'node:test'
import assert from 'node:assert/strict'

function createChromeMock() {
  const stores = {local: {}, session: {}}
  const makeArea = name => ({
    setAccessLevel: async () => {},
    get: async keys => {
      const store = stores[name]
      if (keys === null || keys === undefined) return structuredClone(store)
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)
      const out = typeof keys === 'object' && !Array.isArray(keys) ? structuredClone(keys) : {}
      for (const k of list) if (k in store) out[k] = structuredClone(store[k])
      return out
    },
    set: async patch => {
      Object.assign(stores[name], structuredClone(patch))
    },
    remove: async keys => {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete stores[name][k]
    }
  })

  let nextTabId = 10
  const tabs = new Map([
    [1, {id: 1, windowId: 100, index: 0, active: true, url: 'https://gemini.google.com/app/parent'}]
  ])
  const alarms = new Map()
  const removedTabs = []
  const createdWindows = []
  const dnrRules = []
  const injectedScripts = []
  const sentTabMessages = []
  const listeners = {onMessage: [], onRemoved: [], onInstalled: [], onAlarm: []}

  const chrome = {
    runtime: {
      id: 'acwtestextensionid',
      getURL: p => `chrome-extension://acwtestextensionid/${p}`,
      onMessage: {addListener: fn => listeners.onMessage.push(fn)},
      onInstalled: {addListener: fn => listeners.onInstalled.push(fn)}
    },
    alarms: {
      create: (name, info) => { alarms.set(name, {name, ...info}) },
      clear: async name => { const had = alarms.delete(name); return had },
      onAlarm: {addListener: fn => listeners.onAlarm.push(fn)}
    },
    scripting: {
      executeScript: async spec => { injectedScripts.push(spec) }
    },
    sidePanel: {
      setPanelBehavior: () => {},
      open: async () => {}
    },
    declarativeNetRequest: {
      updateSessionRules: async spec => { dnrRules.push(spec) }
    },
    storage: {
      local: makeArea('local'),
      session: makeArea('session')
    },
    windows: {
      get: async id => ({id, left: 0, top: 0, width: 1440, height: 900}),
      getLastFocused: async () => ({id: 100}),
      create: async opts => {
        createdWindows.push(opts)
        const id = ++nextTabId
        const tab = {id, windowId: 200, index: 0, active: true, url: opts.url || 'about:blank'}
        tabs.set(id, tab)
        return {id: 200, tabs: [tab]}
      }
    },
    tabs: {
      onRemoved: {addListener: fn => listeners.onRemoved.push(fn)},
      get: async id => {
        if (!tabs.has(id)) throw Error('No tab')
        return structuredClone(tabs.get(id))
      },
      query: async ({windowId, active} = {}) => {
        return [...tabs.values()].filter(t =>
          (windowId === undefined || t.windowId === windowId) &&
          (active === undefined || t.active === active)
        )
      },
      create: async opts => {
        const id = ++nextTabId
        if (opts.active !== false) {
          for (const t of tabs.values()) if (t.windowId === (opts.windowId ?? 100)) t.active = false
        }
        const tab = {
          id,
          windowId: opts.windowId ?? 100,
          index: opts.index ?? tabs.size,
          active: opts.active !== false,
          url: opts.url || 'about:blank'
        }
        tabs.set(id, tab)
        return structuredClone(tab)
      },
      update: async (id, patch) => {
        const t = tabs.get(id)
        if (!t) throw Error('No tab')
        if (patch.active) {
          for (const other of tabs.values()) if (other.windowId === t.windowId) other.active = false
        }
        Object.assign(t, patch)
        return structuredClone(t)
      },
      remove: async id => {
        removedTabs.push(id)
        tabs.delete(id)
        for (const fn of listeners.onRemoved) await fn(id)
      },
      sendMessage: async (tabId, msg) => {
        sentTabMessages.push({tabId, msg})
        if (msg?.type === 'executeWake') return {accepted: true}
        return {answer: '手动采纳的后台结论'}
      }
    }
  }

  async function dispatch(msg, sender) {
    return new Promise((resolve, reject) => {
      listeners.onMessage[0](msg, sender, res => {
        if (res?.error) reject(Error(res.error))
        else resolve(res?.value)
      })
    })
  }

  async function fireAlarm(name = 'acw-sched-next') {
    for (const fn of listeners.onAlarm) fn({name})
    await new Promise(r => setTimeout(r, 40))
  }

  return {chrome, stores, tabs, alarms, removedTabs, createdWindows, dnrRules, injectedScripts, sentTabMessages, dispatch, fireAlarm}
}

test('worker opens branches in same-window Chrome tab (never popup), syncs answer, and auto-closes tab', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  await import('../extension/worker.js?case=1')

  assert.equal(env.dnrRules.length, 1)
  assert.deepEqual(env.dnrRules[0].addRules[0].condition.initiatorDomains, ['acwtestextensionid'])
  assert.equal(env.injectedScripts.length, 1, 'Worker hot-injects gemini.js into open Gemini tabs on reload')
  assert.deepEqual(env.injectedScripts[0].files, ['gemini.js'])

  const panelSender = {url: 'chrome-extension://acwtestextensionid/panel.html'}
  await env.dispatch({type: 'setSettings', settings: {openMode: 'tab'}}, panelSender)

  const parentSender = {
    frameId: 0,
    url: 'https://gemini.google.com/app',
    tab: env.tabs.get(1)
  }

  const cap = await env.dispatch({
    type: 'capture',
    parentTitle: 'Quant Platform Operations',
    quote: 'epoch 43 落盘进度仍卡在锁校验',
    role: 'answer',
    anchor: 'sha256-anchor-1',
    question: 'edinet 的 key 在哪里找？',
    launch: true
  }, parentSender)

  assert.equal(cap.opened, 'tab')
  assert.equal(env.createdWindows.length, 0, 'Must NOT open a floating popup window in default tab mode')

  const branchTab = env.tabs.get(cap.tabId)
  assert.equal(branchTab.windowId, 100, 'Branch opens in the exact same Chrome window')
  assert.equal(branchTab.index, 1, 'Branch tab sits immediately right of parent tab')
  assert.equal(branchTab.url, 'https://gemini.google.com/app/parent')

  const branchSender = {frameId: 0, url: branchTab.url, tab: branchTab}
  const job = await env.dispatch({type: 'hello', instanceId: 'inst-1'}, branchSender)
  assert.equal(job.mode, 'native')
  assert.equal(job.autoSubmit, true)
  assert.equal(job.autoClose, true)
  assert.match(job.draft, /edinet 的 key 在哪里找？/)
  assert.equal(job.chatTitle, '[分支·Quant Platfo] edinet 的 key 在哪里找？')

  await env.chrome.tabs.update(cap.tabId, {url: 'https://gemini.google.com/app/child-branch'})
  const boundSender = {frameId: 0, url: 'https://gemini.google.com/app/child-branch', tab: env.tabs.get(cap.tabId)}
  const bound = await env.dispatch({type: 'bind', url: 'https://gemini.google.com/app/child-branch', instanceId: 'inst-1'}, boundSender)
  assert.equal(bound, true)

  const stat = await env.dispatch({type: 'approved', label: '始终允许'}, boundSender)
  assert.equal(stat.approvedCount, 1)

  await env.dispatch({
    type: 'complete',
    id: cap.id,
    url: 'https://gemini.google.com/app/child-branch',
    answer: 'EDINET API Key 在 ~/.taonex/vault 或环境变量 EDINET_API_KEY 中配置。',
    closeTab: true
  }, boundSender)

  assert.ok(env.removedTabs.includes(cap.tabId), 'Temporary branch tab is automatically closed after answer')
  assert.equal(env.tabs.get(1).active, true, 'Focus returns cleanly to original parent conversation tab')
  const savedNode = env.stores.local.nodes.find(n => n.id === cap.id)
  assert.equal(savedNode.status, 'done')
  assert.equal(savedNode.url, 'https://gemini.google.com/app/child-branch')
  assert.match(savedNode.note, /EDINET_API_KEY/)
})

test('worker supports Side Panel embedded split mode, survives dying-iframe hello steal + /u/0 redirects, and reuses live embed frame in 0ms on sub-branches', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  await import('../extension/worker.js?case=2')

  const nbUrl = 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294'
  const parentSender = {frameId: 0, url: 'https://gemini.google.com/app/parent', tab: env.tabs.get(1)}
  const cap1 = await env.dispatch({
    type: 'capture',
    notebookUrl: nbUrl,
    notebookTitle: 'TaoQuant',
    quote: 'us_sic_ff_industry_pit 的 id_tao 补全',
    role: 'answer',
    anchor: 'sha256-anchor-2',
    question: '回写完成了吗？',
    launch: true
  }, parentSender)

  assert.equal(cap1.opened, 'embed')
  assert.equal(cap1.embedUrl, 'https://gemini.google.com/app/parent')
  assert.equal(env.tabs.size, 1, 'No extra browser tabs opened in embed split mode')

  // Simulate Bug #1 + #5: Old dying iframe (or pre-redirect /app/parent document) claims hello first,
  // then Chrome redirects / reloads #embedFrame to /u/0/app/parent BEFORE draftSent!
  const dyingIframeSender = {
    frameId: 3,
    url: 'https://gemini.google.com/app/parent',
    tab: {id: 99, url: 'chrome-extension://acwtestextensionid/panel.html'}
  }
  const stolenJob = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'dying-inst-1',
    href: 'https://gemini.google.com/app/parent'
  }, dyingIframeSender)
  assert.equal(stolenJob.mode, 'native')

  // Same instance calling hello twice gets null (no duplicate run in same document)
  const dupSameInst = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'dying-inst-1',
    href: 'https://gemini.google.com/app/parent'
  }, dyingIframeSender)
  assert.equal(dupSameInst, null)

  // Freshly reloaded /u/0/app/parent document (new instanceId!) MUST still receive the full job because draftSent is false!
  const freshIframeSender = {
    frameId: 3,
    url: 'https://gemini.google.com/u/0/app/parent',
    tab: {id: 99, url: 'chrome-extension://acwtestextensionid/panel.html'}
  }
  const recoveredJob = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'fresh-inst-2',
    href: 'https://gemini.google.com/u/0/app/parent'
  }, freshIframeSender)
  assert.ok(recoveredJob, 'Reloaded /u/0 iframe recovers job cleanly even after dying iframe claimed phase=forking!')
  assert.equal(recoveredJob.mode, 'native')
  assert.match(recoveredJob.draft, /回写完成了吗？/)

  // Now simulate full-page navigation during fork straight to /u/0/app/embed-branch-1 before bind!
  const forkedDocSender = {
    frameId: 3,
    url: 'https://gemini.google.com/u/0/app/embed-branch-1',
    tab: {id: 99, url: 'chrome-extension://acwtestextensionid/panel.html'}
  }
  const boundJobAfterFullNav = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'child-doc-inst-3',
    href: 'https://gemini.google.com/u/0/app/embed-branch-1'
  }, forkedDocSender)
  assert.ok(boundJobAfterFullNav, 'Child document after full-page fork still receives draft via mode=bound until markSent!')
  assert.equal(boundJobAfterFullNav.mode, 'bound')
  assert.equal(env.stores.session.embedView.internalSync, true, 'embedView marked internalSync=true so panel.js NEVER resets frame.src!')

  // Once draft is confirmed sent via markSent, any later reload will NOT double-send
  await env.dispatch({
    type: 'markSent',
    id: cap1.id,
    inPanelEmbed: true,
    instanceId: 'child-doc-inst-3',
    href: 'https://gemini.google.com/u/0/app/embed-branch-1'
  }, forkedDocSender)
  const afterSentHello = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'later-reload-inst-4',
    href: 'https://gemini.google.com/u/0/app/embed-branch-1'
  }, forkedDocSender)
  assert.equal(afterSentHello, null, 'Once markSent is recorded, reloads never double-send draft')

  await env.dispatch({
    type: 'complete',
    id: cap1.id,
    inPanelEmbed: true,
    url: 'https://gemini.google.com/u/0/app/embed-branch-1',
    href: 'https://gemini.google.com/u/0/app/embed-branch-1',
    answer: '已完成 155,992 个 id_tao 回写校验，仅剩 3 只退市 ADR 待映射。',
    closeTab: false
  }, forkedDocSender)

  // Now user creates a SUB-BRANCH ("子分支") directly from embed-branch-1!
  const subCap = await env.dispatch({
    type: 'capture',
    inPanelEmbed: true,
    href: 'https://gemini.google.com/u/0/app/embed-branch-1',
    quote: '仅剩 3 只退市 ADR 待映射',
    role: 'answer',
    anchor: 'sha256-sub-anchor',
    canNativeFork: true,
    question: '这 3 只退市 ADR 用哪个数据源补齐？',
    launch: true
  }, forkedDocSender)

  assert.equal(subCap.opened, 'embed')
  assert.equal(env.stores.session.embedView.reuseLiveFrame, true, 'Sub-branch on already-live embed conversation uses 0ms in-place reuseLiveFrame!')
  assert.equal(env.stores.session.embedView.forceReload, false)
  const subNode = env.stores.local.nodes.find(n => n.id === subCap.id)
  assert.equal(subNode.parent, cap1.id, 'Sub-branch parent linked cleanly to Branch 1')
  assert.equal(subNode.notebookUrl, nbUrl, 'Sub-branch inherited Notebook URL')
  assert.equal(subNode.project, 'TaoQuant', 'Sub-branch inherited TaoQuant project')

  // Live iframe wakes up via storage.onChanged with the SAME instanceId ('child-doc-inst-3') and gets the new sub-branch job immediately!
  const subJob = await env.dispatch({
    type: 'hello',
    inPanelEmbed: true,
    instanceId: 'child-doc-inst-3',
    href: 'https://gemini.google.com/u/0/app/embed-branch-1'
  }, forkedDocSender)
  assert.ok(subJob)
  assert.equal(subJob.mode, 'native')
  assert.match(subJob.draft, /仅剩 3 只退市 ADR 待映射.*这 3 只退市 ADR 用哪个数据源补齐？/s)
})

test('worker skips doomed native fork immediately (0ms instead of 8.5s) when canNativeFork is false on a Notebook view', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  await import('../extension/worker.js?case=4')

  const nbUrl = 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294'
  const parentSender = {frameId: 0, url: 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294/sub-chat-1', tab: env.tabs.get(1)}
  const cap = await env.dispatch({
    type: 'capture',
    notebookUrl: nbUrl,
    notebookTitle: 'TaoQuant',
    quote: '无分叉菜单的 Notebook 回答选段',
    role: 'answer',
    anchor: 'sha256-nofork',
    canNativeFork: false,
    question: '直接开 Notebook 侧边对话回答',
    launch: true
  }, parentSender)

  assert.equal(cap.opened, 'embed')
  assert.equal(cap.embedUrl, nbUrl, 'Immediately routed to Notebook chat without wasting 8.5s failing native fork')
  assert.equal(env.stores.session['job:embed'].mode, 'notebook')
})

test('worker scheduled wake-up engine: Agent registers recurring alarm, user navigates to GitHub, alarm re-opens exact conversation & delivers both runs', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  env.tabs.get(1).url = 'https://gemini.google.com/app/taoquant-ops'
  await import('../extension/worker.js?case=3')

  const convSender = {frameId: 0, url: 'https://gemini.google.com/app/taoquant-ops', tab: env.tabs.get(1)}
  const directive = {
    action: 'create',
    title: '轮询 Worker-C 合并进度',
    prompt: '检查 @qrt-c PR 是否已合并并汇报',
    runAt: Date.now() + 90000,
    delayMs: 90000,
    intervalMs: 120000,
    maxRuns: 2,
    rawSignature: '{"delay":"90s","every":"2m","repeat":2,"prompt":"检查 @qrt-c PR 是否已合并并汇报"}'
  }

  const reg = await env.dispatch({
    type: 'registerAgentSchedule',
    directive,
    targetUrl: 'https://gemini.google.com/app/taoquant-ops',
    chatTitle: 'TaoQuant 平台运维'
  }, convSender)
  assert.ok(reg.created)
  assert.equal(reg.created.origin, 'agent')
  assert.equal(reg.created.maxRuns, 2)
  assert.ok(env.alarms.has('acw-sched-next'), 'MV3 chrome.alarms registered for due timestamp')

  const dup = await env.dispatch({
    type: 'registerAgentSchedule',
    directive,
    targetUrl: 'https://gemini.google.com/app/taoquant-ops'
  }, convSender)
  assert.equal(dup.duplicate, true)

  await env.chrome.tabs.update(1, {url: 'https://github.com/ResearchNodeFlow/thesis-flow/settings/access'})
  env.stores.local.schedules[0].nextRunAt = Date.now() - 10
  await env.fireAlarm('acw-sched-next')

  assert.equal(env.tabs.get(1).url, 'https://github.com/ResearchNodeFlow/thesis-flow/settings/access')
  const reopenedTab = [...env.tabs.values()].find(t => t.url === 'https://gemini.google.com/app/taoquant-ops')
  assert.ok(reopenedTab, 'Worker automatically re-opened bound conversation tab /app/taoquant-ops')

  const reopenedSender = {
    frameId: 0,
    url: 'https://gemini.google.com/u/0/app/taoquant-ops',
    tab: {...reopenedTab, url: 'https://gemini.google.com/u/0/app/taoquant-ops'}
  }
  const ticket1 = await env.dispatch({type: 'checkPendingWake'}, reopenedSender)
  assert.ok(ticket1)
  assert.equal(ticket1.runNumber, 1)
  assert.match(ticket1.prompt, /第 1\/2 次.*检查 @qrt-c PR/)

  const afterRun1 = await env.dispatch({type: 'scheduleDelivered', taskId: reg.created.id}, reopenedSender)
  assert.equal(afterRun1.runCount, 1)
  assert.equal(afterRun1.status, 'scheduled', 'Task re-armed for run 2/2')

  await env.chrome.tabs.update(reopenedTab.id, {url: 'https://gemini.google.com/u/0/app/taoquant-ops', active: false})
  env.stores.local.schedules[0].nextRunAt = Date.now() - 10
  await env.fireAlarm('acw-sched-next')

  const wakeMsg = env.sentTabMessages.find(x => x.tabId === reopenedTab.id && x.msg?.type === 'executeWake')
  assert.ok(wakeMsg, 'Worker sent executeWake directly to existing /u/0/app/taoquant-ops tab without creating extra tabs')
  assert.equal(wakeMsg.msg.ticket.runNumber, 2)

  const afterRun2 = await env.dispatch({type: 'scheduleDelivered', taskId: reg.created.id}, reopenedSender)
  assert.equal(afterRun2.runCount, 2)
  assert.equal(afterRun2.status, 'done', 'Recurring task transitions cleanly to done after 2/2 runs')
  assert.equal(env.alarms.has('acw-sched-next'), false, 'Next alarm cleared once all runs complete')
})
