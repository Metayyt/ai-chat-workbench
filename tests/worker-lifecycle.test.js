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
  const removedTabs = []
  const createdWindows = []
  const dnrRules = []
  const injectedScripts = []
  const listeners = {onMessage: [], onRemoved: [], onInstalled: []}

  const chrome = {
    runtime: {
      id: 'acwtestextensionid',
      getURL: p => `chrome-extension://acwtestextensionid/${p}`,
      onMessage: {addListener: fn => listeners.onMessage.push(fn)},
      onInstalled: {addListener: fn => listeners.onInstalled.push(fn)}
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
      query: async ({windowId, active}) => {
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
      sendMessage: async () => ({answer: '手动采纳的后台结论'})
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

  return {chrome, stores, tabs, removedTabs, createdWindows, dnrRules, injectedScripts, dispatch}
}

test('worker opens branches in same-window Chrome tab (never popup), syncs answer, and auto-closes tab', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  await import('../extension/worker.js?case=1')

  // Verify DNR rule scopes iframe header removal strictly to extension initiatorId.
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

  // 1-click inline quick-ask from selection bubble (capture + launch: true)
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

  // Content script in branch tab says hello
  const branchSender = {frameId: 0, url: branchTab.url, tab: branchTab}
  const job = await env.dispatch({type: 'hello'}, branchSender)
  assert.equal(job.mode, 'native')
  assert.equal(job.autoSubmit, true)
  assert.equal(job.autoClose, true)
  assert.match(job.draft, /edinet 的 key 在哪里找？/)
  assert.equal(job.chatTitle, '[分支·Quant Platfo] edinet 的 key 在哪里找？')

  // Native fork navigates branch tab to /app/child-branch and binds
  await env.chrome.tabs.update(cap.tabId, {url: 'https://gemini.google.com/app/child-branch'})
  const boundSender = {frameId: 0, url: 'https://gemini.google.com/app/child-branch', tab: env.tabs.get(cap.tabId)}
  const bound = await env.dispatch({type: 'bind', url: 'https://gemini.google.com/app/child-branch'}, boundSender)
  assert.equal(bound, true)

  // Auto-approver records an auto-allowed Taonex permission card
  const stat = await env.dispatch({type: 'approved', label: '始终允许'}, boundSender)
  assert.equal(stat.approvedCount, 1)

  // Answer completes -> conclusion saved into node.note AND temporary branch tab auto-closed, focus returned to tab 1!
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

test('worker supports Side Panel embedded split mode without opening any tab or popup window', async () => {
  const env = createChromeMock()
  globalThis.chrome = env.chrome
  await import('../extension/worker.js?case=2')

  // Default v0.3.0 mode is already 'embed' (even migrating legacy openMode:'tab' when settingsVersion < 3!)
  const parentSender = {frameId: 0, url: 'https://gemini.google.com/app/parent', tab: env.tabs.get(1)}
  const cap = await env.dispatch({
    type: 'capture',
    quote: 'us_sic_ff_industry_pit 的 id_tao 补全',
    role: 'answer',
    anchor: 'sha256-anchor-2',
    question: '回写完成了吗？',
    launch: true
  }, parentSender)

  assert.equal(cap.opened, 'embed')
  assert.equal(cap.embedUrl, 'https://gemini.google.com/app/parent')
  assert.equal(env.tabs.size, 1, 'No extra browser tabs opened in embed split mode')
  assert.equal(env.createdWindows.length, 0, 'No popup windows opened in embed split mode')

  // Subframe inside Side Panel interacts with worker
  const iframeSender = {
    frameId: 3,
    url: 'https://gemini.google.com/app/parent',
    tab: {id: 99, url: 'chrome-extension://acwtestextensionid/panel.html'}
  }
  const job = await env.dispatch({type: 'hello', href: 'https://gemini.google.com/app/parent'}, iframeSender)
  assert.equal(job.isEmbed, true)
  assert.equal(job.autoClose, false)

  await env.dispatch({
    type: 'bind',
    url: 'https://gemini.google.com/app/embed-child',
    href: 'https://gemini.google.com/app/embed-child'
  }, {...iframeSender, url: 'https://gemini.google.com/app/embed-child'})

  await env.dispatch({
    type: 'complete',
    id: cap.id,
    url: 'https://gemini.google.com/app/embed-child',
    href: 'https://gemini.google.com/app/embed-child',
    answer: '已完成 155,992 个 id_tao 回写校验。',
    closeTab: false
  }, {...iframeSender, url: 'https://gemini.google.com/app/embed-child'})

  const savedNode = env.stores.local.nodes.find(n => n.id === cap.id)
  assert.equal(savedNode.url, 'https://gemini.google.com/app/embed-child')
  assert.match(savedNode.note, /155,992/)
})
