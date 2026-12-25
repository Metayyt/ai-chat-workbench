(() => {
  const INSTANCE_ID = crypto.randomUUID()
  if (document.documentElement) {
    if (!document.documentElement.dataset) document.documentElement.dataset = {}
    document.documentElement.dataset.acwInstance = INSTANCE_ID
  }

  let isEmbeddedFrame = false
  try { isEmbeddedFrame = window.top !== window } catch { isEmbeddedFrame = true }
  const extOrigin = chrome?.runtime?.id ? 'chrome-extension://' + chrome.runtime.id : ''
  const ancestors = location.ancestorOrigins
  const isPanelEmbed = isEmbeddedFrame && (
    !ancestors || ancestors.length === 0 || (extOrigin && ancestors[0] === extOrigin)
  )

  const isNotebookLmHost = /^(notebook|notebooklm)\.google\.com$/i.test(location.hostname || '')
  const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g
  const GENERIC_TITLE_RE = /^(Google\s+Gemini|Gemini|Conversation\s+with\s+Gemini|Chat\s+with\s+Gemini|Gemini\s+Notebook|NotebookLM|New\s+chat|Untitled|新对话|新對話|与\s*Gemini\s*的对话)$/i
  const ANSWER_SEL = 'model-response, section[data-test-id="model-response"], response-container, [data-test-id="model-response"], chat-panel [data-role="assistant"], chat-panel .to-user-container, chat-panel .assistant-message, chat-panel .chat-message-assistant'
  const QUESTION_SEL = 'user-query, user-query-content, .user-query-container, section[data-test-id="user-query"], [data-test-id="user-query"], [data-testid*="user-query" i], [data-testid*="user-message" i], [data-message-author-role="user"], chat-panel [data-role="user"], chat-panel .from-user-container, chat-panel .user-message, chat-panel .chat-message-user'
  const ACTION_BAR_SEL = 'message-actions, .message-actions, .actions-container-v2, .buttons-container-v2, [data-testid="chat-response-action-bar"]'
  const NOTEBOOK_PASSAGE_ZONE = 'project-chat-window, chat-panel, source-panel, .source-guide, .source-content'
  const EXCLUDE_APPROVAL_ZONE = 'bard-sidenav, conversations-list, project-sidenav-list, nav, header, rich-textarea, query-box, [role="navigation"], [role="menu"], [role="listbox"]'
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

  const stripZeroWidth = s => (typeof s === 'string' ? s.replace(ZERO_WIDTH_RE, '') : '')
  const normalize = s => stripZeroWidth(s || '').replace(/\s+/g, ' ').trim()
  const compact = s => stripZeroWidth(s || '').replace(/\s+/g, '')
  const body = turn => {
    if (!turn) return turn
    // Prefer the main markdown answer container over collapsed <model-thoughts> headers when present
    const candidates = [...(turn.querySelectorAll?.('message-content, .model-response-text, .markdown, .message-text-content') || [])]
    const nonThought = candidates.find(el => !el.closest?.('model-thoughts, thought-panel, .model-thoughts, [data-test-id*="thought" i]'))
    return nonThought || candidates[0] || turn
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const chatIdOfPath = p => {
    const m = (p || '').match(/^\/(?:u\/\d+\/)?(?:app\/([\w-]+)|notebook\/[\w-]+\/(?:(?:app|c|chat)\/)?([\w-]+)|gem\/[\w-]+\/(?:(?:app|c|chat)\/)?([\w-]+))\/?$/)
    return m ? (m[1] || m[2] || m[3] || '') : ''
  }
  const path = () => location.origin + location.pathname.replace(/\/$/, '')
  const accountPrefix = () => (location.pathname.match(/^(\/u\/\d+)(?:\/|$)/)?.[1] || '')
  const isSavedChatPath = () => Boolean(chatIdOfPath(location.pathname))
  const isNotebookPath = () => /^\/(u\/\d+\/)?notebook\/[\w-]+(?:\/(?:(?:app|c|chat)\/)?[\w-]+)?\/?$/.test(location.pathname)

  let settings = {
    openMode: 'embed',
    backgroundTab: false,
    autoSubmit: true,
    autoCloseTab: true,
    permissionPolicy: 'always',
    autoRenameBranch: true,
    branchPrefix: '分支',
    foldSidebarBranches: true
  }
  let trackedBranches = new Map()
  let sidebarExpandedManual = false
  let renameBusy = false
  const renameAttemptedIds = new Set()
  let lastNotebooksDigest = ''
  let lastSyncedEmbedHref = ''
  let activeJobToken = ''
  let pageUnloading = false
  let lastMouseX = 200
  let lastMouseY = 200

  let lastApprovalAt = 0
  let bubble = null
  let bubbleFocused = false
  let destroyed = false
  const clickedButtons = new WeakMap()
  const pendingVerify = new WeakSet()

  window.addEventListener?.('beforeunload', () => { pageUnloading = true })
  window.addEventListener?.('pagehide', () => { pageUnloading = true })
  window.addEventListener?.('message', ev => {
    if (!isPanelEmbed || !isAlive() || pageUnloading) return
    if (!extOrigin || ev.origin !== extOrigin) return
    const d = ev.data
    if (d && d.source === 'acw-panel') {
      if (d.type === 'ACW_EMBED_WAKE') {
        checkAndRunHello()
        checkPendingWake()
      } else if (d.type === 'ACW_STATE_UPDATED') {
        refreshRuntimeState()
      }
    }
  })

  function smartClick(el) {
    if (!el) return
    try {
      el.dispatchEvent(new Event('pointerdown', {bubbles: true, cancelable: true}))
      el.dispatchEvent(new Event('mousedown', {bubbles: true, cancelable: true}))
      el.dispatchEvent(new Event('mouseup', {bubbles: true, cancelable: true}))
    } catch {}
    el.click()
  }

  function dedupeInnermost(elements) {
    return elements.filter(el => !elements.some(other => other !== el && el.contains?.(other)))
  }

  function purgeStaleSurfaces() {
    const rootEl = document.documentElement
    if (!rootEl?.children) return
    for (const el of [...rootEl.children]) {
      if (el.tagName !== 'DIV') continue
      const owner = el.dataset?.acwOwner || el.getAttribute?.('data-acw-owner')
      const css = el.style?.cssText || el.getAttribute?.('style') || ''
      const looksLikeWorkbenchBar = Boolean(owner) || (css.includes('2147483647') && css.includes('calc(100vw - 24px)'))
      if (looksLikeWorkbenchBar && owner !== INSTANCE_ID) {
        el.remove()
      }
    }
    const staleToggle = document.getElementById?.('acw-sidebar-fold-bar')
    if (staleToggle && staleToggle.getAttribute('data-acw-owner') !== INSTANCE_ID) {
      staleToggle.remove()
    }
  }

  function isAlive() {
    if (destroyed) return false
    try {
      if (!chrome?.runtime?.id) {
        teardown()
        return false
      }
      const activeId = document.documentElement?.dataset?.acwInstance
      if (activeId && activeId !== INSTANCE_ID) {
        teardown()
        return false
      }
      return true
    } catch {
      teardown()
      return false
    }
  }

  let approvalObserver = null
  let approvalInterval = null
  function teardown() {
    if (destroyed) return
    destroyed = true
    bubble?.remove()
    bubble = null
    if (approvalObserver) {
      try { approvalObserver.disconnect() } catch {}
      approvalObserver = null
    }
    if (approvalInterval) {
      clearInterval(approvalInterval)
      approvalInterval = null
    }
    document.removeEventListener?.('mouseup', onMouseUp)
    document.removeEventListener?.('keyup', onKeyUp)
    window.removeEventListener?.('scroll', onScroll, true)
  }

  purgeStaleSurfaces()

  async function fingerprint(turn) {
    const data = new TextEncoder().encode(normalize(body(turn).innerText || body(turn).textContent || ''))
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).join('-')
  }

  async function request(type, fields = {}) {
    if (!isAlive()) throw Error('扩展已热更新，请重新选段或刷新此页面')
    let result
    try {
      result = await chrome.runtime.sendMessage({
        type,
        href: location.href,
        inPanelEmbed: isPanelEmbed,
        instanceId: INSTANCE_ID,
        ...fields
      })
    } catch (err) {
      if (/Extension context invalidated/i.test(String(err?.message || err))) {
        teardown()
        throw Error('插件刚完成更新，请刷新一次当前页面即可继续使用')
      }
      throw err
    }
    if (result?.error) throw Error(result.error)
    return result?.value
  }

  function extractChatIdFromHref(href) {
    if (typeof href !== 'string') return ''
    try {
      const p = href.startsWith('http') ? new URL(href).pathname : href.split(/[?#]/)[0]
      const cId = chatIdOfPath(p)
      if (cId) return cId
    } catch {}
    const m = href.match(/\/(?:app|gem\/[\w-]+|notebook\/[\w-]+)\/(?:(?:app|c|chat)\/)?([\w-]+)(?:\/|\?|#|$)/)
    return m ? m[1] : ''
  }

  function extractNotebookIdFromHref(href) {
    if (typeof href !== 'string') return ''
    const m = href.match(/\/notebook\/([\w-]{3,128})(?:\/|\?|#|$)/)
    return m ? m[1] : ''
  }

  function buildGeminiNotebookUrl(nbId) {
    if (!nbId) return ''
    return 'https://gemini.google.com' + accountPrefix() + '/notebook/' + nbId
  }

  function cleanDisplayTitle(raw) {
    const t = normalize(raw || '')
      .replace(/\s*[-–—|·]\s*Google\s+Gemini\s*$/i, '')
      .replace(/\s*[-–—|·]\s*Gemini\s+Notebook\s*$/i, '')
      .replace(/\s*[-–—|·]\s*NotebookLM\s*$/i, '')
      .replace(/\s*[-–—|·]\s*Gemini\s*$/i, '')
      .trim()
    return (!t || GENERIC_TITLE_RE.test(t)) ? '' : t
  }

  function readNotebookHeading() {
    const heading = document.querySelector(
      'project-chat-window h1, project-chat-window [data-test-id="notebook-title"], .notebook-title, notebook-header h1, [data-test-id="project-title"], project-header [data-test-id*="title" i]'
    )
    if (heading) {
      const txt = cleanDisplayTitle(heading.innerText || heading.textContent || '')
      if (txt) return txt
    }
    const titleInput = document.querySelector('notebook-header input, input.title-input')
    if (titleInput?.value) {
      const txt = cleanDisplayTitle(titleInput.value)
      if (txt) return txt
    }
    return ''
  }

  function isLinkMarkedActive(anchor) {
    if (!anchor) return false
    const check = el => {
      if (!el || el === document.body) return false
      if (el.getAttribute?.('aria-current') === 'page' || el.getAttribute?.('aria-selected') === 'true') return true
      const cls = el.className || el.getAttribute?.('class') || ''
      return /\b(selected|active|is-active|current|mdc-list-item--activated|mat-mdc-list-item-active)\b/i.test(String(cls))
    }
    return check(anchor) || check(anchor.parentElement) || check(anchor.closest?.('gem-nav-list-item, li, [role="listitem"], [data-test-id]'))
  }

  function collectNotebooksOnPage() {
    const byId = new Map()
    const selectors = [
      'project-sidenav-list a[href*="/notebook/"]',
      '[data-test-id="notebooks-expandable-section"] a[href*="/notebook/"]',
      '[storagekey="notebooks"] a[href*="/notebook/"]',
      'bard-sidenav a[href*="/notebook/"]',
      'top-bar-actions a[href*="/notebook/"]',
      'project-header a[href*="/notebook/"]',
      'main header a[href*="/notebook/"]',
      'a[href*="/notebook/"]'
    ].join(', ')
    for (const a of document.querySelectorAll(selectors)) {
      const nbId = extractNotebookIdFromHref(a.getAttribute('href') || '')
      if (!nbId) continue
      const labelNode = a.querySelector('.title-text, [data-test-id="notebook-title"], span') || a
      const rawTitle = cleanDisplayTitle(labelNode.innerText || labelNode.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '')
      if (/^(new notebook|新建笔记本|all notebooks|所有笔记本)$/i.test(rawTitle)) continue
      const existing = byId.get(nbId)
      const inHeader = Boolean(a.closest?.('top-bar-actions, project-header, main header'))
      const active = inHeader || isLinkMarkedActive(a)
      if (!existing) {
        byId.set(nbId, {
          id: nbId,
          title: rawTitle || `Notebook ${nbId.slice(0, 6)}`,
          url: buildGeminiNotebookUrl(nbId),
          active
        })
      } else {
        if (active) existing.active = true
        if (/^Notebook\s+/i.test(existing.title) && rawTitle) existing.title = rawTitle
      }
    }

    const currentNbId = extractNotebookIdFromHref(location.pathname)
    if (currentNbId) {
      const heading = readNotebookHeading()
      const prev = byId.get(currentNbId)
      byId.set(currentNbId, {
        id: currentNbId,
        title: heading || prev?.title || `Notebook ${currentNbId.slice(0, 6)}`,
        url: buildGeminiNotebookUrl(currentNbId),
        active: true
      })
    }
    return [...byId.values()]
  }

  function detectActiveNotebook() {
    const all = collectNotebooksOnPage()
    const pathNbId = extractNotebookIdFromHref(location.pathname)
    if (pathNbId) {
      const hit = all.find(x => x.id === pathNbId)
      const hasSubChat = Boolean(chatIdOfPath(location.pathname))
      return {
        id: pathNbId,
        title: cleanDisplayTitle(hit?.title || readNotebookHeading()) || 'Notebook',
        url: buildGeminiNotebookUrl(pathNbId),
        onNotebookPage: !hasSubChat
      }
    }
    const activeInSidebar = all.find(x => x.active)
    if (activeInSidebar) {
      return {
        id: activeInSidebar.id,
        title: cleanDisplayTitle(activeInSidebar.title) || 'Notebook',
        url: activeInSidebar.url,
        onNotebookPage: false
      }
    }
    return null
  }

  function syncNotebooksToWorker() {
    if (!isAlive()) return
    const list = collectNotebooksOnPage()
      .map(({id, title, url}) => ({id, title: cleanDisplayTitle(title), url}))
      .filter(x => x.id && x.url)
    if (!list.length) return
    const digest = JSON.stringify(list)
    if (digest === lastNotebooksDigest) return
    lastNotebooksDigest = digest
    request('syncNotebooks', {notebooks: list}).catch(() => {})
  }

  function syncEmbedLocationIfNeeded() {
    if (!isPanelEmbed || !isAlive()) return
    if (location.href !== lastSyncedEmbedHref) {
      lastSyncedEmbedHref = location.href
      request('embedUrlSync', {url: location.href}).catch(() => {})
    }
  }

  function isSidebarBranchTitle(rawTitle) {
    if (typeof rawTitle !== 'string') return false
    const t = normalize(rawTitle)
    return /^(?:⑂\s*)?(?:\[(?:分支|侧边|侧边分支|Branch)(?:[\]·•:\s\-]|$)|(?:分支|侧边分支|Branch)\s*[·•:])/i.test(t)
  }

  function getCurrentChatTitle() {
    const nbHeading = readNotebookHeading()
    if (isNotebookPath() && !chatIdOfPath(location.pathname) && nbHeading) return nbHeading

    const currentId = extractChatIdFromHref(location.pathname)
    if (currentId) {
      const links = [...document.querySelectorAll('bard-sidenav a[href*="/app/"], conversations-list a[href*="/app/"], project-chat-window a[href*="/app/"]')]
      const hit = links.find(a => extractChatIdFromHref(a.getAttribute('href') || '') === currentId)
      if (hit) {
        const titleNode = hit.querySelector('[data-test-id="conversation-title"], .title-text') || hit
        const txt = cleanDisplayTitle(titleNode.innerText || titleNode.textContent || hit.getAttribute('aria-label') || '')
        if (txt) return txt
      }
    }
    const headerTitle = document.querySelector('[data-test-id="conversation-title-button"], top-bar-actions .conversation-title, .conversation-title-text')
    if (headerTitle) {
      const txt = cleanDisplayTitle(headerTitle.innerText || headerTitle.textContent || '')
      if (txt) return txt
    }
    const docTitle = cleanDisplayTitle(document.title || '')
    if (docTitle) return docTitle
    return nbHeading || ''
  }

  function setTrackedBranches(list = []) {
    const map = new Map()
    for (const item of (Array.isArray(list) ? list : [])) {
      const cid = item.chatId || extractChatIdFromHref(item.url || '')
      if (cid) map.set(cid, item)
    }
    trackedBranches = map
  }

  async function tryOfficialRename(targetChatId, desiredTitle, nodeId = '') {
    if (isNotebookLmHost || !settings.autoRenameBranch || !desiredTitle || !targetChatId || renameBusy) return false
    if (renameAttemptedIds.has(targetChatId)) return false
    const active = document.activeElement
    if (active && active.closest?.('rich-textarea, input, textarea, [contenteditable="true"]')) return false
    if (document.querySelector('[role="menu"], [role="dialog"], mat-dialog-container')) return false

    const links = [...document.querySelectorAll('bard-sidenav a[href*="/app/"], conversations-list a[href*="/app/"]')]
    const link = links.find(a => extractChatIdFromHref(a.getAttribute('href') || '') === targetChatId)
    const titleEl = link ? (link.querySelector('[data-test-id="conversation-title"], .title-text') || link) : null
    if (link && titleEl) {
      const isLocalPreview = titleEl.getAttribute?.('data-acw-local-preview') === '1'
      const existingTxt = normalize(titleEl.textContent || '')
      if (!isLocalPreview && existingTxt === desiredTitle) {
        renameAttemptedIds.add(targetChatId)
        if (nodeId) request('markRenamed', {id: nodeId, url: location.href}).catch(() => {})
        return true
      }
    }

    const row = link?.closest('gem-nav-list-item, [data-test-id="conversation"]') || link?.parentElement
    let temporarilyUnhidden = false
    if (row && row.style?.display === 'none') {
      row.style.display = ''
      temporarilyUnhidden = true
    }

    let menuTrigger = null
    if (row) {
      try {
        row.dispatchEvent(new Event('mouseenter', {bubbles: true}))
        row.dispatchEvent(new Event('mouseover', {bubbles: true}))
      } catch {}
      menuTrigger = row.querySelector('[data-test-id="actions-menu-button"], [data-test-id="conversation-actions-menu-icon-button"], button[aria-haspopup="menu"]') ||
        row.parentElement?.querySelector('[data-test-id="actions-menu-button"], [data-test-id="conversation-actions-menu-icon-button"]')
    }
    if (!menuTrigger && extractChatIdFromHref(location.pathname) === targetChatId) {
      menuTrigger = document.querySelector(
        'top-bar-actions [data-test-id="actions-menu-button"], top-bar-actions [data-test-id="conversation-actions-menu-icon-button"], top-bar-actions button[aria-haspopup="menu"]'
      )
    }
    if (!menuTrigger || !isVisible(menuTrigger)) {
      if (temporarilyUnhidden && row) row.style.display = 'none'
      return false
    }

    renameBusy = true
    renameAttemptedIds.add(targetChatId)
    try {
      smartClick(menuTrigger)
      const renameItem = await wait(() => {
        const items = [...document.querySelectorAll('[data-test-id="rename-button"], [role="menuitem"], gem-menu-item, button.mat-mdc-menu-item')]
          .filter(el => isVisible(el))
        return items.find(el => {
          const txt = normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || '')
          if (/delete|remove|删除|刪除|置顶|pin/i.test(txt)) return false
          if (el.matches?.('[data-test-id="rename-button"]')) return true
          if (/^(rename|rename chat|重命名|重新命名|修改名称)$/i.test(txt)) return true
          const icons = [...(el.querySelectorAll?.('mat-icon, .google-symbols') || [])]
          const hasEditIcon = icons.some(ic => /^(edit|drive_file_rename_outline)$/i.test(
            ic.getAttribute?.('fonticon') || ic.getAttribute?.('data-mat-icon-name') || normalize(ic.textContent)
          ))
          return hasEditIcon && /rename|重命名|重新命名/i.test(txt)
        }) || null
      }, 1200).catch(() => null)

      if (!renameItem) {
        document.querySelector('.cdk-overlay-backdrop')?.click?.()
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
        return false
      }

      smartClick(renameItem.querySelector?.('button') || renameItem)

      const input = await wait(() => {
        const candidates = [
          ...document.querySelectorAll('mat-dialog-container input, [role="dialog"] input, bard-sidenav input, conversations-list input, input[aria-label*="Rename" i], input[aria-label*="重命名"]')
        ].filter(el => isVisible(el) && !el.disabled && el.type !== 'search')
        return candidates[0] || null
      }, 1300).catch(() => null)

      if (!input) return false

      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
      if (setter) setter.call(input, desiredTitle)
      else input.value = desiredTitle
      input.dispatchEvent(new InputEvent('input', {bubbles: true, data: desiredTitle}))
      input.dispatchEvent(new Event('change', {bubbles: true}))

      await pause(60)
      const dialog = input.closest('mat-dialog-container, [role="dialog"]')
      const saveBtn = dialog
        ? [...dialog.querySelectorAll('[data-test-id="save-button"], [data-test-id="confirm-button"], button')].find(b => {
            if (!isVisible(b) || isDisabled(b)) return false
            const t = normalize(b.innerText || b.textContent || b.getAttribute('aria-label') || '')
            if (/cancel|close|delete|取消|关闭|删除/i.test(t)) return false
            return b.matches?.('[data-test-id="save-button"], [data-test-id="confirm-button"]') ||
              /^(rename|save|ok|confirm|重命名|重新命名|保存|确定|確認)$/i.test(t)
          })
        : null

      if (saveBtn) {
        smartClick(saveBtn)
      } else {
        input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true}))
      }
      titleEl?.removeAttribute?.('data-acw-local-preview')
      const cached = trackedBranches.get(targetChatId)
      if (cached) cached.renamed = true
      if (nodeId) request('markRenamed', {id: nodeId, url: location.href}).catch(() => {})
      return true
    } catch {
      return false
    } finally {
      renameBusy = false
      if (temporarilyUnhidden) organizeGeminiSidebar()
    }
  }

  function organizeGeminiSidebar() {
    if (isNotebookLmHost || !isAlive()) return
    syncNotebooksToWorker()
    if (isEmbeddedFrame) return

    const listRoot = document.querySelector('conversations-list, [data-test-id="all-conversations"]')
    if (!listRoot) return

    const currentChatId = extractChatIdFromHref(location.pathname)
    const links = [...listRoot.querySelectorAll('a[href*="/app/"]')]
    const branchRows = []

    for (const link of links) {
      const cid = extractChatIdFromHref(link.getAttribute('href') || '')
      if (!cid) continue
      const row = link.closest('gem-nav-list-item, [data-test-id="conversation"]') || link.parentElement
      if (!row) continue
      const titleEl = link.querySelector('[data-test-id="conversation-title"], .title-text')
      const rawText = normalize((titleEl || link).textContent || '')
      const meta = trackedBranches.get(cid)
      const isBranch = Boolean(meta) || isSidebarBranchTitle(rawText)

      if (!isBranch) {
        if (row.getAttribute('data-acw-branch') === '1') {
          row.removeAttribute('data-acw-branch')
          row.style.display = ''
          row.style.borderLeft = ''
          row.style.marginLeft = ''
        }
        continue
      }

      row.setAttribute('data-acw-branch', '1')
      if (meta?.chatTitle && titleEl && rawText !== meta.chatTitle && (/^(分支|Branch)\s*[·•:]/i.test(rawText) || !isSidebarBranchTitle(rawText))) {
        titleEl.textContent = meta.chatTitle
        titleEl.setAttribute('data-acw-local-preview', '1')
      }
      branchRows.push({row, cid, meta})

      if (meta && !meta.renamed && meta.status === 'done' && settings.autoRenameBranch && !renameBusy) {
        setTimeout(() => { tryOfficialRename(cid, meta.chatTitle, meta.id) }, 250)
      }
    }

    let foldBar = document.getElementById('acw-sidebar-fold-bar')
    if (!branchRows.length || !settings.foldSidebarBranches) {
      foldBar?.remove()
      for (const {row} of branchRows) {
        row.style.display = ''
        row.style.borderLeft = '2px solid #10b981'
        row.style.marginLeft = '6px'
      }
      return
    }

    if (!foldBar) {
      foldBar = document.createElement('button')
      foldBar.id = 'acw-sidebar-fold-bar'
      foldBar.type = 'button'
      foldBar.setAttribute('data-acw-owner', INSTANCE_ID)
      foldBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;width:calc(100% - 16px);margin:4px 8px 6px;padding:5px 11px;border-radius:999px;border:1px solid rgba(148,163,184,0.28);background:rgba(148,163,184,0.1);color:inherit;font:500 12px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;cursor:pointer;text-align:left'
      foldBar.onclick = e => {
        e.preventDefault()
        e.stopPropagation()
        sidebarExpandedManual = !sidebarExpandedManual
        organizeGeminiSidebar()
      }
      listRoot.insertBefore(foldBar, listRoot.firstChild || null)
    }

    const collapsed = !sidebarExpandedManual
    let hiddenCount = 0
    for (const {row, cid} of branchRows) {
      const isCurrent = cid === currentChatId
      row.style.borderLeft = '2px solid #10b981'
      row.style.marginLeft = '6px'
      if (collapsed && !isCurrent) {
        row.style.display = 'none'
        hiddenCount++
      } else {
        row.style.display = ''
      }
    }

    const labelText = collapsed
      ? `⑂ 已折叠收纳 ${hiddenCount || branchRows.length} 条侧边分支 · 点击展开`
      : `⑂ 侧边分支 (${branchRows.length}) · 点击收起`
    if (foldBar.textContent !== labelText) foldBar.textContent = labelText
  }

  function cleanToken(raw) {
    if (typeof raw !== 'string') return ''
    return stripZeroWidth(raw)
      .replace(/^tab_stop_/i, '')
      .replace(/[\u2018\u2019`]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
  }

  function matchApprovalGroup(rawLabels, policy = 'always') {
    if (policy === 'off' || !Array.isArray(rawLabels) || rawLabels.length < 2 || rawLabels.length > 5) return -1
    const tokens = rawLabels.map(cleanToken)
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

  function isVisible(el) {
    if (!el || !el.isConnected) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
    return el.getClientRects().length > 0
  }

  function isDisabled(btn) {
    return Boolean(btn.disabled || btn.getAttribute('aria-disabled') === 'true')
  }

  function buttonLabel(btn) {
    const idAttr = btn.getAttribute('data-test-id') || btn.id || ''
    if (/^tab_stop_/i.test(idAttr)) return idAttr.replace(/^tab_stop_/i, '').trim()
    const txt = normalize(btn.innerText || btn.textContent || '')
    if (txt) return txt
    return normalize(btn.getAttribute('aria-label') || idAttr)
  }

  function collectApprovalCandidates() {
    const scope = document.querySelector('main, project-chat-window, chat-panel') || document.body
    if (!scope) return []
    const buttons = [...scope.querySelectorAll('button, [role="button"]')].filter(b =>
      !b.closest(EXCLUDE_APPROVAL_ZONE) && isVisible(b) && !isDisabled(b)
    )
    const seenContainers = new Set()
    const hits = []
    for (const btn of buttons) {
      let box = btn.parentElement
      for (let depth = 0; depth < 3 && box && box !== scope; depth++, box = box.parentElement) {
        if (seenContainers.has(box) || box.matches?.(EXCLUDE_APPROVAL_ZONE)) continue
        const group = [...box.querySelectorAll('button, [role="button"]')].filter(b =>
          !b.closest(EXCLUDE_APPROVAL_ZONE) && isVisible(b) && !isDisabled(b)
        )
        if (group.length < 2 || group.length > 5) continue
        seenContainers.add(box)
        const labels = group.map(buttonLabel)
        const idx = matchApprovalGroup(labels, settings.permissionPolicy === 'off' ? 'once' : settings.permissionPolicy)
        if (idx >= 0) {
          hits.push({container: box, group, labels, idx, target: group[idx]})
          break
        }
      }
    }
    return hits
  }

  function flashApprovalBadge(label) {
    const badge = document.createElement('div')
    if (!badge.dataset) badge.dataset = {}
    badge.dataset.acwOwner = INSTANCE_ID
    badge.setAttribute('data-acw-owner', INSTANCE_ID)
    badge.style.cssText = 'all:initial;position:fixed;right:14px;bottom:14px;z-index:2147483647;font:500 12px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#f8fafc;background:rgba(15,23,42,0.92);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,0.12);border-radius:999px;padding:6px 12px;box-shadow:0 8px 24px rgba(15,23,42,0.22);pointer-events:none'
    badge.textContent = '⚡ 已自动放行 · ' + label
    document.documentElement.append(badge)
    setTimeout(() => badge.remove(), 1600)
  }

  function scanAndApprove() {
    if (!isAlive()) return
    purgeStaleSurfaces()
    syncEmbedLocationIfNeeded()
    if (isNotebookLmHost) syncNotebooksToWorker()
    else organizeGeminiSidebar()
    syncConversationWatchState()
    scanAgentSchedules()
    if (settings.permissionPolicy === 'off') return
    const now = Date.now()
    for (const hit of collectApprovalCandidates()) {
      const prev = clickedButtons.get(hit.target) || 0
      if (now - prev < 3500 || pendingVerify.has(hit.target)) continue
      pendingVerify.add(hit.target)
      setTimeout(() => {
        pendingVerify.delete(hit.target)
        if (!isAlive() || settings.permissionPolicy === 'off' || !isVisible(hit.target) || isDisabled(hit.target)) return
        const currentGroup = [...hit.container.querySelectorAll('button, [role="button"]')].filter(b =>
          !b.closest(EXCLUDE_APPROVAL_ZONE) && isVisible(b) && !isDisabled(b)
        )
        const currentLabels = currentGroup.map(buttonLabel)
        const verifyIdx = matchApprovalGroup(currentLabels, settings.permissionPolicy)
        if (verifyIdx < 0 || currentGroup[verifyIdx] !== hit.target) return
        const stamp = Date.now()
        if (stamp - (clickedButtons.get(hit.target) || 0) < 3500) return
        clickedButtons.set(hit.target, stamp)
        lastApprovalAt = stamp
        const label = buttonLabel(hit.target) || '允许'
        hit.target.click()
        flashApprovalBadge(label)
        request('approved', {label}).catch(() => {})
      }, 110)
    }
  }

  function refreshRuntimeState() {
    request('getSettings').then(res => {
      if (res?.settings) settings = {...settings, ...res.settings}
      if (res?.branches) setTrackedBranches(res.branches)
      scanAndApprove()
    }).catch(() => {})
  }
  refreshRuntimeState()

  function doesFrameMatchTargetUrl(targetUrl) {
    if (!targetUrl) return false
    const tChat = extractChatIdFromHref(targetUrl)
    const curChat = chatIdOfPath(location.pathname)
    if (tChat && curChat) return tChat === curChat
    const tNb = extractNotebookIdFromHref(targetUrl)
    const curNb = extractNotebookIdFromHref(location.pathname)
    if (tNb && curNb && !tChat && !curChat) return tNb === curNb
    if (!tChat && !tNb && !curChat && !curNb && /\/app\/?$/.test(targetUrl) && /\/app\/?$/.test(location.pathname)) {
      return true
    }
    return false
  }

  function checkAndRunHello() {
    if (!isAlive() || pageUnloading) return
    request('hello').then(job => {
      if (!job || pageUnloading) return
      const token = `${job.id}:${job.seq || 0}:${job.mode}`
      if (token === activeJobToken) return
      activeJobToken = token
      run(job)
    }).catch(() => {})
  }

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!isAlive() || pageUnloading) return
      if (area === 'local' && (changes.settings || changes.nodes)) {
        refreshRuntimeState()
      }
      if (isPanelEmbed && area === 'session' && changes['job:embed']?.newValue) {
        const nextJob = changes['job:embed'].newValue
        // Only wake up in-place if this live frame ALREADY matches the job's targetUrl!
        // If panel.js is navigating #embedFrame to a different URL, let the newly loaded document run hello.
        if (!nextJob.draftSent && doesFrameMatchTargetUrl(nextJob.targetUrl)) {
          setTimeout(checkAndRunHello, 20)
        }
      }
      if (area === 'session') {
        if ((isPanelEmbed && changes.wakeEmbed?.newValue) ||
            Object.keys(changes).some(k => (k.startsWith('wake:') || k.startsWith('wakeTarget:')) && changes[k]?.newValue)) {
          setTimeout(checkPendingWake, 30)
        }
      }
    })
  }

  let approvalTimer = null
  approvalObserver = new MutationObserver(() => {
    if (!isAlive()) return
    purgeStaleSurfaces()
    if (approvalTimer) return
    approvalTimer = setTimeout(() => {
      approvalTimer = null
      scanAndApprove()
    }, 90)
  })
  if (document.documentElement) {
    approvalObserver.observe(document.documentElement, {childList: true, subtree: true, attributes: true})
  }
  approvalInterval = setInterval(scanAndApprove, 900)

  function surface() {
    purgeStaleSurfaces()
    const host = document.createElement('div')
    if (!host.dataset) host.dataset = {}
    host.dataset.acwOwner = INSTANCE_ID
    host.setAttribute('data-acw-owner', INSTANCE_ID)
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;max-width:calc(100vw - 24px)'
    const root = host.attachShadow({mode: 'closed'})
    const style = document.createElement('style')
    style.textContent = [
      '.bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font:12.5px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:#f8fafc;background:rgba(15,23,42,0.93);backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,0.12);border-radius:12px;box-shadow:0 10px 30px rgba(15,23,42,0.26);padding:6px 8px}',
      'span{margin:0 4px;color:#e2e8f0}',
      'input{font:12.5px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#0f172a;background:#f8fafc;border:1px solid rgba(255,255,255,0.2);border-radius:8px;padding:5px 9px;min-width:190px;flex:1;outline:none}',
      'input:focus{background:#ffffff;box-shadow:0 0 0 2px rgba(16,185,129,0.45)}',
      'button{font:600 12px/1.3 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#0f172a;background:#f8fafc;border:0;border-radius:8px;cursor:pointer;padding:6px 10px;white-space:nowrap;transition:background .15s,opacity .15s}',
      'button.alt{background:rgba(255,255,255,0.1);color:#e2e8f0;font-weight:500}',
      'button:hover{background:#10b981;color:#ffffff}',
      'button.alt:hover{background:rgba(255,255,255,0.18);color:#ffffff}',
      'button:disabled{opacity:.5;cursor:default}'
    ].join('')
    const box = document.createElement('div')
    box.className = 'bar'
    root.append(style, box)
    document.documentElement.append(host)

    function show(text, actions = {}, extra = null) {
      box.replaceChildren()
      if (text) {
        const label = document.createElement('span')
        label.textContent = text
        box.append(label)
      }
      if (extra) box.append(extra)
      for (const [name, spec] of Object.entries(actions)) {
        const fn = typeof spec === 'function' ? spec : spec.run
        const secondary = typeof spec === 'object' && spec.alt
        const button = document.createElement('button')
        if (secondary) button.className = 'alt'
        button.textContent = name
        button.onmousedown = e => { if (!extra) e.preventDefault() }
        button.onclick = async e => {
          if (!e.isTrusted) return
          button.disabled = true
          try { await fn() } catch (error) {
            const msg = String(error?.message || error)
            const actionsMap = /刷新/.test(msg)
              ? {'刷新': () => location.reload(), '关闭': {run: () => host.remove(), alt: true}}
              : {'关闭': {run: () => host.remove(), alt: true}}
            show(msg, actionsMap)
          } finally { button.disabled = false }
        }
        box.append(button)
      }
    }
    return {host, show}
  }

  function resolveOuterTurn(el) {
    if (!el) return null
    if (el.closest?.('rich-textarea, query-box, input, textarea, [contenteditable="true"], button')) return null
    const standard = el.closest?.(
      'model-response, section[data-test-id="model-response"], [data-test-id="model-response"], user-query, section[data-test-id="user-query"], [data-test-id="user-query"], response-container, [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant, [data-role="user"], .from-user-container, .user-message, .chat-message-user'
    )
    if (standard) return standard
    if (isNotebookPath() || isNotebookLmHost || el.closest?.('project-chat-window')) {
      const nbZone = el.closest?.(NOTEBOOK_PASSAGE_ZONE + ', main')
      if (nbZone && !el.closest?.(EXCLUDE_APPROVAL_ZONE)) return nbZone
    }
    return null
  }

  function getAnswerTurns() {
    const seen = new Set()
    const out = []
    for (const raw of document.querySelectorAll(ANSWER_SEL)) {
      const outer = raw.closest?.('model-response, section[data-test-id="model-response"], [data-test-id="model-response"], [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant') || raw
      if (!seen.has(outer)) {
        seen.add(outer)
        out.push(outer)
      }
    }
    return out
  }

  function getUserTurns() {
    const seen = new Set()
    const out = []
    for (const raw of document.querySelectorAll(QUESTION_SEL)) {
      const outer = raw.closest?.('user-query, .user-query-container, section[data-test-id="user-query"], [data-test-id="user-query"], [data-testid*="user-query" i], [data-testid*="user-message" i], [data-message-author-role="user"], [data-role="user"], .from-user-container, .user-message, .chat-message-user') || raw
      if (!seen.has(outer)) {
        seen.add(outer)
        out.push(outer)
      }
    }
    return out
  }

  function getLatestUserText() {
    const turns = getUserTurns()
    if (!turns.length) return ''
    const last = turns[turns.length - 1]
    return normalize(last.innerText || last.textContent || '')
  }

  function getLatestAnswerText() {
    const turns = getAnswerTurns()
    if (!turns.length) return ''
    const last = body(turns[turns.length - 1])
    return normalize(last.innerText || last.textContent || '')
  }

  async function dispatchToTaonexPage({title, text, url}) {
    if (isPanelEmbed) {
      const relayed = await request('relayTaonexFromEmbed', {title, text, url}).catch(() => null)
      if (relayed?.delivered === 'companion') return {delivered: 'companion'}
    }
    return new Promise(resolve => {
      const requestId = crypto.randomUUID()
      let settled = false
      const finish = val => {
        if (settled) return
        settled = true
        window.removeEventListener('message', onAck)
        resolve(val)
      }
      const onAck = ev => {
        if (ev.source !== window) return
        const d = ev.data
        if (d && d.source === 'taonex-companion-ack' && d.requestId === requestId) {
          finish({delivered: 'companion'})
        }
      }
      window.addEventListener('message', onAck)
      window.postMessage({
        source: 'acw-to-taonex',
        type: 'TAONEX_DISPATCH',
        requestId,
        title: title || '',
        text: text || '',
        url: url || location.href
      }, '*')
      setTimeout(() => finish({delivered: 'fallback'}), 200)
    })
  }

  function offer() {
    if (!isAlive()) return
    bubble?.remove()
    bubbleFocused = false
    purgeStaleSurfaces()
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const startNode = range.startContainer?.nodeType === 1 ? range.startContainer : range.startContainer?.parentElement
    const turn = resolveOuterTurn(startNode)
    if (!turn || !turn.contains(range.endContainer) || turn.closest?.('[contenteditable="true"]')) return
    const quote = stripZeroWidth(sel.toString()).trim()
    if (!quote) return

    const answerTurns = getAnswerTurns()
    const outerAnswer = turn.closest?.('model-response, section[data-test-id="model-response"], [data-test-id="model-response"], [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant') ||
      (turn.matches?.(ANSWER_SEL) ? turn : null)
    const turnIndex = outerAnswer ? answerTurns.indexOf(outerAnswer) : -1
    const isAnswerTurn = Boolean(outerAnswer) || Boolean(turn.querySelector?.(ANSWER_SEL))
    const isQuestionTurn = !isAnswerTurn && turn.matches?.(QUESTION_SEL)
    const role = isQuestionTurn ? 'user' : 'answer'
    const source = location.pathname
    const activeNb = detectActiveNotebook()
    const parentTitle = getCurrentChatTitle() || activeNb?.title || ''
    const directNotebookMode = Boolean(activeNb?.onNotebookPage || isNotebookLmHost)
    // Pre-check in <1ms on the live main page whether this response turn actually has a ⋯ fork menu!
    const canNativeFork = Boolean(isAnswerTurn && !directNotebookMode && findMoreOptionsButton(outerAnswer || turn))

    const rect = range.getBoundingClientRect()
    const {show, host} = surface()
    bubble = host

    const maxLeft = Math.max(8, (innerWidth || 1200) - 470)
    const rawLeft = rect.width > 0 ? rect.left : lastMouseX - 100
    let desiredTop
    if (rect.top >= 58 && rect.top <= (innerHeight || 800) - 40) {
      desiredTop = rect.top - 50
    } else if (rect.bottom > 0 && rect.bottom <= (innerHeight || 800) - 68) {
      desiredTop = rect.bottom + 12
    } else {
      desiredTop = Math.max(12, Math.min((innerHeight || 800) - 64, lastMouseY - 54))
    }
    host.style.left = Math.max(8, Math.min(maxLeft, rawLeft)) + 'px'
    host.style.top = Math.max(10, Math.min((innerHeight || 800) - 60, desiredTop)) + 'px'

    const signature = isAnswerTurn ? fingerprint(outerAnswer || turn) : Promise.resolve('')

    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 8000
    const inSidebar = settings.openMode === 'embed'
    input.placeholder = directNotebookMode
      ? '输入侧边问题，回车回答…'
      : role === 'answer'
        ? (inSidebar ? '输入追问，回车在右侧栏极速分支…' : '输入追问，回车在新分页分支…')
        : '输入补充追问…'
    input.onfocus = () => { bubbleFocused = true }
    input.onblur = () => { bubbleFocused = false }

    let captureSubmitting = false
    const submitCapture = async (launch, useNotebook = false) => {
      if (captureSubmitting) return
      captureSubmitting = true
      try {
        const anchor = await signature
        if (location.pathname !== source) throw Error('会话已变化，请重新选择')
        const question = stripZeroWidth(input.value).trim()
        await request('capture', {
          quote,
          role,
          anchor,
          turnIndex,
          canNativeFork,
          question,
          parentTitle,
          notebookUrl: activeNb?.url || '',
          notebookTitle: activeNb?.title || '',
          useNotebook: Boolean(useNotebook || directNotebookMode),
          launch
        })
        show(launch ? (isPanelEmbed ? '正在创建子分支…' : '已在侧栏启动分支') : '已保存摘录')
        setTimeout(() => host.remove(), 900)
      } finally {
        captureSubmitting = false
      }
    }

    input.onkeydown = e => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        host.remove()
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        submitCapture(true, directNotebookMode).catch(err => show(err.message, {'关闭': {run: () => host.remove(), alt: true}}))
      }
    }

    const actions = {
      '⑂ 侧边追问': () => submitCapture(true, directNotebookMode),
      ...(activeNb && !directNotebookMode ? {
        '📓 新对话': {run: () => submitCapture(true, true), alt: true}
      } : {}),
      '摘录': {run: () => submitCapture(false, false), alt: true},
      '🚀 送到道生': {
        run: async () => {
          const extra = stripZeroWidth(input.value).trim()
          const fullText = extra
            ? `请按以下要求与方案选段拆解并行任务执行：\n\n${extra}\n\n参考选段：\n${quote}`
            : `请按以下方案选段拆解并行任务落地执行：\n\n${quote}`
          try { await navigator.clipboard.writeText(fullText) } catch {}
          const ack = await dispatchToTaonexPage({
            title: parentTitle || 'Gemini 方案选段',
            text: fullText,
            url: location.href
          })
          if (ack.delivered === 'companion') {
            show('🚀 已送入道生 Companion 侧边栏')
            setTimeout(() => host.remove(), 1200)
            return
          }
          await request('openTaonexFallback', {
            title: parentTitle || 'Gemini 方案选段',
            text: fullText,
            url: location.href
          })
          show('🚀 已打开道生 Swarm 工作台并复制方案')
          setTimeout(() => host.remove(), 1300)
        },
        alt: true
      }
    }

    show('', actions, input)
  }

  function onMouseUp(e) {
    if (!isAlive()) return
    if (!e.isTrusted || e.button !== 0) return
    if (typeof e.clientX === 'number') lastMouseX = e.clientX
    if (typeof e.clientY === 'number') lastMouseY = e.clientY
    if (bubble && e.composedPath().includes(bubble)) return
    setTimeout(offer, 0)
  }
  function onKeyUp(e) {
    if (!isAlive()) return
    if (bubble && e.composedPath().includes(bubble)) return
    if (e.key === 'Escape') bubble?.remove()
    else if (e.shiftKey || e.key === 'Shift') offer()
  }
  function onScroll() {
    if (!isAlive()) return
    if (!bubbleFocused) bubble?.remove()
  }

  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('keyup', onKeyUp)
  window.addEventListener('scroll', onScroll, true)

  async function wait(read, timeout = 15000) {
    const start = Date.now()
    const end = start + timeout
    while (Date.now() < end) {
      if (!isAlive() || pageUnloading) throw Error('扩展已更新')
      const result = await read()
      if (result) return result
      const elapsed = Date.now() - start
      await pause(elapsed < 1000 ? 40 : 95)
    }
    throw Error('未确认原生分支，请勿在原会话中发送。')
  }

  function findEditor() {
    const selectors = [
      'project-chat-window rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"][role="textbox"]',
      '[data-chat-composer-dock] [data-test-id="prompt-input"][data-lexical-editor="true"]',
      '[data-test-id="prompt-input"][data-lexical-editor="true"][contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      '[contenteditable="true"][aria-label*="Ask Gemini" i]',
      '[contenteditable="true"][aria-label*="Enter a prompt" i]',
      '[contenteditable="true"][role="textbox"]',
      'query-box textarea[aria-label*="查询"]',
      'query-box textarea',
      'chat-panel textarea',
      'textarea[aria-label*="Query" i]',
      'textarea[aria-label*="查询"]'
    ]
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.closest?.('.children-not-ready, .initial-input-area, .initial-input-area-container')) continue
        if (el.disabled || el.getAttribute?.('contenteditable') === 'false' || !isVisible(el)) continue
        return el
      }
    }
    return null
  }

  async function findSettledEditor(timeout = 10000) {
    let prev = null
    return wait(() => {
      const ed = findEditor()
      if (!ed) {
        prev = null
        return null
      }
      if (ed === prev) return ed
      prev = ed
      return null
    }, timeout).catch(() => findEditor())
  }

  function readEditorText(editor) {
    if (!editor) return ''
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      return normalize(editor.value || '')
    }
    return normalize(editor.innerText || editor.textContent || '')
  }

  function clearEditorContents(editor) {
    if (!editor) return
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value')?.set
      if (setter) setter.call(editor, '')
      else editor.value = ''
      return
    }
    try {
      editor.focus()
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(editor)
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.execCommand('delete', false, null)
    } catch {}
    if (readEditorText(editor)) {
      try { editor.replaceChildren() } catch {}
    }
  }

  function findMoreOptionsButton(turn) {
    const scope = turn.closest?.('.conversation-container') || turn
    const byTestId = scope.querySelector(
      '[data-test-id="more-menu-button"] button, button[data-test-id="more-menu-button"], [data-testid="response-more-button"] button, button[data-testid="response-more-button"]'
    )
    if (byTestId) return byTestId

    const actionBars = [...scope.querySelectorAll(ACTION_BAR_SEL)]
    const roots = actionBars.length ? [...actionBars, scope] : [scope]
    for (const r of roots) {
      for (const btn of r.querySelectorAll('button, [role="button"]')) {
        const meta = [
          btn.getAttribute('aria-label'),
          btn.getAttribute('mattooltip'),
          btn.getAttribute('title'),
          btn.getAttribute('data-test-id'),
          btn.getAttribute('data-testid')
        ].filter(Boolean).join(' ')
        if (/\b(more|more actions|more options|show more|show more options|response-more-button)\b|更多|更多选项|更多操作|顯示更多/i.test(meta)) {
          return btn
        }
        for (const icon of (btn.querySelectorAll?.('mat-icon, .google-symbols, .material-symbols-outlined') || [])) {
          const name = (icon.getAttribute?.('fonticon') || icon.getAttribute?.('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
          if (name === 'more_vert' || name === 'more_horiz') return btn
        }
      }
    }

    for (const bar of actionBars) {
      const popupBtns = [...bar.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="true"]')]
      if (popupBtns.length) return popupBtns[popupBtns.length - 1]
    }
    return null
  }

  function hasResponseActionBar(turn) {
    if (!turn) return false
    const scope = turn.closest?.('.conversation-container') || turn
    const bar = scope.querySelector?.(ACTION_BAR_SEL)
    if (bar && isVisible(bar)) return true
    return Boolean(findMoreOptionsButton(turn))
  }

  function findBranchMenuItem() {
    const byIdRaw = [...document.querySelectorAll('[data-test-id="branch-button"], [data-testid*="branch" i]')].filter(x => x.getClientRects().length > 0)
    const byId = dedupeInnermost(byIdRaw)
    if (byId.length >= 1) return byId[0]

    const rawCandidates = [...document.querySelectorAll(
      '[role="menuitem"], mat-menu-item, gem-menu-item, .mat-mdc-menu-item, .cdk-overlay-container button, [role="menu"] button'
    )].filter(el => {
      if (!el.getClientRects().length) return false
      const label = normalize(el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')
      if (/delete|remove|删除|刪除/i.test(label)) return false
      if (/\bbranch\b|branch in new chat|branch into new chat|branch chat|在新对话中创建分支|在新對話中建立分支|创建分支|建立分支|分支对话|分叉对话/i.test(label)) {
        return true
      }
      for (const icon of (el.querySelectorAll?.('mat-icon, .google-symbols, .material-symbols-outlined') || [])) {
        const name = (icon.getAttribute?.('fonticon') || icon.getAttribute?.('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
        if (name === 'call_split' || name === 'fork_right' || name === 'alt_route') return true
      }
      return false
    })
    const candidates = dedupeInnermost(rawCandidates)
    return candidates.length >= 1 ? candidates[0] : null
  }

  function findSendButton() {
    const selectors = [
      '.send-button.submit button',
      'button.send-button',
      'button[data-test-id="send-button"]',
      'button[data-testid="send-button"]',
      'button[aria-label="Send message"]',
      'button[aria-label="发送消息"]',
      'button[aria-label="发送"]',
      'button[aria-label="傳送訊息"]',
      'button[aria-label*="Send message" i]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="发送" i]',
      'query-box button[aria-label="提交"]',
      'query-box button[aria-label*="Submit" i]',
      'query-box button[type="submit"]',
      'chat-panel button[type="submit"]'
    ]
    for (const sel of selectors) {
      const btn = document.querySelector(sel)
      if (btn && !/stop|停止/i.test(btn.getAttribute('aria-label') || '') && !btn.closest?.('.send-button.stop') && isVisible(btn) && !isDisabled(btn)) {
        return btn
      }
    }
    return [...document.querySelectorAll('button')].find(btn => {
      if (!isVisible(btn) || isDisabled(btn) || btn.closest?.('.send-button.stop')) return false
      for (const icon of (btn.querySelectorAll?.('mat-icon, .google-symbols, .material-symbols-outlined') || [])) {
        const name = (icon.getAttribute?.('fonticon') || icon.getAttribute?.('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
        if (name === 'send' || name === 'arrow_upward') return true
      }
      const txt = normalize(btn.textContent)
      return txt === 'Send' || txt === '发送' || txt === '提交'
    }) || null
  }

  function isGenerating() {
    const stopSelectors = [
      '.send-button.stop button',
      'button.stop-button',
      'button[data-test-id="stop-button"]',
      'button[data-testid="stop-button"]',
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      'button .stop-icon',
      'chat-panel .loading-response'
    ]
    for (const sel of stopSelectors) {
      const el = document.querySelector(sel)
      const target = el?.tagName === 'BUTTON' ? el : el?.closest?.('button') || el
      if (target && isVisible(target)) return true
    }
    for (const icon of document.querySelectorAll('button mat-icon, button .google-symbols, button .material-symbols-outlined')) {
      const name = (icon.getAttribute?.('fonticon') || icon.getAttribute?.('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
      if ((name === 'stop' || name === 'stop_circle') && isVisible(icon.closest('button'))) return true
    }
    const turns = getAnswerTurns()
    const latest = turns[turns.length - 1]
    if (!latest) return false
    if (latest.getAttribute?.('aria-busy') === 'true' || latest.querySelector?.('[aria-busy="true"]')) return true
    const spinner = latest.querySelector?.('mat-progress-spinner, mat-spinner, [role="progressbar"]')
    if (spinner && isVisible(spinner)) return true
    const rawLatestText = normalize(latest.innerText || latest.textContent || '')
    if (/^(Connecting to\b|正在连接\b|Thinking\.{0,3}$|思考中\.{0,3}$)/i.test(rawLatestText) && !hasResponseActionBar(latest)) {
      return true
    }
    return false
  }

  function writeDraftToEditor(editor, text) {
    if (!editor || !text) return false
    const cleanText = stripZeroWidth(text)
    const verifySnippet = normalize(cleanText).slice(0, 18)
    const hasExpectedText = () => {
      const cur = readEditorText(editor)
      return Boolean(cur && (!verifySnippet || cur.includes(verifySnippet)))
    }

    editor.focus()
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value')?.set
      if (setter) setter.call(editor, cleanText)
      else editor.value = cleanText
      editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: cleanText}))
      editor.dispatchEvent(new Event('change', {bubbles: true}))
      return hasExpectedText()
    }

    if (readEditorText(editor)) {
      clearEditorContents(editor)
    }

    const isLexical = editor.getAttribute?.('data-lexical-editor') === 'true'

    // Tier 1: Selection + execCommand('insertText') (works natively when frame has focus)
    try {
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.execCommand('insertText', false, cleanText)
    } catch {}

    // Tier 2: Synthetic DataTransfer paste / beforeinput (updates React Lexical & Quill state even when Side Panel iframe is unfocused!)
    if (!hasExpectedText()) {
      try {
        if (typeof DataTransfer === 'function') {
          const dt = new DataTransfer()
          dt.setData('text/plain', cleanText)
          editor.dispatchEvent(new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertFromPaste',
            data: cleanText,
            dataTransfer: dt
          }))
          if (!hasExpectedText() && typeof ClipboardEvent === 'function') {
            editor.dispatchEvent(new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            }))
          }
        }
      } catch {}
    }

    // Tier 3: beforeinput insertText for Lexical editors without ClipboardEvent
    if (!hasExpectedText() && isLexical) {
      try {
        editor.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: cleanText
        }))
      } catch {}
    }

    // Tier 4: Direct paragraph DOM injection fallback (Quill & lightweight test DOMs)
    if (!hasExpectedText()) {
      const lines = cleanText.split('\n')
      const nodes = lines.map(line => {
        const p = document.createElement('p')
        if (line) p.textContent = line
        else p.append(document.createElement('br'))
        return p
      })
      editor.replaceChildren(...nodes)
    }

    editor.classList?.remove?.('ql-blank')
    editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: cleanText}))
    editor.dispatchEvent(new Event('change', {bubbles: true}))
    return hasExpectedText()
  }

  function dismissOpenMenus() {
    try {
      document.querySelector('.cdk-overlay-backdrop')?.click?.()
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
    } catch {}
  }

  async function locateTargetTurn(job) {
    const normQuote = normalize(job.quote)
    const compactQuote = compact(job.quote)
    const headSlice = compactQuote.slice(0, 22)
    const tailSlice = compactQuote.slice(-22)
    let lastTurnCount = -1
    let settledMissSince = 0

    return wait(async () => {
      const turns = getAnswerTurns()
      if (!turns.length) return null

      let candidates = turns.filter(el => normalize(body(el).innerText || body(el).textContent || '').includes(normQuote))
      if (!candidates.length && compactQuote.length >= 6) {
        candidates = turns.filter(el => compact(body(el).innerText || body(el).textContent || '').includes(compactQuote))
      }
      if (!candidates.length && headSlice.length >= 12) {
        candidates = turns.filter(el => {
          const c = compact(body(el).innerText || body(el).textContent || '')
          return c.includes(headSlice) || c.includes(tailSlice)
        })
      }
      if (!candidates.length) {
        if (typeof job.turnIndex === 'number' && job.turnIndex >= 0 && job.turnIndex < turns.length) {
          return turns[job.turnIndex]
        }
        // Fail fast instead of hanging 15s once conversation turns have finished loading without match
        if (!isGenerating()) {
          if (turns.length !== lastTurnCount) {
            lastTurnCount = turns.length
            settledMissSince = Date.now()
          } else if (settledMissSince && Date.now() - settledMissSince >= 2000) {
            return 'NOT_FOUND_SETTLED'
          }
        }
        return null
      }
      if (candidates.length === 1) return candidates[0]

      if (job.anchor) {
        const exactHash = []
        for (const el of candidates) {
          if (await fingerprint(el) === job.anchor) exactHash.push(el)
        }
        if (exactHash.length === 1) return exactHash[0]
        if (exactHash.length > 1) return 'AMBIGUOUS_DUPLICATE'
      }
      if (typeof job.turnIndex === 'number' && job.turnIndex >= 0 && candidates.includes(turns[job.turnIndex])) {
        return turns[job.turnIndex]
      }
      return 'AMBIGUOUS_DUPLICATE'
    }, 10000).catch(() => null)
  }

  async function fork(job, show) {
    const sourceChatId = chatIdOfPath(new URL(job.source).pathname)
    show('正在创建分支…')
    const turn = await locateTargetTurn(job)

    if (turn === 'AMBIGUOUS_DUPLICATE') {
      throw Error('发现相同回答，无法安全定位。')
    }

    if (!turn || turn === 'NOT_FOUND_SETTLED') {
      show('正在开启侧边新对话…')
      await request('fallback', {seq: job.seq || 0})
      return 'auto-fallback'
    }

    const actionZone = turn.querySelector?.(ACTION_BAR_SEL) ||
      turn.closest?.('.conversation-container')?.querySelector?.(ACTION_BAR_SEL) ||
      turn
    actionZone.scrollIntoView?.({block: 'end'})
    for (const target of [turn, turn.querySelector?.('response-container'), actionZone].filter(Boolean)) {
      try {
        target.dispatchEvent(new Event('pointerenter', {bubbles: true}))
        target.dispatchEvent(new Event('mouseenter', {bubbles: true}))
        target.dispatchEvent(new Event('mouseover', {bubbles: true}))
      } catch {}
    }

    const more = await wait(() => findMoreOptionsButton(turn), 2600).catch(() => null)
    if (!more) {
      show('此回答无分叉菜单，正在开启侧边新对话…')
      await request('fallback', {seq: job.seq || 0})
      return 'auto-fallback'
    }
    if (chatIdOfPath(location.pathname) !== sourceChatId || !more.isConnected) throw Error('原会话已变化。')
    smartClick(more)

    let sawPopulatedMenuAt = 0
    const item = await wait(() => {
      const found = findBranchMenuItem()
      if (found) return found
      const menuOpen = document.querySelector('[role="menu"], .mat-mdc-menu-panel, gem-popover-menu')
      if (menuOpen && isVisible(menuOpen)) {
        const renderedItems = menuOpen.querySelectorAll('[role="menuitem"], mat-menu-item, gem-menu-item, button')
        if (renderedItems.length > 0) {
          if (!sawPopulatedMenuAt) sawPopulatedMenuAt = Date.now()
          else if (Date.now() - sawPopulatedMenuAt >= 280) return 'NO_BRANCH_OPTION'
        }
      }
      return null
    }, 2800).catch(() => null)

    if (!item || item === 'NO_BRANCH_OPTION') {
      dismissOpenMenus()
      show('此对话无分叉项，正在开启侧边新对话…')
      await request('fallback', {seq: job.seq || 0})
      return 'auto-fallback'
    }

    if (chatIdOfPath(location.pathname) !== sourceChatId) throw Error('原会话已变化。')
    job._parentAnswerTexts = new Set(
      getAnswerTurns().map(t => normalize(body(t).innerText || body(t).textContent || '')).filter(Boolean)
    )
    job._parentUserTexts = new Set(
      getUserTurns().map(t => normalize(t.innerText || t.textContent || '')).filter(Boolean)
    )
    const command = item.querySelector?.('button') || item
    smartClick(command)
    await wait(() => {
      const nowId = chatIdOfPath(location.pathname)
      return Boolean(nowId && nowId !== sourceChatId)
    }, 20000)
    syncEmbedLocationIfNeeded()
    if (!await request('bind', {url: location.href})) throw Error('无法关联，请在工作台手动关联新链接。')
    return 'forked'
  }

  async function triggerSendAction(editor) {
    const sendBtn = await wait(() => findSendButton(), 1400).catch(() => null)
    if (sendBtn) {
      smartClick(sendBtn)
    } else {
      editor.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}))
    }
    await pause(220)
    if (isAlive() && !pageUnloading && editor.isConnected && readEditorText(editor) && !isGenerating()) {
      editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: ''}))
      const retryBtn = await wait(() => findSendButton(), 900).catch(() => null)
      if (retryBtn) smartClick(retryBtn)
      else editor.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}))
    }
  }

  async function deliverDraftWithVerification(job, show) {
    // After an in-place native fork, wait briefly for the branched conversation's copied history & editor to hydrate
    // so we never write into a dying parent composer or mistake hydrating parent turns for a new reply.
    if (job.mode === 'native' || job.mode === 'bound') {
      await wait(() => Boolean(getAnswerTurns().length > 0 && findEditor() && !isGenerating()), 1800).catch(() => null)
    }

    let editor = await findSettledEditor(10000)
    if (!editor) return null

    const knownAnswerTexts = new Set(job._parentAnswerTexts || [])
    for (const t of getAnswerTurns()) {
      const txt = normalize(body(t).innerText || body(t).textContent || '')
      if (txt) knownAnswerTexts.add(txt)
    }
    const knownUserTexts = new Set(job._parentUserTexts || [])
    for (const t of getUserTurns()) {
      const txt = normalize(t.innerText || t.textContent || '')
      if (txt) knownUserTexts.add(txt)
    }

    const baseAnswerCount = getAnswerTurns().length
    const baseLastAnswer = getLatestAnswerText()
    const questionProbe = normalize(job.question || '').slice(0, 22)
    const quoteProbe = normalize(job.quote || '').slice(0, 22)
    const draftProbe = questionProbe || quoteProbe || normalize(job.draft || '').slice(0, 22)

    const matchesOurSentUserTurn = txt => {
      if (!txt || knownUserTexts.has(txt)) return false
      if (questionProbe.length >= 3 && !txt.includes(questionProbe)) return false
      if (quoteProbe.length >= 4 && !txt.includes(quoteProbe.slice(0, 14))) return false
      return Boolean(questionProbe || quoteProbe || txt.includes(draftProbe))
    }

    const isConfirmedSent = () => {
      const latestUser = getLatestUserText()
      if (latestUser && matchesOurSentUserTurn(latestUser)) return true
      if (isGenerating()) return true
      const curAns = getLatestAnswerText()
      if (curAns && !knownAnswerTexts.has(curAns)) return true
      if (getAnswerTurns().length > baseAnswerCount && curAns && curAns !== baseLastAnswer && !knownAnswerTexts.has(curAns)) {
        return true
      }
      return false
    }

    for (let attempt = 0; attempt < 4; attempt++) {
      if (!isAlive() || pageUnloading) return null
      if (isConfirmedSent()) {
        await request('markSent', {id: job.id, url: location.href}).catch(() => {})
        return {baseAnswerCount, baseLastAnswer, knownAnswerTexts}
      }

      editor = findEditor() || await findSettledEditor(4000)
      if (!editor) {
        await pause(180)
        continue
      }

      for (const t of getAnswerTurns()) {
        const txt = normalize(body(t).innerText || body(t).textContent || '')
        if (txt) knownAnswerTexts.add(txt)
      }

      if (attempt > 0) {
        show(`⚡ 正在填入追问与选段 (重试 ${attempt}/3)…`)
      }

      const curDraft = readEditorText(editor)
      const alreadyHasOurDraft = Boolean(curDraft && draftProbe && curDraft.includes(draftProbe))
      if (!alreadyHasOurDraft) {
        if (!writeDraftToEditor(editor, job.draft)) {
          await pause(160)
          continue
        }
      }

      lastLocalSendAt = Date.now()
      const btn = await wait(() => findSendButton(), 1100).catch(() => null)
      if (btn) {
        smartClick(btn)
      } else {
        editor.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}))
      }

      const checkUntil = Date.now() + 1350
      let emptyWithoutSignalSince = 0
      while (Date.now() < checkUntil && isAlive() && !pageUnloading) {
        await pause(55)
        if (isConfirmedSent()) {
          await request('markSent', {id: job.id, url: location.href}).catch(() => {})
          return {baseAnswerCount, baseLastAnswer, knownAnswerTexts}
        }
        const liveEd = findEditor()
        // Case A: Gemini replaced the <rich-textarea> DOM element during post-fork hydration without sending
        if (liveEd && liveEd !== editor && !readEditorText(liveEd)) {
          break
        }
        // Case B: Gemini cleared the same editor element via reactive store reset without mounting user-turn or starting generation
        if (liveEd && !readEditorText(liveEd)) {
          if (!emptyWithoutSignalSince) emptyWithoutSignalSince = Date.now()
          else if (Date.now() - emptyWithoutSignalSince >= 260) break
        } else {
          emptyWithoutSignalSince = 0
        }
      }

      if (isConfirmedSent()) {
        await request('markSent', {id: job.id, url: location.href}).catch(() => {})
        return {baseAnswerCount, baseLastAnswer, knownAnswerTexts}
      }
    }

    return null
  }

  async function autoSendAndHarvest(job, show, host) {
    let keepOpen = !job.autoClose
    const sourceChatId = chatIdOfPath(new URL(job.source).pathname)

    const sentState = await deliverDraftWithVerification(job, show)
    if (!sentState) {
      return false
    }
    const {baseAnswerCount: baseCount, baseLastAnswer: baseLast, knownAnswerTexts} = sentState

    const renderWaiting = text => {
      const actions = {}
      if (!keepOpen && !job.isEmbed) {
        actions['保留分页'] = {
          run: () => {
            keepOpen = true
            renderWaiting('正在生成并同步结论…')
          },
          alt: true
        }
      }
      actions[job.isEmbed ? '立即同步' : '采纳并关闭'] = {
        run: async () => {
          await request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed})
          host.remove()
        }
      }
      actions['✕'] = {run: () => host.remove(), alt: true}
      show(text, actions)
    }

    if (job.isEmbed) {
      renderWaiting('⚡ 已发送选段与追问 · 正在生成并自动同步结论…')
    } else {
      renderWaiting(job.autoClose ? '⚡ 回答完成后将自动保存并关闭分页…' : '⚡ 正在同步回答…')
    }

    let bound = job.mode === 'native' || job.mode === 'bound'
    const bindIfReady = async () => {
      const nowId = chatIdOfPath(location.pathname)
      if (!bound && nowId && nowId !== sourceChatId) {
        const ok = await request('bind', {url: location.href}).catch(() => false)
        if (ok) bound = true
      }
    }

    const deadline = Date.now() + 300000
    let sawProgress = false
    let lastText = baseLast
    let stableSince = 0

    while (Date.now() < deadline && isAlive() && !pageUnloading) {
      await pause(240)
      await bindIfReady()
      scanAndApprove()

      const turns = getAnswerTurns()
      const latestTurn = turns[turns.length - 1]
      const currentText = latestTurn ? normalize(body(latestTurn).innerText || body(latestTurn).textContent || '') : ''
      const busy = isGenerating()
      const pendingCards = collectApprovalCandidates().length > 0 || (Date.now() - lastApprovalAt < 3500)

      if (turns.length > baseCount || busy || (currentText && currentText !== baseLast)) {
        sawProgress = true
      }
      if (!sawProgress) continue

      if (currentText !== lastText) {
        lastText = currentText
        stableSince = Date.now()
        continue
      }

      if (busy || pendingCards || !currentText || knownAnswerTexts?.has(currentText) || (turns.length === baseCount && currentText === baseLast)) {
        stableSince = Date.now()
        continue
      }

      if (!stableSince) stableSince = Date.now()
      // Once response action bar (👍 / Copy / ⋯) appears, 1050ms stability suffices; otherwise wait 2600ms to avoid cutting off mid-tool pauses
      const requiredStableMs = hasResponseActionBar(latestTurn) ? 1050 : 2600
      if (Date.now() - stableSince >= requiredStableMs) {
        await bindIfReady()
        let renamed = false
        if (job.autoRename && job.chatTitle) {
          const cid = extractChatIdFromHref(location.pathname)
          if (cid && (!job.autoClose || keepOpen || job.isEmbed)) {
            renamed = await tryOfficialRename(cid, job.chatTitle, job.id)
          }
        }
        await request('complete', {
          id: job.id,
          url: location.href,
          answer: currentText,
          renamed,
          closeTab: !keepOpen && !job.isEmbed
        })
        if (job.isEmbed) {
          show('✓ 已同步到分支结论')
          setTimeout(() => host.remove(), 1600)
        } else if (keepOpen) {
          show('✓ 已同步结论', {
            '关闭分页': () => request('cancel', {closeTab: true}),
            '✕': {run: () => host.remove(), alt: true}
          })
        }
        return true
      }
    }
    if (!isAlive() || pageUnloading) return true
    show('等待超时，可手动同步', {
      [job.isEmbed ? '同步结论' : '采纳并关闭']: () => request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed}),
      '✕': {run: () => host.remove(), alt: true}
    })
    return true
  }

  async function run(job) {
    if (job.settings) settings = {...settings, ...job.settings}
    const {host, show} = surface()
    host.style.cssText += job.isEmbed
      ? ';bottom:82px;right:12px;'
      : ';top:12px;right:14px;'
    const close = () => { host.remove(); request('cancel').catch(() => {}) }
    const native = job.mode === 'native' || job.mode === 'bound'

    if (job.mode === 'native') {
      try {
        const forkStatus = await fork(job, show)
        if (forkStatus === 'auto-fallback') return
      } catch (e) {
        if (pageUnloading) return
        show(e.message, {
          '改用新会话': () => request('fallback', {seq: job.seq || 0}),
          ...(!job.isEmbed ? {'关闭分页': {run: () => request('cancel', {closeTab: true}), alt: true}} : {'✕': {run: close, alt: true}})
        })
        return
      }
    }

    if (job.autoSubmit) {
      const sent = await autoSendAndHarvest(job, show, host)
      if (sent) return
    }

    const expected = path()
    let saved = native
    const copy = async () => {
      await navigator.clipboard.writeText(job.draft)
      render('已复制追问')
    }
    const fill = async autoSend => {
      if (expected !== path() || (!native && job.mode !== 'notebook' && isSavedChatPath())) {
        render('地址已变化，请检查会话', false)
        return
      }
      const editor = findEditor()
      if (!editor) return render('未找到输入框，请复制后粘贴', false)
      const ok = writeDraftToEditor(editor, job.draft)
      if (ok && autoSend) {
        await triggerSendAction(editor)
        await request('markSent', {id: job.id, url: location.href}).catch(() => {})
        render('已发送，完成后可同步', false)
        return
      }
      render(ok ? '已填入草稿' : '请复制后粘贴', false)
    }

    function render(label, allowFill = true) {
      show(label, {
        ...(allowFill ? {'填入并发送': () => fill(true), '仅填入': {run: () => fill(false), alt: true}} : {}),
        '复制': {run: copy, alt: true},
        ...(!saved ? {
          '关联': async () => {
            if (!isSavedChatPath() || !await request('bind', {url: location.href})) {
              return render('请发送后再关联', false)
            }
            saved = true
            render('已关联分支', false)
          }
        } : {}),
        [job.isEmbed ? '同步回答' : '采纳并关闭']: async () => {
          await request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed})
          host.remove()
        },
        '✕': {run: close, alt: true}
      })
    }
    render(job.mode === 'notebook' ? 'Notebook 就绪' : native ? '分支已就绪' : '新会话就绪')
  }

  // ==========================================================================
  // Conversation-Bound Agent Scheduled Task Detector & Wake-Up Injector
  // ==========================================================================
  const MAX_SCHED_DELAY_MS = 30 * 24 * 60 * 60 * 1000
  const PLACEHOLDER_PROMPTS = new Set([
    '...',
    '…',
    '下一次要检查或执行的任务',
    '到点后注入本对话让你继续执行的具体指令',
    '在此填写到点要注入执行的任务指令'
  ])
  const reportedScheduleSigs = new Set()
  const handledWakeTickets = new Set()
  let wakeBusy = false
  let lastLocalSendAt = 0
  let watchedConvId = ''
  let switchBaselineUntil = 0
  let lastCheckedHref = ''
  let pendingTurnText = ''
  let pendingTurnStableSince = 0

  function currentTargetId() {
    return chatIdOfPath(location.pathname) || extractNotebookIdFromHref(location.pathname) || ''
  }

  function parseSchedDurationMs(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw > 0 ? Math.min(MAX_SCHED_DELAY_MS, Math.max(1000, Math.round(raw * 60000))) : 0
    }
    if (typeof raw !== 'string') return 0
    const m = stripZeroWidth(raw).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(ms|毫秒|s|sec|secs|second|seconds|秒|m|min|mins|minute|minutes|分|分钟|分鐘|h|hr|hrs|hour|hours|小时|小時|d|day|days|天)?$/i)
    if (!m) return 0
    const val = Number(m[1])
    if (!Number.isFinite(val) || val <= 0) return 0
    const u = (m[2] || 'm').toLowerCase()
    let mult = 60000
    if (u === 'ms' || u === '毫秒') mult = 1
    else if (/^(s|sec|secs|second|seconds|秒)$/.test(u)) mult = 1000
    else if (/^(m|min|mins|minute|minutes|分|分钟|分鐘)$/.test(u)) mult = 60000
    else if (/^(h|hr|hrs|hour|hours|小时|小時)$/.test(u)) mult = 3600000
    else if (/^(d|day|days|天)$/.test(u)) mult = 86400000
    return Math.min(MAX_SCHED_DELAY_MS, Math.max(1000, Math.round(val * mult)))
  }

  function parseSchedTimestampMs(raw, now) {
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
    const p = Date.parse(txt)
    return Number.isFinite(p) && p > now ? p : 0
  }

  function normalizeSchedObj(obj, sig, now) {
    if (!obj || typeof obj !== 'object') return null
    const act = String(obj.action || (obj.cancel ? 'cancel' : 'create')).trim().toLowerCase()
    if (act === 'cancel' || act === 'stop' || act === 'clear') {
      return {action: 'cancel', targetId: typeof obj.cancel === 'string' ? obj.cancel : (obj.id || 'all'), rawSignature: sig}
    }
    const prompt = stripZeroWidth(String(obj.prompt ?? obj.task ?? obj.message ?? obj.instruction ?? '')).trim().slice(0, 8000)
    if (!prompt || PLACEHOLDER_PROMPTS.has(prompt)) return null

    let delayMs = 0
    if (obj.delayMs && Number.isFinite(Number(obj.delayMs))) delayMs = Math.min(MAX_SCHED_DELAY_MS, Math.max(1000, Math.round(Number(obj.delayMs))))
    else if (obj.inSeconds != null && Number.isFinite(Number(obj.inSeconds))) delayMs = parseSchedDurationMs(String(obj.inSeconds) + 's')
    else if (obj.inMinutes != null && Number.isFinite(Number(obj.inMinutes))) delayMs = parseSchedDurationMs(Number(obj.inMinutes))
    else if (obj.delay != null || obj.in != null || obj.after != null) delayMs = parseSchedDurationMs(obj.delay ?? obj.in ?? obj.after)

    let intervalMs = 0
    if (obj.intervalMs && Number.isFinite(Number(obj.intervalMs))) intervalMs = Math.max(5000, Math.round(Number(obj.intervalMs)))
    else if (obj.intervalMinutes != null && Number.isFinite(Number(obj.intervalMinutes)) && Number(obj.intervalMinutes) > 0) intervalMs = Math.max(5000, parseSchedDurationMs(Number(obj.intervalMinutes)))
    else if (obj.every != null || obj.interval != null) {
      const pe = parseSchedDurationMs(obj.every ?? obj.interval)
      if (pe > 0) intervalMs = Math.max(5000, pe)
    }

    let runAt = parseSchedTimestampMs(obj.at ?? obj.runAt, now)
    if (!runAt) {
      const eff = delayMs || intervalMs
      if (!eff) return null
      runAt = now + eff
    }
    const rawMax = Number(obj.repeat ?? obj.maxRuns ?? (intervalMs > 0 ? 5 : 1))
    const maxRuns = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(50, Math.round(rawMax)) : 1
    const title = stripZeroWidth(String(obj.title || prompt)).replace(/\s+/g, ' ').trim().slice(0, 60)
    return {
      action: 'create',
      title,
      prompt,
      runAt,
      delayMs: Math.max(1000, runAt - now),
      intervalMs: maxRuns > 1 ? intervalMs : 0,
      maxRuns: intervalMs > 0 ? maxRuns : 1,
      allowSelfReschedule: obj.allowSelfReschedule !== false,
      rawSignature: sig
    }
  }

  function extractDirectivesFromTextAndDom(turnEl) {
    const now = Date.now()
    const out = []
    const seen = new Set()
    const pushIfValid = (obj, rawSig) => {
      const sig = stripZeroWidth(String(rawSig || '')).replace(/\s+/g, ' ').trim().slice(0, 300)
      if (!sig || seen.has(sig)) return
      const norm = normalizeSchedObj(obj, sig, now)
      if (norm) {
        seen.add(sig)
        out.push(norm)
      }
    }

    for (const codeEl of (turnEl.querySelectorAll?.('code-block, pre, code') || [])) {
      const wrapperText = normalize(codeEl.closest?.('code-block')?.innerText || codeEl.parentElement?.innerText || '')
      const rawCode = stripZeroWidth(codeEl.innerText || codeEl.textContent || '').trim()
      const braceStart = rawCode.indexOf('{')
      const braceEnd = rawCode.lastIndexOf('}')
      if (braceStart >= 0 && braceEnd > braceStart) {
        const candidate = rawCode.slice(braceStart, braceEnd + 1)
        const hasHeader = /\bacw[-_]schedule\b/i.test(wrapperText) || /\bacw[-_]schedule\b/i.test(codeEl.className || '')
        if (hasHeader || /"acwSchedule"\s*:\s*true/i.test(candidate) || /"type"\s*:\s*"acw-schedule"/i.test(candidate)) {
          try { pushIfValid(JSON.parse(candidate), candidate) } catch {}
        }
      }
    }

    const text = stripZeroWidth(body(turnEl).innerText || body(turnEl).textContent || '').trim()
    if (!text) return out

    for (const m of text.matchAll(/```(?:acw-schedule|acw_schedule|json)?\s*\r?\n?([\s\S]*?)```/gi)) {
      const inner = (m[1] || '').trim()
      const isExplicit = /^```(?:acw-schedule|acw_schedule)\b/i.test(m[0])
      if (!inner.startsWith('{')) continue
      try {
        const parsed = JSON.parse(inner)
        if (!isExplicit && !parsed.acwSchedule && parsed.type !== 'acw-schedule') continue
        pushIfValid(parsed, inner)
      } catch {}
    }

    for (const m of text.matchAll(/(?:acw[-_]schedule(?:\s+(?:copy(?:\s+code)?|复制(?:代码)?))?\s*)?(\{[^{}]{10,2000}\})/gi)) {
      const cand = (m[1] || '').trim()
      const hasHeader = /^acw[-_]schedule\b/i.test(m[0].trim())
      if (!hasHeader && !/"acwSchedule"\s*:\s*true/i.test(cand) && !/"type"\s*:\s*"acw-schedule"/i.test(cand)) continue
      try { pushIfValid(JSON.parse(cand), cand) } catch {}
    }

    for (const m of text.matchAll(/\[ACW[-_]SCHEDULE\s*:\s*([^\]]+)\]/gi)) {
      const rawBody = (m[1] || '').trim()
      const obj = {}
      for (const part of rawBody.split(/\s*\|\s*/)) {
        const eq = part.indexOf('=')
        if (eq > 0) obj[part.slice(0, eq).trim()] = part.slice(eq + 1).trim()
      }
      pushIfValid(obj, rawBody)
    }

    return out
  }

  function formatDelayHuman(ms) {
    const sec = Math.max(1, Math.round(ms / 1000))
    if (sec < 60) return `${sec} 秒`
    const min = Math.round(sec / 60)
    if (min < 60) return `${min} 分钟`
    const hr = (min / 60).toFixed(1).replace(/\.0$/, '')
    return `${hr} 小时`
  }

  function flashScheduleBadge(text) {
    const badge = document.createElement('div')
    if (!badge.dataset) badge.dataset = {}
    badge.dataset.acwOwner = INSTANCE_ID
    badge.setAttribute('data-acw-owner', INSTANCE_ID)
    badge.style.cssText = 'all:initial;position:fixed;right:14px;bottom:52px;z-index:2147483647;font:500 12px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#ecfdf5;background:rgba(6,78,59,0.94);backdrop-filter:blur(10px);border:1px solid rgba(167,243,208,0.3);border-radius:12px;padding:7px 13px;box-shadow:0 10px 28px rgba(15,23,42,0.24);pointer-events:none;max-width:340px'
    badge.textContent = text
    document.documentElement.append(badge)
    setTimeout(() => badge.remove(), 3600)
  }

  function markExistingTurnsHistorical() {
    const cid = currentTargetId()
    if (!cid || isGenerating()) return
    for (const turn of getAnswerTurns()) {
      for (const dir of extractDirectivesFromTextAndDom(turn)) {
        const key = `${cid}::${dir.rawSignature}`
        if (reportedScheduleSigs.has(key)) continue
        reportedScheduleSigs.add(key)
        request('registerAgentSchedule', {directive: dir, targetUrl: location.href, historical: true}).catch(() => {})
      }
    }
  }

  function syncConversationWatchState() {
    if (location.href !== lastCheckedHref) {
      lastCheckedHref = location.href
      setTimeout(checkPendingWake, 45)
    }
    const cid = currentTargetId()
    if (cid !== watchedConvId) {
      const prevWasBlank = !watchedConvId
      watchedConvId = cid
      pendingTurnText = ''
      pendingTurnStableSince = 0
      if (cid && !prevWasBlank && !isGenerating() && Date.now() - lastLocalSendAt > 8000) {
        switchBaselineUntil = Date.now() + 900
      } else {
        switchBaselineUntil = 0
      }
    }
  }

  function scanAgentSchedules() {
    if (!isAlive() || pageUnloading) return
    const cid = currentTargetId()
    if (!cid) return
    if (isGenerating()) {
      switchBaselineUntil = 0
      pendingTurnStableSince = 0
      return
    }

    const turns = getAnswerTurns()
    if (!turns.length) return

    if (switchBaselineUntil && Date.now() < switchBaselineUntil) {
      markExistingTurnsHistorical()
      return
    }

    const latest = turns[turns.length - 1]
    const curText = normalize(body(latest).innerText || body(latest).textContent || '')
    if (!curText) return
    if (curText !== pendingTurnText) {
      pendingTurnText = curText
      pendingTurnStableSince = Date.now()
      return
    }
    if (Date.now() - pendingTurnStableSince < 320) return

    const directives = extractDirectivesFromTextAndDom(latest)
    if (!directives.length) return

    const activeNb = detectActiveNotebook()
    const chatTitle = getCurrentChatTitle() || activeNb?.title || ''

    for (const dir of directives) {
      const key = `${cid}::${dir.rawSignature}`
      if (reportedScheduleSigs.has(key)) continue
      reportedScheduleSigs.add(key)
      request('registerAgentSchedule', {
        directive: dir,
        targetUrl: location.href,
        chatTitle,
        historical: false
      }).then(res => {
        if (res?.created) {
          const waitLabel = formatDelayHuman(res.created.nextRunAt - Date.now())
          const loopLabel = res.created.maxRuns > 1 ? `（共 ${res.created.maxRuns} 次）` : ''
          flashScheduleBadge(`⏰ Gemini 已设定定时任务：${waitLabel}后自动回到本对话唤起${loopLabel}`)
        } else if (res?.cancelled) {
          flashScheduleBadge(`⏰ 已按 Gemini 指令取消本对话的 ${res.cancelled} 个定时任务`)
        }
      }).catch(() => {})
    }
  }

  async function executeWakeTicket(ticket) {
    if (!ticket?.ticketId || handledWakeTickets.has(ticket.ticketId) || wakeBusy) return false
    const cid = currentTargetId()
    if (!cid || cid !== ticket.targetId) return false

    wakeBusy = true
    handledWakeTickets.add(ticket.ticketId)
    const {host, show} = surface()
    host.style.cssText += isPanelEmbed ? ';bottom:82px;right:12px;' : ';bottom:20px;right:16px;'

    try {
      show('⏰ 定时任务到点，正在定位输入框并唤起 Gemini…')

      const genEnd = Date.now() + 45000
      while (Date.now() < genEnd && isAlive() && isGenerating()) {
        scanAndApprove()
        await pause(260)
      }

      const editor = await findSettledEditor(12000)
      if (!editor) {
        handledWakeTickets.delete(ticket.ticketId)
        show('⏰ 未找到输入框，请确认当前会话可输入', {'关闭': {run: () => host.remove(), alt: true}})
        return false
      }

      const performInjectAndSend = async () => {
        lastLocalSendAt = Date.now()
        const baseUserCount = getUserTurns().length
        const baseAnsCount = getAnswerTurns().length
        const probe = normalize(ticket.rawPrompt || ticket.prompt).slice(0, 20)

        for (let attempt = 0; attempt < 3; attempt++) {
          const ed = findEditor() || editor
          if (readEditorText(ed)) clearEditorContents(ed)
          if (!writeDraftToEditor(ed, ticket.prompt)) {
            await pause(160)
            continue
          }
          await triggerSendAction(ed)
          lastLocalSendAt = Date.now()
          const confirmed = getUserTurns().length > baseUserCount ||
            (probe && getLatestUserText().includes(probe)) ||
            isGenerating() ||
            getAnswerTurns().length > baseAnsCount ||
            !readEditorText(ed)
          if (confirmed) {
            await request('scheduleDelivered', {taskId: ticket.taskId, url: location.href}).catch(() => {})
            const stepSuffix = ticket.maxRuns > 1 ? ` (${ticket.runNumber}/${ticket.maxRuns})` : ''
            show(`✓ 定时任务已注入并唤起 Gemini${stepSuffix}`)
            setTimeout(() => host.remove(), 2200)
            return true
          }
        }
        show('⏰ 自动写入失败，请点击重试', {'重试发送': () => performInjectAndSend(), '✕': {run: () => host.remove(), alt: true}})
        return false
      }

      const existing = readEditorText(editor)
      if (existing && document.activeElement === editor) {
        show('⏰ 定时任务已到点（检测到你正在输入草稿）', {
          '立即覆盖并唤起': () => performInjectAndSend(),
          '✕': {run: () => host.remove(), alt: true}
        })
        return true
      }

      return await performInjectAndSend()
    } finally {
      wakeBusy = false
    }
  }

  function checkPendingWake() {
    if (!isAlive() || wakeBusy || pageUnloading) return
    const cid = currentTargetId()
    if (!cid) return
    request('checkPendingWake').then(ticket => {
      if (ticket && ticket.targetId === cid) {
        executeWakeTicket(ticket).catch(() => {})
      }
    }).catch(() => {})
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      const ed = findEditor()
      if (ed && (document.activeElement === ed || ed.contains?.(document.activeElement))) {
        lastLocalSendAt = Date.now()
      }
    }
  }, true)

  document.addEventListener('click', e => {
    const btn = e.target?.closest?.('button')
    if (btn && btn === findSendButton()) {
      lastLocalSendAt = Date.now()
    }
  }, true)

  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (!isAlive()) return false
    if (m?.type === 'acwStateUpdated') {
      refreshRuntimeState()
      reply({ok: true})
      return false
    }
    if (m?.type === 'harvest') {
      reply({answer: getLatestAnswerText()})
      return false
    }
    if (m?.type === 'inspectConversation') {
      const activeNb = detectActiveNotebook()
      reply({
        url: location.href,
        title: getCurrentChatTitle() || activeNb?.title || '',
        notebookUrl: activeNb?.url || '',
        notebookTitle: activeNb?.title || ''
      })
      return false
    }
    if (m?.type === 'injectScheduleProtocol') {
      ;(async () => {
        const editor = await findSettledEditor(5000)
        if (!editor) {
          reply({ok: false})
          return
        }
        const cur = readEditorText(editor)
        const combined = cur ? `${cur}\n\n${m.text || ''}` : String(m.text || '')
        if (cur) clearEditorContents(editor)
        const ok = writeDraftToEditor(editor, combined)
        if (ok && m.autoSend) {
          lastLocalSendAt = Date.now()
          await triggerSendAction(editor)
        }
        reply({ok})
      })()
      return true
    }
    if (m?.type === 'executeWake' && m.ticket) {
      const cid = currentTargetId()
      if (!cid || cid !== m.ticket.targetId) {
        reply({accepted: false})
        return false
      }
      reply({accepted: true})
      executeWakeTicket(m.ticket).catch(() => {})
      return false
    }
    if (m?.type === 'scanNotebooks') {
      ;(async () => {
        if (m.expand && !isNotebookLmHost) {
          const expandBtn = [...document.querySelectorAll(
            'button[aria-label*="展开/收起“笔记本”"][aria-expanded="false"], button[aria-label*="Notebooks" i][aria-expanded="false"]'
          )].find(b => isVisible(b))
          if (expandBtn) {
            expandBtn.click()
            await pause(350)
          }
        }
        const list = collectNotebooksOnPage()
          .map(({id, title, url}) => ({id, title: cleanDisplayTitle(title), url}))
          .filter(x => x.id && x.url)
        reply({notebooks: list, activeNotebook: detectActiveNotebook()})
      })()
      return true
    }
    if (m?.type === 'relayToTaonex') {
      dispatchToTaonexPage({
        title: m.title || '',
        text: m.text || '',
        url: m.url || location.href
      }).then(res => reply(res)).catch(() => reply({delivered: 'fallback'}))
      return true
    }
    return false
  })

  watchedConvId = currentTargetId()
  lastCheckedHref = location.href
  markExistingTurnsHistorical()
  syncEmbedLocationIfNeeded()
  checkAndRunHello()
  checkPendingWake()
})()
