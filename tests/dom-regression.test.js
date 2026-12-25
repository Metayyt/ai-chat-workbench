import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

class MiniNode {
  constructor(tag, ownerDocument) {
    this.tagName = tag.toUpperCase()
    this.nodeName = this.tagName
    this.ownerDocument = ownerDocument
    this.parentElement = null
    this.children = []
    this.attributes = new Map()
    this.style = {display: 'block', visibility: 'visible', opacity: '1', cssText: ''}
    this.listeners = new Map()
    this._text = ''
    this.value = ''
    this.disabled = false
    this.hidden = false
    this.id = ''
    this.className = ''
    this.dataset = {}
    this.onclick = null
    this.onmousedown = null
    this.onkeydown = null
    this.onfocus = null
    this.onblur = null
  }
  get isConnected() {
    let cur = this
    while (cur) {
      if (cur === this.ownerDocument?.documentElement || cur.isShadowRoot) return true
      cur = cur.parentElement
    }
    return false
  }
  get textContent() {
    if (!this.children.length) return this._text
    return this._text + this.children.map(c => c.textContent).join('')
  }
  set textContent(v) {
    this.children.forEach(c => { c.parentElement = null })
    this.children = []
    this._text = String(v ?? '')
  }
  get innerText() {
    if (this.hidden || this.style.display === 'none') return ''
    if (!this.children.length) return this._text
    const joiner = this.children.every(c => c.tagName === 'P') ? '\n' : ' '
    return (this._text + this.children.map(c => c.innerText).filter(Boolean).join(joiner)).trim()
  }
  set innerText(v) { this.textContent = v }
  setAttribute(k, v) {
    const val = String(v)
    this.attributes.set(k, val)
    if (k === 'id') this.id = val
    if (k === 'class') this.className = val
    if (k === 'hidden') this.hidden = true
  }
  removeAttribute(k) {
    this.attributes.delete(k)
    if (k === 'hidden') this.hidden = false
  }
  getAttribute(k) {
    if (k === 'id' && this.id) return this.id
    if (k === 'class' && this.className) return this.className
    return this.attributes.has(k) ? this.attributes.get(k) : null
  }
  get firstChild() { return this.children[0] || null }
  insertBefore(node, refNode) {
    const child = typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node
    if (child.parentElement) child.remove()
    child.parentElement = this
    const idx = refNode ? this.children.indexOf(refNode) : -1
    if (idx >= 0) this.children.splice(idx, 0, child)
    else this.children.push(child)
    this.ownerDocument?._notifyMutation()
    return child
  }
  prepend(...nodes) {
    for (let i = nodes.length - 1; i >= 0; i--) this.insertBefore(nodes[i], this.firstChild)
  }
  append(...nodes) {
    for (const n of nodes) {
      const child = typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n
      if (child.parentElement) child.remove()
      child.parentElement = this
      this.children.push(child)
    }
    this.ownerDocument?._notifyMutation()
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null
    this.children = []
    this._text = ''
    if (nodes.length) this.append(...nodes)
    else this.ownerDocument?._notifyMutation()
  }
  remove() {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter(c => c !== this)
    this.parentElement = null
    this.ownerDocument?._notifyMutation()
  }
  attachShadow() {
    const sr = new MiniNode('#shadow-root', this.ownerDocument)
    sr.isShadowRoot = true
    sr.host = this
    this._shadow = sr
    return sr
  }
  getClientRects() {
    if (this.hidden || this.style.display === 'none' || !this.isConnected) return []
    let p = this.parentElement
    while (p) {
      if (p.hidden || p.style?.display === 'none') return []
      p = p.parentElement
    }
    return [{left: 20, top: 40, right: 220, bottom: 80, width: 200, height: 40}]
  }
  getBoundingClientRect() {
    return this.getClientRects()[0] || {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}
  }
  scrollIntoView() {}
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this
    if (this.onfocus) this.onfocus()
  }
  click() {
    if (this.disabled) return
    let stopped = false
    const evt = {
      type: 'click',
      isTrusted: true,
      button: 0,
      target: this,
      preventDefault() {},
      stopPropagation() { stopped = true },
      composedPath: () => [this]
    }
    let cur = this
    while (cur && !stopped) {
      if (cur.onclick) cur.onclick(evt)
      for (const fn of (cur.listeners?.get('click') || [])) fn(evt)
      cur = cur.parentElement
    }
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  removeEventListener() {}
  dispatchEvent(evt) {
    for (const fn of (this.listeners.get(evt.type) || [])) fn(evt)
    return true
  }
  contains(other) {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentElement
    }
    return false
  }
  matches(selectorGroup) {
    return selectorGroup.split(',').some(raw => matchCompound(this, raw.trim()))
  }
  closest(selectorGroup) {
    let cur = this
    while (cur && cur.tagName) {
      if (cur.matches(selectorGroup)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(selectorGroup) {
    const out = []
    const walk = node => {
      for (const c of node.children) {
        if (c.tagName !== '#TEXT' && c.matches(selectorGroup)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
  querySelector(selectorGroup) {
    return this.querySelectorAll(selectorGroup)[0] || null
  }
}

function matchSimple(el, part) {
  if (!part || el.tagName === '#TEXT' || el.tagName === '#SHADOW-ROOT') return false
  let rest = part
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  for (const [, cls] of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    const classes = (el.className || '').split(/\s+/).filter(Boolean)
    if (!classes.includes(cls)) return false
  }
  for (const [, id] of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (el.id !== id) return false
  }
  for (const [, attr, op, quotedVal, bareVal, ci] of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:(\*=|=)(?:"([^"]*)"|([^"\s\]]+))(?:\s+([iI]))?)?\]/g)) {
    const rawVal = quotedVal ?? bareVal ?? ''
    const actual = el.getAttribute(attr)
    if (actual === null) return false
    if (!op) continue
    const a = ci ? actual.toLowerCase() : actual
    const b = ci ? rawVal.toLowerCase() : rawVal
    if (op === '=' && a !== b) return false
    if (op === '*=' && !a.includes(b)) return false
  }
  return true
}

function matchCompound(el, selector) {
  const parts = selector.match(/(?:[^\s[\]]+|\[[^\]]*\])+/g) || []
  if (!parts.length) return false
  if (!matchSimple(el, parts[parts.length - 1])) return false
  let cur = el.parentElement
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchSimple(cur, parts[i])) cur = cur.parentElement
    if (!cur) return false
    cur = cur.parentElement
  }
  return true
}

function createMiniDocument(initialUrl, ancestorOrigins = [], unfocusedExecCommand = false) {
  const observers = []
  let loc = new URL(initialUrl)
  const doc = {
    title: '',
    activeElement: null,
    listeners: new Map(),
    _observers: observers,
    _notifyMutation() {
      for (const cb of observers) queueMicrotask(() => cb([]))
    },
    createElement: tag => new MiniNode(tag, doc),
    createTextNode: txt => {
      const n = new MiniNode('#text', doc)
      n._text = String(txt)
      return n
    },
    createRange: () => ({
      selectNodeContents() {},
      collapse() {}
    }),
    execCommand: (cmd, _ui, val) => {
      if (unfocusedExecCommand) return false
      if (cmd === 'insertText' && doc.activeElement) {
        doc.activeElement.textContent = (doc.activeElement.textContent || '') + val
        return true
      }
      if (cmd === 'delete' && doc.activeElement) {
        doc.activeElement.textContent = ''
        return true
      }
      return false
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, [])
      doc.listeners.get(type).push(fn)
    },
    removeEventListener() {},
    dispatchEvent() { return true },
    getElementById: id => doc.documentElement.querySelector('#' + id),
    querySelectorAll: sel => doc.documentElement.querySelectorAll(sel),
    querySelector: sel => doc.documentElement.querySelector(sel)
  }
  doc.documentElement = new MiniNode('html', doc)
  doc.body = new MiniNode('body', doc)
  doc.documentElement.append(doc.body)

  const locationObj = {
    ancestorOrigins,
    get href() { return loc.href },
    get origin() { return loc.origin },
    get hostname() { return loc.hostname },
    get pathname() { return loc.pathname },
    setPath(nextPath) { loc = new URL(nextPath, loc.origin) }
  }
  return {doc, locationObj, observers}
}

test('idle-shim bounds timeout-less requestIdleCallback in embedded frames only', () => {
  const shimCode = readFileSync('extension/idle-shim.js', 'utf8')
  const topCalls = []
  const topWin = {requestIdleCallback: (cb, opts) => topCalls.push(opts)}
  topWin.top = topWin
  vm.runInNewContext(shimCode, {window: topWin, Symbol})
  topWin.requestIdleCallback(() => {})
  assert.equal(topCalls[0], undefined, 'Top-level frame requestIdleCallback remains untouched')

  const subCalls = []
  const subWin = {top: {}, requestIdleCallback: (cb, opts) => subCalls.push(opts)}
  vm.runInNewContext(shimCode, {window: subWin, Symbol})
  subWin.requestIdleCallback(() => {})
  subWin.requestIdleCallback(() => {}, {timeout: 900})
  assert.deepEqual(JSON.parse(JSON.stringify(subCalls)), [{timeout: 250}, {timeout: 900}], 'Embedded subframe gets 250ms bounded timeout')
})

test('gemini.js + worker.js full DOM E2E: native fork, Notebook 2nd-level sub-branch with \\u200b + post-fork editor replacement, 4-button MCP, and Agent scheduled wake-up', async () => {
  const stores = {local: {}, session: {}}
  const storageListeners = []
  const makeArea = name => ({
    setAccessLevel: async () => {},
    get: async keys => {
      const s = stores[name]
      if (keys == null) return structuredClone(s)
      const arr = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)
      const out = typeof keys === 'object' && !Array.isArray(keys) ? structuredClone(keys) : {}
      for (const k of arr) if (k in s) out[k] = structuredClone(s[k])
      return out
    },
    set: async patch => {
      const changes = {}
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = {oldValue: stores[name][k], newValue: structuredClone(v)}
        stores[name][k] = structuredClone(v)
      }
      for (const fn of storageListeners) fn(changes, name)
    },
    remove: async keys => {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete stores[name][k]
    }
  })

  const tabs = new Map([
    [1, {id: 1, windowId: 10, index: 0, active: true, url: 'https://gemini.google.com/app/parent'}]
  ])
  let nextTabId = 20
  const removedTabs = []
  const msgListeners = []
  const tabContentListeners = new Map()
  const alarmListeners = []

  globalThis.chrome = {
    runtime: {
      id: 'acwe2e',
      getURL: p => `chrome-extension://acwe2e/${p}`,
      onMessage: {addListener: fn => msgListeners.push(fn)},
      onInstalled: {addListener: () => {}}
    },
    alarms: {
      create: () => {},
      clear: async () => true,
      onAlarm: {addListener: fn => alarmListeners.push(fn)}
    },
    scripting: {executeScript: async () => {}},
    sidePanel: {setPanelBehavior: () => {}, open: async () => {}},
    declarativeNetRequest: {updateSessionRules: async () => {}},
    storage: {
      local: makeArea('local'),
      session: makeArea('session'),
      onChanged: {addListener: fn => storageListeners.push(fn)}
    },
    windows: {
      get: async id => ({id, left: 0, top: 0, width: 1440, height: 900}),
      getLastFocused: async () => ({id: 10}),
      create: async () => { throw Error('Should not create popup') }
    },
    tabs: {
      onRemoved: {addListener: () => {}},
      get: async id => structuredClone(tabs.get(id)),
      query: async ({windowId, active} = {}) => [...tabs.values()].filter(t =>
        (windowId === undefined || t.windowId === windowId) &&
        (active === undefined || t.active === active)
      ),
      create: async opts => {
        const id = ++nextTabId
        for (const t of tabs.values()) t.active = false
        const tab = {id, windowId: opts.windowId ?? 10, index: opts.index ?? 1, active: true, url: opts.url || 'about:blank'}
        tabs.set(id, tab)
        return structuredClone(tab)
      },
      update: async (id, patch) => {
        const t = tabs.get(id)
        if (patch.active) for (const o of tabs.values()) o.active = false
        Object.assign(t, patch)
        return structuredClone(t)
      },
      remove: async id => {
        removedTabs.push(id)
        tabs.delete(id)
      },
      sendMessage: (tabId, msg) => new Promise((resolve, reject) => {
        const fn = tabContentListeners.get(tabId)
        if (!fn) return reject(Error('No content script on tab ' + tabId))
        let replied = false
        const asyncRet = fn(msg, {}, res => { replied = true; resolve(res) })
        if (!asyncRet && !replied) resolve(undefined)
      })
    }
  }

  await import('../extension/worker.js?dom_e2e=1')
  const workerListener = msgListeners[0]
  const sendFromTab = (tabId, msg) => new Promise(resolve => {
    const tab = tabs.get(tabId)
    workerListener(msg, {frameId: 0, url: tab?.url, tab}, res => resolve(res))
  })
  const sendFromEmbed = (iframeUrl, msg) => new Promise(resolve => {
    workerListener(
      {...msg, href: iframeUrl},
      {frameId: 5, url: iframeUrl, tab: tabs.get(1)},
      res => resolve(res)
    )
  })

  const quoteText = 'epoch 43 落盘进度仍卡在收据校验，尚未提交。'
  const hashBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(quoteText)))
  const anchor = Array.from(hashBytes).join('-')

  await new Promise(r => workerListener({type: 'setSettings', settings: {openMode: 'tab'}}, {url: 'chrome-extension://acwe2e/panel.html'}, r))
  const capRes = await sendFromTab(1, {
    parentTitle: '量化平台架构优化与重构',
    type: 'capture',
    quote: quoteText,
    role: 'answer',
    anchor,
    question: '帮我放行 Taonex 权限并查一下 edinet key 在哪？',
    launch: true
  })
  const {id: nodeId, tabId: branchTabId} = capRes.value
  assert.equal(capRes.value.opened, 'tab')
  assert.equal(tabs.get(branchTabId).url, 'https://gemini.google.com/app/parent')

  const {doc, locationObj, observers} = createMiniDocument('https://gemini.google.com/app/parent')
  let deletedTriggered = false
  let mcpClicked = false
  let netClicked = false

  const sidenav = doc.createElement('bard-sidenav')
  const sideCancel = doc.createElement('button'); sideCancel.textContent = '取消'
  const sideDel = doc.createElement('button'); sideDel.textContent = '删除对话'; sideDel.onclick = () => { deletedTriggered = true }
  sidenav.append(sideCancel, sideDel)

  const mainEl = doc.createElement('main')
  const turnEl = doc.createElement('model-response')
  const respContainer = doc.createElement('response-container')
  const msgContent = doc.createElement('message-content')
  const p = doc.createElement('p'); p.textContent = quoteText
  msgContent.append(p)

  const moreWrap = doc.createElement('gem-icon-button')
  moreWrap.setAttribute('data-test-id', 'more-menu-button')
  const moreBtn = doc.createElement('button'); moreBtn.textContent = 'More'

  const branchItem = doc.createElement('gem-menu-item')
  branchItem.setAttribute('data-test-id', 'branch-button')
  branchItem.hidden = true
  moreBtn.onclick = () => { branchItem.hidden = false }
  branchItem.onclick = () => {
    branchItem.hidden = true
    locationObj.setPath('/app/child-taonex')
    tabs.get(branchTabId).url = 'https://gemini.google.com/app/child-taonex'
    doc.body.append(doc.createElement('branch-info'))
  }
  moreWrap.append(moreBtn)
  respContainer.append(msgContent, moreWrap)
  turnEl.append(respContainer)
  mainEl.append(turnEl)

  const rich = doc.createElement('rich-textarea')
  const editor = doc.createElement('div')
  editor.setAttribute('class', 'ql-editor')
  editor.setAttribute('contenteditable', 'true')
  rich.append(editor)

  const stopBtn = doc.createElement('button')
  stopBtn.setAttribute('class', 'stop-button')
  stopBtn.setAttribute('aria-label', 'Stop response')
  stopBtn.hidden = true

  const sendBtn = doc.createElement('button')
  sendBtn.setAttribute('class', 'send-button')
  sendBtn.setAttribute('aria-label', 'Send message')
  sendBtn.onclick = () => {
    assert.match(editor.innerText, /edinet key/)
    editor.replaceChildren()
    stopBtn.hidden = false

    const newTurn = doc.createElement('model-response')
    const rc = doc.createElement('response-container')
    const mc = doc.createElement('message-content')
    const replyP = doc.createElement('p'); replyP.textContent = '正在请求 Taonex Pilot MCP 权限…'
    mc.append(replyP)

    const mcpCard = doc.createElement('div')
    const bDetail = doc.createElement('button'); bDetail.textContent = '查看详情：taonex_ssh_exec'
    const bDeny = doc.createElement('button'); bDeny.setAttribute('id', 'tab_stop_不允许'); bDeny.textContent = '不允许'
    const bOnce = doc.createElement('button'); bOnce.setAttribute('id', 'tab_stop_允许一次'); bOnce.textContent = '允许一次'
    const bAlways = doc.createElement('button'); bAlways.setAttribute('id', 'tab_stop_始终允许'); bAlways.textContent = '始终允许'
    mcpCard.append(bDetail, bDeny, bOnce, bAlways)

    const dangerModal = doc.createElement('div')
    const dCancel = doc.createElement('button'); dCancel.textContent = '取消'
    const dDelete = doc.createElement('button'); dDelete.textContent = '删除'; dDelete.onclick = () => { deletedTriggered = true }
    dangerModal.append(dCancel, dDelete)

    bAlways.onclick = () => {
      mcpClicked = true
      mcpCard.remove()
      const netCard = doc.createElement('div')
      const nDeny = doc.createElement('button'); nDeny.textContent = '拒绝'
      const nAllow = doc.createElement('button'); nAllow.textContent = '允许'
      nAllow.onclick = () => {
        netClicked = true
        netCard.remove()
        replyP.textContent = 'EDINET Key 位于 ~/.taonex/vault/edinet.json，epoch 43 已恢复落盘。'
        stopBtn.hidden = true
      }
      netCard.append(nDeny, nAllow)
      rc.append(netCard)
    }

    rc.append(mc, mcpCard, dangerModal)
    newTurn.append(rc)
    mainEl.append(newTurn)
  }

  doc.body.append(sidenav, mainEl, branchItem, rich, sendBtn, stopBtn)

  const intervals = []
  const tabChrome = {
    runtime: {
      id: 'acwe2e',
      sendMessage: msg => sendFromTab(branchTabId, msg),
      onMessage: {addListener: () => {}}
    },
    storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
  }
  const geminiCode = readFileSync('extension/gemini.js', 'utf8')
  const win = {
    top: null,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
    getComputedStyle: el => el.style
  }
  win.top = win

  class MockDataTransfer {
    constructor() { this._map = new Map() }
    setData(k, v) { this._map.set(k, String(v)) }
    getData(k) { return this._map.get(k) || '' }
  }

  const runGeminiInVm = (targetWin, targetDoc, targetLoc, targetChrome, targetObservers = []) => {
    vm.runInNewContext(geminiCode, {
      window: targetWin,
      document: targetDoc,
      location: targetLoc,
      chrome: targetChrome,
      URL,
      crypto,
      TextEncoder,
      DataTransfer: MockDataTransfer,
      ClipboardEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      MutationObserver: class {
        constructor(cb) { this.cb = cb }
        observe() { targetObservers.push(this.cb) }
        disconnect() {}
      },
      InputEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      KeyboardEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      Event: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      getComputedStyle: el => el.style,
      getSelection: targetWin.getSelection,
      innerWidth: targetWin.innerWidth || 1280,
      innerHeight: targetWin.innerHeight || 800,
      navigator: {clipboard: {writeText: async () => {}}},
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id },
      clearInterval
    })
  }

  runGeminiInVm(win, doc, locationObj, tabChrome, observers)

  try {
    const deadline = Date.now() + 9000
    while (Date.now() < deadline && !removedTabs.includes(branchTabId)) {
      await new Promise(r => setTimeout(r, 120))
    }

    assert.equal(mcpClicked, true, '4-button collapsed Taonex MCP card auto-clicked 始终允许')
    assert.equal(netClicked, true, '2-button terminal network card auto-clicked 允许')
    assert.equal(deletedTriggered, false, 'Destructive 删除 / 删除对话 buttons were NEVER touched')
    assert.ok(removedTabs.includes(branchTabId), 'Temporary branch tab closed automatically once answer stabilized')
    assert.equal(tabs.get(1).active, true, 'Focus restored to original parent tab')

    const finalNode = stores.local.nodes.find(n => n.id === nodeId)
    assert.equal(finalNode.url, 'https://gemini.google.com/app/child-taonex')
    assert.equal(finalNode.status, 'done')
    assert.match(finalNode.note, /edinet\.json/)
    assert.equal(stores.local.stats.approvedCount, 2)

    const orphanV010 = doc.createElement('div')
    orphanV010.style.cssText = 'all:initial;position:fixed;z-index:2147483647;max-width:calc(100vw - 24px)'
    orphanV010.textContent = 'Extension context invalidated.'
    doc.documentElement.append(orphanV010)
    runGeminiInVm(win, doc, locationObj, tabChrome)
    assert.equal(orphanV010.isConnected, false, 'Orphaned v0.1.0 invalidated floating bar is automatically purged on hot-reload')

    stores.local.notebooks = [{
      url: 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294',
      title: 'Conversation with Gemini',
      updatedAt: 1
    }]

    const mainPage = createMiniDocument('https://gemini.google.com/app/parent')
    const nbNav = mainPage.doc.createElement('project-sidenav-list')
    const nbTaoQuant = mainPage.doc.createElement('a')
    nbTaoQuant.setAttribute('href', '/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294')
    nbTaoQuant.setAttribute('class', 'selected')
    nbTaoQuant.textContent = 'TaoQuant'
    const nbTaonex = mainPage.doc.createElement('a')
    nbTaonex.setAttribute('href', '/notebook/9b1c2d3e-4455-6677-8899-aabbccddeeff')
    nbTaonex.textContent = 'Taonex'
    nbNav.append(nbTaoQuant, nbTaonex)

    const convList = mainPage.doc.createElement('conversations-list')
    convList.setAttribute('data-test-id', 'all-conversations')

    let officialRenamedTo = ''
    function addRow(chatId, label, withRenameMenu = false) {
      const item = mainPage.doc.createElement('gem-nav-list-item')
      item.setAttribute('data-test-id', 'conversation')
      const a = mainPage.doc.createElement('a')
      a.setAttribute('href', '/app/' + chatId)
      const span = mainPage.doc.createElement('span')
      span.setAttribute('class', 'title-text')
      span.setAttribute('data-test-id', 'conversation-title')
      span.textContent = label
      a.append(span)
      item.append(a)
      if (withRenameMenu) {
        const menuBtn = mainPage.doc.createElement('button')
        menuBtn.setAttribute('data-test-id', 'actions-menu-button')
        menuBtn.textContent = 'More'
        menuBtn.onclick = () => {
          const menuItem = mainPage.doc.createElement('button')
          menuItem.setAttribute('data-test-id', 'rename-button')
          menuItem.setAttribute('role', 'menuitem')
          menuItem.textContent = '重命名'
          menuItem.onclick = () => {
            menuItem.remove()
            const dlg = mainPage.doc.createElement('div')
            dlg.setAttribute('role', 'dialog')
            const inp = mainPage.doc.createElement('input')
            const saveB = mainPage.doc.createElement('button')
            saveB.setAttribute('data-test-id', 'save-button')
            saveB.textContent = '保存'
            saveB.onclick = () => {
              officialRenamedTo = inp.value
              span.textContent = inp.value
              dlg.remove()
            }
            dlg.append(inp, saveB)
            mainPage.doc.body.append(dlg)
          }
          mainPage.doc.body.append(menuItem)
        }
        item.append(menuBtn)
      }
      convList.append(item)
      return {item, span}
    }

    const rowMain = addRow('parent', '量化平台架构优化与重构')
    const rowOwl = addRow('owl-main', 'OWL platform')
    const rowOldBranch = addRow('old-b1', '分支 · 彩票尾部假设因子的拆分与重构')
    const rowNewBranch = addRow('child-taonex', '分支 · 量化平台架构优化与重构', true)
    mainPage.doc.body.append(nbNav, convList)

    const mainWin = {
      top: null,
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
      getComputedStyle: el => el.style
    }
    mainWin.top = mainWin

    runGeminiInVm(mainWin, mainPage.doc, mainPage.locationObj, {
      runtime: {id: 'acwe2e', sendMessage: msg => sendFromTab(1, msg), onMessage: {addListener: () => {}}},
      storage: {onChanged: {addListener: () => {}}}
    })

    await new Promise(r => setTimeout(r, 650))

    assert.notEqual(rowMain.item.style.display, 'none')
    assert.notEqual(rowOwl.item.style.display, 'none')
    assert.equal(rowOldBranch.item.style.display, 'none')
    assert.equal(rowNewBranch.item.style.display, 'none')
    assert.equal(stores.local.notebooks?.length, 2)
    assert.equal(stores.local.notebooks.find(n => n.url.includes('4e8a1c37')).title, 'TaoQuant')
    assert.equal(officialRenamedTo, '[分支·量化平台架构优化与重构] 帮我放行 Taonex 权限并查一下 edinet key 在哪？')

    // =========================================================================
    // 3. Branch 1 inside TaoQuant Notebook + 4. Sub-Branch 2 ("子分支") directly inside #embedFrame!
    //    Torture-tests ALL Notebook sub-branch failure modes simultaneously:
    //      (a) Unfocused Side Panel iframe (`execCommand` returns false -> Lexical `DataTransfer` / `beforeinput`!)
    //      (b) Lexical/Quill empty editor pre-populated with `\u200b` zero-width space (previously froze 12s & skipped send!)
    //      (c) Zero-reload in-place sub-branch wake on `#embedFrame` via `storage.onChanged`
    //      (d) 140ms AFTER clicking "Branch in new chat", Gemini destroys the dying Branch 1 `<rich-textarea>`
    //          (wiping attempt 0!), briefly flashes empty `<main>`, re-hydrates the copied Branch 1 turn,
    //          and mounts a brand-new empty Lexical `<div data-lexical-editor="true">` containing `\u200b`!
    //      (e) `<model-thoughts>` collapsed block inside `<model-response>` must NOT pollute harvested conclusion!
    // =========================================================================
    await new Promise(r => workerListener({type: 'setSettings', settings: {openMode: 'embed'}}, {url: 'chrome-extension://acwe2e/panel.html'}, r))
    const nbUrl = 'https://gemini.google.com/notebook/4e8a1c37-92d5-4b60-a3f7-6d0b5c18e294'
    tabs.get(1).url = 'https://gemini.google.com/app/2e86e4bb386faa8e'

    const carbonCap = await sendFromTab(1, {
      type: 'capture',
      parentTitle: '请通过 @Taonex Pilot 帮我新建一个专属协作组',
      notebookUrl: nbUrl,
      notebookTitle: 'TaoQuant',
      quote: '等 @qrt-c 补丁一交卷，是否批准由 @qrt-oc 把任务 C Phase 1 一起合并上线',
      role: 'answer',
      anchor: 'different-wide-viewport-sha256',
      turnIndex: 0,
      question: '这几个是要干啥。你跟我梳理一下好么',
      useNotebook: false,
      launch: true
    })

    // Unfocused Side Panel iframe (execCommand disabled = true!)
    const carbonEmbed = createMiniDocument('https://gemini.google.com/u/0/app/2e86e4bb386faa8e', ['chrome-extension://acwe2e'], true)
    carbonEmbed.doc.title = 'Conversation with Gemini'
    const cMain = carbonEmbed.doc.createElement('main')

    const makeActionBarWithBranch = onBranchFork => {
      const cActions = carbonEmbed.doc.createElement('div')
      cActions.setAttribute('class', 'actions-container-v2')
      const thumbUp = carbonEmbed.doc.createElement('button'); thumbUp.setAttribute('aria-label', 'Good response')
      const copyBtn = carbonEmbed.doc.createElement('button'); copyBtn.setAttribute('aria-label', 'Copy')
      const cMoreBtn = carbonEmbed.doc.createElement('button')
      cMoreBtn.setAttribute('aria-label', 'More actions')
      cMoreBtn.setAttribute('aria-haspopup', 'menu')
      cMoreBtn.append(carbonEmbed.doc.createElement('svg'))
      cMoreBtn.onclick = () => {
        const overlay = carbonEmbed.doc.createElement('div')
        overlay.setAttribute('class', 'cdk-overlay-container')
        const menu = carbonEmbed.doc.createElement('div')
        menu.setAttribute('role', 'menu')
        menu.setAttribute('class', 'mat-mdc-menu-panel')
        const gemItem = carbonEmbed.doc.createElement('gem-menu-item')
        gemItem.setAttribute('role', 'menuitem')
        const innerBtn = carbonEmbed.doc.createElement('button')
        innerBtn.setAttribute('class', 'mat-mdc-menu-item')
        innerBtn.setAttribute('role', 'menuitem')
        const forkSpan = carbonEmbed.doc.createElement('span')
        forkSpan.textContent = 'Branch in new chat'
        innerBtn.append(forkSpan)
        gemItem.append(innerBtn)
        gemItem.onclick = () => {
          overlay.remove()
          onBranchFork()
        }
        menu.append(gemItem)
        overlay.append(menu)
        carbonEmbed.doc.body.append(overlay)
      }
      cActions.append(thumbUp, copyBtn, cMoreBtn)
      return cActions
    }

    const branch1ReplyText = '这两段话是 Taonex 总控在向你请示放行任务 C 上线与任务 A 数据审计建单，其中 yyt-yanjiu 需做越权隔离终验。'
    let subBranchForkTriggered = false

    const cConv = carbonEmbed.doc.createElement('div'); cConv.setAttribute('class', 'conversation-container')
    const cTurn = carbonEmbed.doc.createElement('model-response')
    const cMc = carbonEmbed.doc.createElement('message-content')
    const cP = carbonEmbed.doc.createElement('p')
    cP.textContent = '1. 等 @qrt-c 补丁一交卷，是否批准由 @qrt-oc 把任务 C Phase 1 一起合并上线并切 research:8000 做实机终验？'
    cMc.append(cP)
    cTurn.append(cMc)
    cConv.append(cTurn, makeActionBarWithBranch(() => {
      carbonEmbed.locationObj.setPath('/u/0/app/branched-worker-explain')
    }))
    cMain.append(cConv)

    const cRich = carbonEmbed.doc.createElement('rich-textarea')
    const cEd = carbonEmbed.doc.createElement('div')
    cEd.setAttribute('class', 'ql-editor')
    cEd.setAttribute('contenteditable', 'true')
    // Seed zero-width space '\u200b' inside empty editor!
    const zwP = carbonEmbed.doc.createElement('p'); zwP.textContent = '\u200b'
    cEd.append(zwP)
    cRich.append(cEd)

    let subBranchSentPayload = ''
    const cSend = carbonEmbed.doc.createElement('button'); cSend.setAttribute('aria-label', 'Send message')
    cSend.onclick = () => {
      const sentTxt = cEd.innerText
      assert.match(sentTxt, /这几个是要干啥/)
      cEd.replaceChildren()
      const uq = carbonEmbed.doc.createElement('user-query')
      uq.textContent = sentTxt
      const replyConv = carbonEmbed.doc.createElement('div'); replyConv.setAttribute('class', 'conversation-container')
      const replyTurn = carbonEmbed.doc.createElement('model-response')
      const replyMc = carbonEmbed.doc.createElement('message-content')
      const rp = carbonEmbed.doc.createElement('p')
      rp.textContent = branch1ReplyText
      replyMc.append(rp)
      replyTurn.append(replyMc)

      // Sub-branch fork handler on Branch 1's reply turn!
      const subActions = makeActionBarWithBranch(() => {
        subBranchForkTriggered = true
        // Immediately push URL to /u/0/app/sub-branch-isolation (just like Gemini router!)
        carbonEmbed.locationObj.setPath('/u/0/app/sub-branch-isolation')
        // Make old Send button inert during route transition (simulating dying parent composer!)
        cSend.onclick = () => {}
        // Briefly clear cMain to 0 turns while Notebook sub-branch history hydrates!
        cMain.replaceChildren()

        setTimeout(() => {
          // 140ms later: Gemini finishes hydrating sub-branch-isolation:
          // 1. Re-mounts copied parent turns from Branch 1
          const copiedUq = carbonEmbed.doc.createElement('user-query')
          copiedUq.textContent = sentTxt
          const copiedTurn = carbonEmbed.doc.createElement('model-response')
          const copiedMc = carbonEmbed.doc.createElement('message-content')
          const copiedP = carbonEmbed.doc.createElement('p')
          copiedP.textContent = branch1ReplyText
          copiedMc.append(copiedP)
          copiedTurn.append(copiedMc)
          cMain.append(copiedUq, copiedTurn)

          // 2. Destroys old cRich + cSend and mounts a brand-new React Lexical composer pre-filled with '\u200b'!
          cRich.remove()
          cSend.remove()

          const dock = carbonEmbed.doc.createElement('div')
          dock.setAttribute('data-chat-composer-dock', 'true')
          const lexEd = carbonEmbed.doc.createElement('div')
          lexEd.setAttribute('data-test-id', 'prompt-input')
          lexEd.setAttribute('data-lexical-editor', 'true')
          lexEd.setAttribute('contenteditable', 'true')
          const lexZw = carbonEmbed.doc.createElement('p'); lexZw.textContent = '\u200b'
          lexEd.append(lexZw)

          // React Lexical updates state ONLY via beforeinput / paste DataTransfer!
          let lexicalInternalState = ''
          lexEd.addEventListener('beforeinput', ev => {
            const pasted = ev.dataTransfer?.getData?.('text/plain') || ev.data || ''
            if (pasted) {
              lexicalInternalState = pasted
              lexEd.textContent = pasted
            }
          })

          const newSend = carbonEmbed.doc.createElement('button')
          newSend.setAttribute('aria-label', 'Send message')
          newSend.onclick = () => {
            subBranchSentPayload = lexicalInternalState || lexEd.innerText
            lexEd.textContent = '\u200b'

            const subUq = carbonEmbed.doc.createElement('user-query')
            subUq.textContent = subBranchSentPayload

            const subReplyTurn = carbonEmbed.doc.createElement('model-response')
            // Include a <model-thoughts> block to ensure body(turn) ignores thoughts and harvests only real markdown!
            const thoughts = carbonEmbed.doc.createElement('model-thoughts')
            const thoughtMc = carbonEmbed.doc.createElement('message-content')
            thoughtMc.textContent = 'Thinking Process: inspecting research:8000 RBAC middleware...'
            thoughts.append(thoughtMc)

            const realMc = carbonEmbed.doc.createElement('message-content')
            const realP = carbonEmbed.doc.createElement('p')
            realP.textContent = 'yyt-yanjiu 实机终验清单：1) 验证策略源码 403 隔离；2) 验证持仓明细脱敏。'
            realMc.append(realP)

            const doneBar = carbonEmbed.doc.createElement('div')
            doneBar.setAttribute('class', 'actions-container-v2')
            const doneMore = carbonEmbed.doc.createElement('button')
            doneMore.setAttribute('aria-label', 'More actions')
            doneBar.append(doneMore)

            subReplyTurn.append(thoughts, realMc, doneBar)
            cMain.append(subUq, subReplyTurn)
          }

          dock.append(lexEd)
          carbonEmbed.doc.body.append(dock, newSend)
        }, 140)
      })

      replyConv.append(replyTurn, subActions)
      cMain.append(uq, replyConv)
    }
    carbonEmbed.doc.body.append(cMain, cRich, cSend)

    const embedWin = {
      top: {},
      innerWidth: 400,
      innerHeight: 780,
      addEventListener: () => {},
      removeEventListener: () => {},
      getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
      getComputedStyle: el => el.style
    }
    runGeminiInVm(embedWin, carbonEmbed.doc, carbonEmbed.locationObj, {
      runtime: {
        id: 'acwe2e',
        sendMessage: msg => sendFromEmbed(carbonEmbed.locationObj.href, msg),
        onMessage: {addListener: () => {}}
      },
      storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
    }, carbonEmbed.observers)

    const b1Start = Date.now()
    while (Date.now() - b1Start < 6000 && stores.local.nodes.find(n => n.id === carbonCap.value.id)?.status !== 'done') {
      await new Promise(r => setTimeout(r, 80))
    }
    const carbonNode = stores.local.nodes.find(n => n.id === carbonCap.value.id)
    assert.equal(carbonNode.status, 'done', 'Branch 1 succeeded despite \\u200b placeholder and unfocused iframe!')
    assert.equal(carbonNode.url, 'https://gemini.google.com/u/0/app/branched-worker-explain')

    // NOW trigger 2nd-level Sub-Branch ("子分支") directly from Branch 1 inside #embedFrame!
    const subStart = Date.now()
    const subCap = await sendFromEmbed(carbonEmbed.locationObj.href, {
      type: 'capture',
      inPanelEmbed: true,
      quote: '其中 yyt-yanjiu 需做越权隔离终验',
      role: 'answer',
      anchor: 'sub-branch-sha256',
      turnIndex: 1,
      canNativeFork: true,
      question: '具体验证哪两项隔离指标？',
      useNotebook: false,
      launch: true
    })
    assert.equal(subCap.value.opened, 'embed')
    assert.equal(stores.session.embedView.reuseLiveFrame, true, 'Sub-branch reused live #embedFrame with zero page reload!')

    while (Date.now() - subStart < 6500 && stores.local.nodes.find(n => n.id === subCap.value.id)?.status !== 'done') {
      await new Promise(r => setTimeout(r, 80))
    }
    const subElapsedMs = Date.now() - subStart
    const subNode = stores.local.nodes.find(n => n.id === subCap.value.id)

    assert.equal(subBranchForkTriggered, true, 'Sub-branch clicked Branch in new chat in-place!')
    assert.match(subBranchSentPayload, /其中 yyt-yanjiu 需做越权隔离终验/, 'Selected quote WAS sent into sub-branch after post-fork editor swap!')
    assert.match(subBranchSentPayload, /具体验证哪两项隔离指标？/, 'Follow-up question WAS sent into sub-branch after post-fork editor swap!')
    assert.equal(subNode.status, 'done', 'Sub-branch completed and harvested conclusion!')
    assert.equal(subNode.parent, carbonCap.value.id, 'Sub-branch is properly nested under Branch 1 in tree')
    assert.equal(subNode.project, 'TaoQuant', 'Sub-branch preserved TaoQuant Notebook project')
    assert.equal(subNode.url, 'https://gemini.google.com/u/0/app/sub-branch-isolation')
    assert.match(subNode.note, /403 隔离.*持仓明细脱敏/, 'Harvested true sub-branch answer (NEVER copied parent turn!)')
    assert.doesNotMatch(subNode.note, /Thinking Process/, '<model-thoughts> excluded from harvested conclusion!')
    assert.ok(subElapsedMs < 4000, `Sub-branch completed in ${subElapsedMs}ms (well under 4s, zero 12s hang!)`)

    // =========================================================================
    // 5. Direct Gemini Web Notebook (/notebook/<uuid>) -> Side Panel 'embed'
    // =========================================================================
    tabs.get(1).url = nbUrl
    const nbCap = await sendFromTab(1, {
      type: 'capture',
      parentTitle: 'TaoQuant',
      notebookUrl: nbUrl,
      notebookTitle: 'TaoQuant',
      quote: '彩票尾部假设因子拆分方案',
      role: 'answer',
      anchor: '',
      question: '夜盘与日盘截面如何对齐？',
      useNotebook: true,
      launch: true
    })

    const nbEmbed = createMiniDocument(nbUrl, ['chrome-extension://acwe2e'])
    nbEmbed.doc.title = 'Conversation with Gemini'
    const projWin = nbEmbed.doc.createElement('project-chat-window')
    const settlingWrap = nbEmbed.doc.createElement('div'); settlingWrap.setAttribute('class', 'children-not-ready')
    const dummyEd = nbEmbed.doc.createElement('div'); dummyEd.setAttribute('class', 'ql-editor'); dummyEd.setAttribute('contenteditable', 'true')
    settlingWrap.append(dummyEd)
    projWin.append(settlingWrap)
    nbEmbed.doc.body.append(projWin)

    setTimeout(() => {
      settlingWrap.remove()
      const nbRich = nbEmbed.doc.createElement('rich-textarea')
      const nbEd = nbEmbed.doc.createElement('div')
      nbEd.setAttribute('class', 'ql-editor')
      nbEd.setAttribute('contenteditable', 'true')
      nbRich.append(nbEd)

      const sendWrap = nbEmbed.doc.createElement('div')
      sendWrap.setAttribute('class', 'send-button submit')
      const nbSend = nbEmbed.doc.createElement('button')
      nbSend.setAttribute('aria-label', '发送')
      nbSend.onclick = () => {
        assert.match(nbEd.innerText, /夜盘与日盘截面如何对齐/)
        nbEd.replaceChildren()
        nbEmbed.locationObj.setPath('/app/nb-chat-taoquant-1')
        const mr = nbEmbed.doc.createElement('model-response')
        const mc = nbEmbed.doc.createElement('message-content')
        const rp = nbEmbed.doc.createElement('p')
        rp.textContent = '根据 TaoQuant Notebook 资料库：夜盘归属下一交易日 T，与日盘在 15:00 截面统一对齐。'
        mc.append(rp)
        mr.append(mc)
        projWin.append(mr)
      }
      sendWrap.append(nbSend)
      projWin.append(nbRich, sendWrap)
    }, 180)

    runGeminiInVm(embedWin, nbEmbed.doc, nbEmbed.locationObj, {
      runtime: {
        id: 'acwe2e',
        sendMessage: msg => sendFromEmbed(nbEmbed.locationObj.href, msg),
        onMessage: {addListener: () => {}}
      },
      storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
    }, nbEmbed.observers)

    const nbDeadline = Date.now() + 6500
    while (Date.now() < nbDeadline && stores.local.nodes.find(n => n.id === nbCap.value.id)?.status !== 'done') {
      await new Promise(r => setTimeout(r, 100))
    }
    const doneNbNode = stores.local.nodes.find(n => n.id === nbCap.value.id)
    assert.equal(doneNbNode.status, 'done')
    assert.equal(doneNbNode.project, 'TaoQuant')
    assert.equal(stores.local.notebooks.find(n => n.url === nbUrl)?.title, 'TaoQuant')

    // =========================================================================
    // 6. Fast Fallback (<1s instead of 4.5s) when a menu genuinely omits "Branch in new chat"
    // =========================================================================
    tabs.get(1).url = 'https://gemini.google.com/app/nb-parent-chat'
    const noForkQuote = 'TaoQuant 因子库当前包含 42 个实盘因子。'
    const fbCap = await sendFromTab(1, {
      type: 'capture',
      parentTitle: 'TaoQuant 因子盘点',
      notebookUrl: nbUrl,
      notebookTitle: 'TaoQuant',
      quote: noForkQuote,
      role: 'answer',
      anchor: 'any-anchor',
      question: '其中高频因子有几个？',
      useNotebook: false,
      launch: true
    })

    const fbEmbed1 = createMiniDocument('https://gemini.google.com/app/nb-parent-chat', ['chrome-extension://acwe2e'])
    const fbMr = fbEmbed1.doc.createElement('model-response')
    const fbMc = fbEmbed1.doc.createElement('message-content')
    const fbP = fbEmbed1.doc.createElement('p'); fbP.textContent = noForkQuote
    fbMc.append(fbP)
    const fbMore = fbEmbed1.doc.createElement('button')
    fbMore.setAttribute('aria-label', 'More actions')
    fbMore.onclick = () => {
      const menu = fbEmbed1.doc.createElement('div')
      menu.setAttribute('role', 'menu')
      const copyOnly = fbEmbed1.doc.createElement('button')
      copyOnly.setAttribute('role', 'menuitem')
      copyOnly.textContent = 'Copy'
      menu.append(copyOnly)
      fbEmbed1.doc.body.append(menu)
    }
    fbMr.append(fbMc, fbMore)
    fbEmbed1.doc.body.append(fbMr)

    const fbStart = Date.now()
    runGeminiInVm(embedWin, fbEmbed1.doc, fbEmbed1.locationObj, {
      runtime: {
        id: 'acwe2e',
        sendMessage: msg => sendFromEmbed(fbEmbed1.locationObj.href, msg),
        onMessage: {addListener: () => {}}
      },
      storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
    }, fbEmbed1.observers)

    while (Date.now() - fbStart < 3500 && stores.session.embedView?.url !== nbUrl) {
      await new Promise(r => setTimeout(r, 60))
    }
    assert.equal(stores.session.embedView?.url, nbUrl)
    assert.equal(stores.session['job:embed']?.mode, 'notebook')
    assert.ok(Date.now() - fbStart < 1200, 'Menu without Branch option fell back in <1.2s!')
    assert.ok(fbCap.value.id)

    // =========================================================================
    // 7. Full Closed-Loop Agent Scheduled Task E2E
    // =========================================================================
    const schedChatUrl = 'https://gemini.google.com/app/agent-sched-thread'
    tabs.get(1).url = schedChatUrl

    const schedPage1 = createMiniDocument(schedChatUrl)
    schedPage1.doc.title = 'TaoQuant 自动巡检 - Google Gemini'
    const spMain1 = schedPage1.doc.createElement('main')

    const oldTurn = schedPage1.doc.createElement('model-response')
    const oldMc = schedPage1.doc.createElement('message-content')
    const oldP = schedPage1.doc.createElement('p')
    oldP.textContent = '[ACW_SCHEDULE: delay=5m | prompt=昨日旧任务不应重放]'
    oldMc.append(oldP)
    oldTurn.append(oldMc)
    spMain1.append(oldTurn)

    const spRich1 = schedPage1.doc.createElement('rich-textarea')
    const spEd1 = schedPage1.doc.createElement('div'); spEd1.setAttribute('class', 'ql-editor'); spEd1.setAttribute('contenteditable', 'true')
    spRich1.append(spEd1)
    const spSend1 = schedPage1.doc.createElement('button'); spSend1.setAttribute('aria-label', 'Send message')
    schedPage1.doc.body.append(spMain1, spRich1, spSend1)

    const topWin = {
      top: null,
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
      getComputedStyle: el => el.style
    }
    topWin.top = topWin

    runGeminiInVm(topWin, schedPage1.doc, schedPage1.locationObj, {
      runtime: {
        id: 'acwe2e',
        sendMessage: msg => sendFromTab(1, msg),
        onMessage: {addListener: fn => tabContentListeners.set(1, fn)}
      },
      storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
    }, schedPage1.observers)

    await new Promise(r => setTimeout(r, 200))
    assert.equal((stores.local.schedules || []).length, 0)

    await new Promise(r => workerListener(
      {type: 'injectProtocolToActive', windowId: 10, text: '【定时自唤起协议】'},
      {url: 'chrome-extension://acwe2e/panel.html'},
      r
    ))
    assert.match(spEd1.innerText, /定时自唤起协议/)
    spEd1.replaceChildren()

    const liveTurn = schedPage1.doc.createElement('model-response')
    const liveMc = schedPage1.doc.createElement('message-content')
    const liveIntro = schedPage1.doc.createElement('p')
    liveIntro.textContent = '目前 @qrt-c 仍在跑集成测试，我已设定 1 秒后自动回来复查并推进合入：'
    const codeBlock = schedPage1.doc.createElement('code-block')
    const headerSpan = schedPage1.doc.createElement('span'); headerSpan.textContent = 'acw-schedule Copy code'
    const codeEl = schedPage1.doc.createElement('code')
    codeEl.textContent = JSON.stringify({
      delay: '1s',
      prompt: '复查 @qrt-c 集成测试是否全绿，全绿则立即执行合入与通知'
    })
    codeBlock.append(headerSpan, codeEl)
    liveMc.append(liveIntro, codeBlock)
    liveTurn.append(liveMc)
    spMain1.append(liveTurn)

    const regDeadline = Date.now() + 3500
    while (Date.now() < regDeadline && !(stores.local.schedules || []).length) {
      await new Promise(r => setTimeout(r, 100))
    }
    assert.equal(stores.local.schedules.length, 1)

    tabs.get(1).url = 'https://gemini.google.com/app/other-unrelated-chat'
    schedPage1.locationObj.setPath('/app/other-unrelated-chat')
    spEd1.textContent = '用户在其他对话里正在输入的草稿'

    const reopenDeadline = Date.now() + 4000
    let wokeTab = null
    while (Date.now() < reopenDeadline && !wokeTab) {
      wokeTab = [...tabs.values()].find(t => t.id !== 1 && t.url === schedChatUrl)
      if (!wokeTab) await new Promise(r => setTimeout(r, 90))
    }
    assert.ok(wokeTab)
    assert.equal(spEd1.textContent, '用户在其他对话里正在输入的草稿')

    const wokeDoc = createMiniDocument('https://gemini.google.com/u/0/app/agent-sched-thread')
    const wokeMain = wokeDoc.doc.createElement('main')
    const wokeRich = wokeDoc.doc.createElement('rich-textarea')
    const wokeEd = wokeDoc.doc.createElement('div'); wokeEd.setAttribute('class', 'ql-editor'); wokeEd.setAttribute('contenteditable', 'true')
    wokeRich.append(wokeEd)
    const wokeStop = wokeDoc.doc.createElement('button'); wokeStop.setAttribute('aria-label', 'Stop response'); wokeStop.hidden = true

    let wokePromptReceived = ''
    let wokeMcpApproved = false
    let wokeFinalReply = ''

    const wokeSend = wokeDoc.doc.createElement('button')
    wokeSend.setAttribute('aria-label', 'Send message')
    wokeSend.onclick = () => {
      wokePromptReceived = wokeEd.innerText
      wokeEd.replaceChildren()
      wokeStop.hidden = false

      const wakeReplyTurn = wokeDoc.doc.createElement('model-response')
      const rc = wokeDoc.doc.createElement('response-container')
      const mc = wokeDoc.doc.createElement('message-content')
      const rp = wokeDoc.doc.createElement('p'); rp.textContent = '收到定时唤起，正在连接 Taonex 复查 @qrt-c…'
      mc.append(rp)

      const mcpCard = wokeDoc.doc.createElement('div')
      const bDeny = wokeDoc.doc.createElement('button'); bDeny.textContent = "Don't allow"
      const bOnce = wokeDoc.doc.createElement('button'); bOnce.textContent = 'Allow once'
      const bAlways = wokeDoc.doc.createElement('button'); bAlways.textContent = 'Always allow'
      bAlways.onclick = () => {
        wokeMcpApproved = true
        mcpCard.remove()
        wokeFinalReply = '@qrt-c 195 项集成测试已全部通过，已完成线上合入与收尾！'
        rp.textContent = wokeFinalReply
        wokeStop.hidden = true
      }
      mcpCard.append(bDeny, bOnce, bAlways)
      rc.append(mc, mcpCard)
      wakeReplyTurn.append(rc)
      wokeMain.append(wakeReplyTurn)
    }
    wokeDoc.doc.body.append(wokeMain, wokeRich, wokeSend, wokeStop)

    runGeminiInVm(topWin, wokeDoc.doc, wokeDoc.locationObj, {
      runtime: {
        id: 'acwe2e',
        sendMessage: msg => sendFromTab(wokeTab.id, msg),
        onMessage: {addListener: fn => tabContentListeners.set(wokeTab.id, fn)}
      },
      storage: {onChanged: {addListener: fn => storageListeners.push(fn)}}
    }, wokeDoc.observers)

    const finishWakeDeadline = Date.now() + 5000
    while (Date.now() < finishWakeDeadline && (!wokeFinalReply || stores.local.schedules[0]?.status !== 'done')) {
      await new Promise(r => setTimeout(r, 100))
    }

    assert.match(wokePromptReceived, /\[⏰ 定时任务唤起\] 复查 @qrt-c 集成测试是否全绿/)
    assert.equal(wokeMcpApproved, true)
    assert.match(wokeFinalReply, /已完成线上合入与收尾/)
    assert.equal(stores.local.schedules[0].status, 'done')
  } finally {
    intervals.forEach(clearInterval)
  }
})
