import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

/**
 * Minimal standards-compliant DOM harness to run unmodified extension/gemini.js
 * and extension/idle-shim.js end-to-end against real extension/worker.js.
 */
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
    const evt = {type: 'click', isTrusted: true, button: 0, preventDefault() {}, stopPropagation() {}, composedPath: () => [this]}
    if (this.onclick) this.onclick(evt)
    for (const fn of (this.listeners.get('click') || [])) fn(evt)
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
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
    const rawVal = quotedVal ?? bareVal ?? ""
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

function createMiniDocument(initialUrl) {
  const observers = []
  let loc = new URL(initialUrl)
  const doc = {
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
      if (cmd === 'insertText' && doc.activeElement) {
        doc.activeElement.textContent = (doc.activeElement.textContent || '') + val
        return true
      }
      return false
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, [])
      doc.listeners.get(type).push(fn)
    },
    querySelectorAll: sel => doc.documentElement.querySelectorAll(sel),
    querySelector: sel => doc.documentElement.querySelector(sel)
  }
  doc.documentElement = new MiniNode('html', doc)
  doc.body = new MiniNode('body', doc)
  doc.documentElement.append(doc.body)

  const locationObj = {
    get href() { return loc.href },
    get origin() { return loc.origin },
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

test('gemini.js + worker.js full DOM E2E: native fork, auto-send, 4-button MCP + 2-button terminal auto-approve, destructive guard, answer sync & auto-close tab', async () => {
  // 1. Boot real worker.js with Chrome MV3 mock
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

  globalThis.chrome = {
    runtime: {
      id: 'acwe2e',
      getURL: p => `chrome-extension://acwe2e/${p}`,
      onMessage: {addListener: fn => msgListeners.push(fn)},
      onInstalled: {addListener: () => {}}
    },
    scripting: {executeScript: async () => {}},
    sidePanel: {setPanelBehavior: () => {}, open: async () => {}},
    declarativeNetRequest: {updateSessionRules: async () => {}},
    storage: {
      local: makeArea('local'),
      session: makeArea('session'),
      onChanged: {addListener: fn => storageListeners.push(fn)}
    },
    windows: {get: async id => ({id, left: 0, top: 0, width: 1440, height: 900}), create: async () => { throw Error('Should not create popup') }},
    tabs: {
      onRemoved: {addListener: () => {}},
      get: async id => structuredClone(tabs.get(id)),
      query: async ({windowId, active}) => [...tabs.values()].filter(t => t.windowId === windowId && (active === undefined || t.active === active)),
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
      }
    }
  }

  await import('../extension/worker.js?dom_e2e=1')
  const workerListener = msgListeners[0]
  const sendFromTab = (tabId, msg) => new Promise((resolve, reject) => {
    const tab = tabs.get(tabId)
    workerListener(msg, {frameId: 0, url: tab?.url, tab}, res => resolve(res))
  })

  // Compute exact SHA-256 anchor matching gemini.js fingerprint()
  const quoteText = 'epoch 43 落盘进度仍卡在收据校验，尚未提交。'
  const hashBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(quoteText)))
  const anchor = Array.from(hashBytes).join('-')

  // Set openMode:'tab' to verify tab auto-close, while also testing official rename & left-sidebar folding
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

  // 2. Build realistic Gemini DOM in the newly opened branch tab and execute unmodified extension/gemini.js!
  const {doc, locationObj, observers} = createMiniDocument('https://gemini.google.com/app/parent')
  let deletedTriggered = false
  let mcpClicked = false
  let netClicked = false

  // Dangerous sidebar button (must NEVER be clicked)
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

    // Mount new streaming response containing:
    // (a) 4-button collapsed Taonex MCP card
    // (b) dangerous [取消, 删除] dialog that MUST NOT be clicked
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
      // Next, mount 2-button terminal network permission card [拒绝, 允许]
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

  // Execute unmodified extension/gemini.js in isolated VM wired to worker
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
    getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
    getComputedStyle: el => el.style
  }
  win.top = win

  vm.runInNewContext(geminiCode, {
    window: win,
    document: doc,
    location: locationObj,
    chrome: tabChrome,
    crypto,
    TextEncoder,
    MutationObserver: class {
      constructor(cb) { this.cb = cb }
      observe() { observers.push(this.cb) }
    },
    InputEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
    KeyboardEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
    Event: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
    getComputedStyle: el => el.style,
    getSelection: win.getSelection,
    innerWidth: 1280,
    innerHeight: 800,
    navigator: {clipboard: {writeText: async () => {}}},
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id },
    clearInterval
  })

  try {
    // Wait for full autonomous cycle: fork -> auto-fill -> auto-send -> 2x permission click -> 3.5s safety cooldown + 1.6s answer settle -> complete & auto-close tab
    const deadline = Date.now() + 9000
    while (Date.now() < deadline && !removedTabs.includes(branchTabId)) {
      await new Promise(r => setTimeout(r, 150))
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

    // Verify hot-reload takeover purges orphaned v0.1.0 "Extension context invalidated." bar without refreshing tab
    const orphanV010 = doc.createElement('div')
    orphanV010.style.cssText = 'all:initial;position:fixed;z-index:2147483647;max-width:calc(100vw - 24px)'
    orphanV010.textContent = 'Extension context invalidated.'
    doc.documentElement.append(orphanV010)
    assert.equal(orphanV010.isConnected, true)

    vm.runInNewContext(geminiCode, {
      window: win,
      document: doc,
      location: locationObj,
      chrome: tabChrome,
      crypto,
      TextEncoder,
      MutationObserver: class { observe() {} disconnect() {} },
      InputEvent: class {},
      KeyboardEvent: class {},
      Event: class {},
      getComputedStyle: el => el.style,
      getSelection: win.getSelection,
      innerWidth: 1280,
      innerHeight: 800,
      navigator: {clipboard: {writeText: async () => {}}},
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id },
      clearInterval
    })
        assert.equal(orphanV010.isConnected, false, 'Orphaned v0.1.0 invalidated floating bar is automatically purged on hot-reload')

    // Verify Gemini left-sidebar branch folding + official conversation rename on main tab!
    const mainPage = createMiniDocument('https://gemini.google.com/app/parent')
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
    mainPage.doc.body.append(convList)

    const mainWin = {
      top: null,
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: () => {},
      getSelection: () => ({rangeCount: 0, isCollapsed: true, removeAllRanges() {}, addRange() {}}),
      getComputedStyle: el => el.style
    }
    mainWin.top = mainWin
    // Add getElementById support for fold bar lookup
    mainPage.doc.getElementById = id => mainPage.doc.querySelector('#' + id)

    vm.runInNewContext(geminiCode, {
      window: mainWin,
      document: mainPage.doc,
      location: mainPage.locationObj,
      chrome: {
        runtime: {id: 'acwe2e', sendMessage: msg => sendFromTab(1, msg), onMessage: {addListener: () => {}}},
        storage: {onChanged: {addListener: () => {}}}
      },
      crypto,
      TextEncoder,
      MutationObserver: class { observe() {} disconnect() {} },
      InputEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      KeyboardEvent: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      Event: class { constructor(type, init = {}) { Object.assign(this, {type}, init) } },
      getComputedStyle: el => el.style,
      getSelection: mainWin.getSelection,
      innerWidth: 1440,
      innerHeight: 900,
      navigator: {clipboard: {writeText: async () => {}}},
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id },
      clearInterval
    })

    await new Promise(r => setTimeout(r, 700))

    // Main conversations remain visible; cluttered branch conversations are folded!
    assert.notEqual(rowMain.item.style.display, 'none', 'Active/main conversation remains visible')
    assert.notEqual(rowOwl.item.style.display, 'none', 'Other main conversation remains visible')
    assert.equal(rowOldBranch.item.style.display, 'none', 'Legacy 分支 · ... row is neatly folded')
    assert.equal(rowNewBranch.item.style.display, 'none', 'Tracked side-branch row is neatly folded')
    const foldBar = mainPage.doc.getElementById('acw-sidebar-fold-bar')
    assert.ok(foldBar, 'Collapsible branch summary pill mounted in left sidebar')
    assert.match(foldBar.textContent, /已折叠收纳 2 条侧边分支/)

    // Official Gemini rename executed automatically with [分支·原对话] prefix!
    assert.equal(officialRenamedTo, '[分支·量化平台架构优化与重构] 帮我放行 Taonex 权限并查一下 edinet key 在哪？')
    assert.equal(stores.local.nodes.find(n => n.id === nodeId).renamed, true)

    // Clicking the fold bar expands the folded side branches on demand
    foldBar.click()
    assert.equal(rowNewBranch.item.style.display, '', 'Clicking fold pill expands side branches')
  } finally {
    intervals.forEach(clearInterval)
  }
})
