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
  const ANSWER_SEL = 'model-response, response-container, [data-test-id="model-response"], chat-panel [data-role="assistant"], chat-panel .to-user-container, chat-panel .assistant-message, chat-panel .chat-message-assistant'
  const QUESTION_SEL = 'user-query, [data-test-id="user-query"], chat-panel [data-role="user"], chat-panel .from-user-container, chat-panel .user-message, chat-panel .chat-message-user'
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

  const normalize = s => (s || '').replace(/\s+/g, ' ').trim()
  const compact = s => (s || '').replace(/\s+/g, '')
  const body = turn => turn.querySelector?.('message-content, .model-response-text, .markdown, .message-text-content') || turn
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const path = () => location.origin + location.pathname.replace(/\/$/, '')
  const chatIdOfPath = p => {
    const m = (p || '').match(/^\/(?:u\/\d+\/)?(?:app\/([\w-]+)|notebook\/[\w-]+\/(?:app\/)?([\w-]+)|gem\/[\w-]+\/([\w-]+))\/?$/)
    return m ? (m[1] || m[2] || m[3] || '') : ''
  }
  const accountPrefix = () => (location.pathname.match(/^(\/u\/\d+)(?:\/|$)/)?.[1] || '')
  const isSavedChatPath = () => Boolean(chatIdOfPath(location.pathname))
  const isNotebookPath = () => /^\/(u\/\d+\/)?notebook\/[\w-]+(?:\/(?:app\/)?[\w-]+)?\/?$/.test(location.pathname)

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

  let lastApprovalAt = 0
  let bubble = null
  let bubbleFocused = false
  let destroyed = false
  const clickedButtons = new WeakMap()
  const pendingVerify = new WeakSet()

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
    const m = href.match(/\/app\/([\w-]+)(?:\/|\?|#|$)/)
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

  function readNotebookHeading() {
    const heading = document.querySelector(
      'project-chat-window h1, project-chat-window [data-test-id="notebook-title"], .notebook-title, notebook-header h1, [data-test-id="project-title"]'
    )
    if (heading) {
      const txt = normalize(heading.innerText || heading.textContent || '')
      if (txt) return txt
    }
    const titleInput = document.querySelector('notebook-header input, input.title-input')
    if (titleInput?.value && normalize(titleInput.value)) return normalize(titleInput.value)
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
      'a[href*="/notebook/"]'
    ].join(', ')
    for (const a of document.querySelectorAll(selectors)) {
      const nbId = extractNotebookIdFromHref(a.getAttribute('href') || '')
      if (!nbId) continue
      const labelNode = a.querySelector('.title-text, [data-test-id="notebook-title"], span') || a
      const rawTitle = normalize(labelNode.innerText || labelNode.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '')
      if (/^(new notebook|新建笔记本|all notebooks|所有笔记本)$/i.test(rawTitle)) continue
      const existing = byId.get(nbId)
      const active = isLinkMarkedActive(a)
      if (!existing) {
        byId.set(nbId, {
          id: nbId,
          title: rawTitle || `Notebook ${nbId.slice(0, 8)}`,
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
      const heading = readNotebookHeading() || getCurrentChatTitle()
      const prev = byId.get(currentNbId)
      byId.set(currentNbId, {
        id: currentNbId,
        title: heading || prev?.title || `Notebook ${currentNbId.slice(0, 8)}`,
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
      const hasSubChat = /^\/(u\/\d+\/)?notebook\/[\w-]+\/(?:app\/)?[\w-]+/.test(location.pathname)
      return {
        id: pathNbId,
        title: hit?.title || readNotebookHeading() || getCurrentChatTitle() || 'Notebook',
        url: buildGeminiNotebookUrl(pathNbId),
        onNotebookPage: !hasSubChat
      }
    }
    const activeInSidebar = all.find(x => x.active)
    if (activeInSidebar) {
      return {
        id: activeInSidebar.id,
        title: activeInSidebar.title,
        url: activeInSidebar.url,
        onNotebookPage: false
      }
    }
    return null
  }

  function syncNotebooksToWorker() {
    if (!isAlive()) return
    const list = collectNotebooksOnPage().map(({id, title, url}) => ({id, title, url}))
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
    if (isNotebookPath() && nbHeading) return nbHeading

    const currentId = extractChatIdFromHref(location.pathname)
    if (currentId) {
      const links = [...document.querySelectorAll('bard-sidenav a[href*="/app/"], conversations-list a[href*="/app/"]')]
      const hit = links.find(a => extractChatIdFromHref(a.getAttribute('href') || '') === currentId)
      if (hit) {
        const titleNode = hit.querySelector('[data-test-id="conversation-title"], .title-text') || hit
        const txt = normalize(titleNode.innerText || titleNode.textContent || hit.getAttribute('aria-label') || '')
        if (txt) return txt
      }
    }
    const headerTitle = document.querySelector('[data-test-id="conversation-title-button"], top-bar-actions .conversation-title, .conversation-title-text')
    if (headerTitle) {
      const txt = normalize(headerTitle.innerText || headerTitle.textContent || '')
      if (txt) return txt
    }
    const docTitle = normalize(document.title || '')
      .replace(/\s*[-–—|·]\s*Google\s+Gemini\s*$/i, '')
      .replace(/\s*[-–—|·]\s*Gemini\s+Notebook\s*$/i, '')
      .replace(/\s*[-–—|·]\s*NotebookLM\s*$/i, '')
      .replace(/\s*[-–—|·]\s*Gemini\s*$/i, '')
    if (docTitle && !/^(Google\s+Gemini|Gemini|Gemini\s+Notebook|NotebookLM)$/i.test(docTitle)) return docTitle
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
      menuTrigger.click()
      const renameItem = await wait(() => {
        const items = [...document.querySelectorAll('[data-test-id="rename-button"], [role="menuitem"], gem-menu-item, button.mat-mdc-menu-item')]
          .filter(el => isVisible(el))
        return items.find(el => {
          const txt = normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || '')
          if (/delete|remove|删除|刪除|置顶|pin/i.test(txt)) return false
          if (el.matches?.('[data-test-id="rename-button"]')) return true
          if (/^(rename|rename chat|重命名|重新命名|修改名称)$/i.test(txt)) return true
          const icons = [...(el.querySelectorAll?.('mat-icon') || [])]
          const hasEditIcon = icons.some(ic => /^(edit|drive_file_rename_outline)$/i.test(
            ic.getAttribute('fonticon') || ic.getAttribute('data-mat-icon-name') || normalize(ic.textContent)
          ))
          return hasEditIcon && /rename|重命名|重新命名/i.test(txt)
        }) || null
      }, 1400).catch(() => null)

      if (!renameItem) {
        document.querySelector('.cdk-overlay-backdrop')?.click?.()
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
        return false
      }

      ;(renameItem.querySelector?.('button') || renameItem).click()

      const input = await wait(() => {
        const candidates = [
          ...document.querySelectorAll('mat-dialog-container input, [role="dialog"] input, bard-sidenav input, conversations-list input, input[aria-label*="Rename" i], input[aria-label*="重命名"]')
        ].filter(el => isVisible(el) && !el.disabled && el.type !== 'search')
        return candidates[0] || null
      }, 1500).catch(() => null)

      if (!input) return false

      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
      if (setter) setter.call(input, desiredTitle)
      else input.value = desiredTitle
      input.dispatchEvent(new InputEvent('input', {bubbles: true, data: desiredTitle}))
      input.dispatchEvent(new Event('change', {bubbles: true}))

      await pause(80)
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
        saveBtn.click()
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
        row.style.borderLeft = '2px solid #5d9841'
        row.style.marginLeft = '6px'
      }
      return
    }

    if (!foldBar) {
      foldBar = document.createElement('button')
      foldBar.id = 'acw-sidebar-fold-bar'
      foldBar.type = 'button'
      foldBar.setAttribute('data-acw-owner', INSTANCE_ID)
      foldBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;width:calc(100% - 16px);margin:4px 8px 6px;padding:6px 11px;border-radius:999px;border:1px solid #88aa6c55;background:#eaf4d744;color:inherit;font:600 12px/1.4 system-ui,sans-serif;cursor:pointer;text-align:left'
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
      row.style.borderLeft = '2px solid #5d9841'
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
      : `⑂ 侧边分支 (${branchRows.length}) · 点击折叠收起`
    if (foldBar.textContent !== labelText) foldBar.textContent = labelText
  }

  function cleanToken(raw) {
    if (typeof raw !== 'string') return ''
    return raw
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
    badge.style.cssText = 'all:initial;position:fixed;right:14px;bottom:14px;z-index:2147483647;font:600 12px/1.5 system-ui;color:#f4fff8;background:#123d34;border-radius:10px;padding:7px 12px;box-shadow:0 4px 16px #092d2e33;pointer-events:none'
    badge.textContent = '⚡ 已自动放行权限 · ' + label
    document.documentElement.append(badge)
    setTimeout(() => badge.remove(), 1800)
  }

  function scanAndApprove() {
    if (!isAlive()) return
    purgeStaleSurfaces()
    syncEmbedLocationIfNeeded()
    if (isNotebookLmHost) syncNotebooksToWorker()
    else organizeGeminiSidebar()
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
      }, 140)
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

  function checkAndRunHello() {
    if (!isAlive()) return
    request('hello').then(job => {
      if (!job) return
      const token = `${job.id}:${job.seq || 0}:${job.mode}`
      if (token === activeJobToken) return
      activeJobToken = token
      run(job)
    }).catch(() => {})
  }

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!isAlive()) return
      if (area === 'local' && (changes.settings || changes.nodes)) {
        refreshRuntimeState()
      }
      if (isPanelEmbed && area === 'session' && changes['job:embed']?.newValue?.phase === 'init') {
        setTimeout(checkAndRunHello, 40)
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
    }, 120)
  })
  if (document.documentElement) {
    approvalObserver.observe(document.documentElement, {childList: true, subtree: true, attributes: true})
  }
  approvalInterval = setInterval(scanAndApprove, 950)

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
      '.bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font:13px/1.5 system-ui,sans-serif;color:#f4fff8;background:#123d34;border-radius:14px;box-shadow:0 8px 28px #092d2e3d;padding:8px 11px}',
      'span{margin-right:2px}',
      'input{font:13px/1.4 system-ui,sans-serif;color:#12352d;background:#f5faf4;border:1px solid #9ec4a9;border-radius:9px;padding:6px 10px;min-width:210px;flex:1;outline:none}',
      'input:focus{border-color:#d6f777;box-shadow:0 0 0 2px #d6f77755}',
      'button{font:600 12.5px/1.3 system-ui,sans-serif;color:#12352d;background:#d6f777;border:0;border-radius:9px;cursor:pointer;padding:7px 11px;white-space:nowrap}',
      'button.alt{background:#215549;color:#ebfff3}',
      'button:hover{background:white;color:#12352d}',
      'button:disabled{opacity:.55;cursor:default}'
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
              ? {'立即刷新页面': () => location.reload(), '关闭': {run: () => host.remove(), alt: true}}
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
      'model-response, [data-test-id="model-response"], user-query, [data-test-id="user-query"], response-container, [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant, [data-role="user"], .from-user-container, .user-message, .chat-message-user'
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
      const outer = raw.closest?.('model-response, [data-test-id="model-response"], [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant') || raw
      if (!seen.has(outer)) {
        seen.add(outer)
        out.push(outer)
      }
    }
    return out
  }

  function getLatestAnswerText() {
    const turns = getAnswerTurns()
    if (!turns.length) return ''
    const last = body(turns[turns.length - 1])
    return normalize(last.innerText || last.textContent || '')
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
    const quote = sel.toString().trim()
    if (!quote) return

    const answerTurns = getAnswerTurns()
    const outerAnswer = turn.closest?.('model-response, [data-test-id="model-response"], [data-role="assistant"], .to-user-container, .assistant-message, .chat-message-assistant') ||
      (turn.matches?.(ANSWER_SEL) ? turn : null)
    const turnIndex = outerAnswer ? answerTurns.indexOf(outerAnswer) : -1
    const isAnswerTurn = Boolean(outerAnswer) || Boolean(turn.querySelector?.(ANSWER_SEL))
    const isQuestionTurn = !isAnswerTurn && turn.matches?.(QUESTION_SEL)
    const role = isQuestionTurn ? 'user' : 'answer'
    const source = location.pathname
    const activeNb = detectActiveNotebook()
    const parentTitle = getCurrentChatTitle() || activeNb?.title || ''
    const rect = range.getBoundingClientRect()
    const {show, host} = surface()
    bubble = host
    host.style.left = Math.max(8, Math.min(innerWidth - 460, rect.left)) + 'px'
    host.style.top = (rect.top > 68 ? rect.top - 58 : Math.min(innerHeight - 68, rect.bottom + 48)) + 'px'
    const signature = isAnswerTurn ? fingerprint(outerAnswer || turn) : Promise.resolve('')

    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 8000
    const inSidebar = settings.openMode === 'embed'
    const directNotebookMode = Boolean(activeNb?.onNotebookPage || isNotebookLmHost)
    input.placeholder = directNotebookMode
      ? (inSidebar ? '输入 Notebook 侧边问题，回车直接在右侧栏回答…' : '输入 Notebook 问题，回车在新分页回答…')
      : role === 'answer'
        ? (inSidebar ? '输入侧边问题，回车直接在右侧栏创建分支回答…' : '输入追问，回车直接在新分页分支回答…')
        : '输入补充追问（可选）…'
    input.onfocus = () => { bubbleFocused = true }
    input.onblur = () => { bubbleFocused = false }

    const submitCapture = async (launch, useNotebook = false) => {
      const anchor = await signature
      if (location.pathname !== source) throw Error('会话已变化，请重新选择')
      const question = input.value.trim()
      await request('capture', {
        quote,
        role,
        anchor,
        turnIndex,
        question,
        parentTitle,
        notebookUrl: activeNb?.url || '',
        notebookTitle: activeNb?.title || '',
        useNotebook: Boolean(useNotebook || directNotebookMode),
        launch
      })
      const doneMsg = !launch
        ? '已存入工作台侧栏'
        : (useNotebook || directNotebookMode)
          ? '已在右侧边栏启动 Notebook 侧边回答'
          : (inSidebar ? '已在右侧边栏启动分支回答' : '已创建分支并开始回答')
      show(doneMsg)
      setTimeout(() => host.remove(), 1400)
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

    const primaryLabel = directNotebookMode
      ? '⑂ Notebook 侧边回答'
      : (inSidebar ? '⑂ 侧边回答' : '⑂ 分支回答')
    const actions = {
      [primaryLabel]: () => submitCapture(true, directNotebookMode)
    }
    if (activeNb && !directNotebookMode) {
      const shortNb = (activeNb.title || 'Notebook').slice(0, 10)
      actions[`📓 ${shortNb} 新对话`] = {run: () => submitCapture(true, true), alt: true}
    }
    actions['仅存侧栏'] = {run: () => submitCapture(false, false), alt: true}

    show('', actions, input)
  }

  function onMouseUp(e) {
    if (!isAlive()) return
    if (!e.isTrusted || e.button !== 0) return
    if (bubble && e.composedPath().includes(bubble)) return
    setTimeout(offer, 0)
  }
  function onKeyUp(e) {
    if (!isAlive()) return
    if (bubble && e.composedPath().includes(bubble)) return
    if (e.key === 'Escape') bubble?.remove()
    else if (e.shiftKey) offer()
  }
  function onScroll() {
    if (!isAlive()) return
    if (!bubbleFocused) bubble?.remove()
  }

  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('keyup', onKeyUp)
  window.addEventListener('scroll', onScroll, true)

  async function wait(read, timeout = 15000) {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      if (!isAlive()) throw Error('扩展已更新')
      const result = await read()
      if (result) return result
      await pause(200)
    }
    throw Error('未确认原生分支，请勿在原会话中发送。')
  }

  function findEditor() {
    const selectors = [
      'project-chat-window rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"][role="textbox"]',
      'div.ql-editor[contenteditable="true"]',
      '[contenteditable="true"][aria-label*="Ask Gemini" i]',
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
        if (el.disabled || !isVisible(el)) continue
        return el
      }
    }
    return null
  }

  function readEditorText(editor) {
    if (!editor) return ''
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      return normalize(editor.value || '')
    }
    return normalize(editor.innerText || editor.textContent || '')
  }

  function findMoreOptionsButton(turn) {
    const scope = turn.closest?.('.conversation-container') || turn
    const direct = scope.querySelector(
      '[data-test-id="more-menu-button"] button, button[data-test-id="more-menu-button"], button[aria-label="Show more options"], button[aria-label="More options"], button[aria-label*="more options" i], button[aria-label*="更多选项"], button[aria-label*="更多操作"], button[aria-label="更多"], button[aria-label*="顯示更多"], button[mattooltip*="更多"], button[mattooltip*="More" i]'
    )
    if (direct) return direct
    for (const icon of scope.querySelectorAll('mat-icon')) {
      const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
      if (name === 'more_vert' || name === 'more_horiz') {
        const btn = icon.closest('button')
        if (btn) return btn
      }
    }
    return null
  }

  function findBranchMenuItem() {
    const byId = [...document.querySelectorAll('[data-test-id="branch-button"]')].filter(x => x.getClientRects().length)
    if (byId.length === 1) return byId[0]
    const candidates = [...document.querySelectorAll('[role="menuitem"], mat-menu-item, gem-menu-item, .cdk-overlay-container button')].filter(el => {
      if (!el.getClientRects().length) return false
      const label = normalize(el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')
      if (/branch in new chat|在新对话中创建分支|在新對話中建立分支|创建分支|分叉对话/i.test(label)) return true
      for (const icon of (el.querySelectorAll?.('mat-icon') || [])) {
        const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
        if (name === 'call_split' || name === 'fork_right' || name === 'alt_route') return true
      }
      return false
    })
    return candidates.length === 1 ? candidates[0] : null
  }

  function findSendButton() {
    const selectors = [
      '.send-button.submit button',
      'button.send-button',
      'button[data-test-id="send-button"]',
      'button[aria-label="Send message"]',
      'button[aria-label="发送消息"]',
      'button[aria-label="发送"]',
      'button[aria-label="傳送訊息"]',
      'button[aria-label*="Send message" i]',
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
      for (const icon of (btn.querySelectorAll?.('mat-icon') || [])) {
        const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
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
    for (const icon of document.querySelectorAll('button mat-icon')) {
      const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || normalize(icon.textContent)).toLowerCase()
      if ((name === 'stop' || name === 'stop_circle') && isVisible(icon.closest('button'))) return true
    }
    const turns = getAnswerTurns()
    const latest = turns[turns.length - 1]
    if (!latest) return false
    if (latest.getAttribute?.('aria-busy') === 'true' || latest.querySelector?.('[aria-busy="true"]')) return true
    const spinner = latest.querySelector?.('mat-progress-spinner, mat-spinner, [role="progressbar"]')
    return Boolean(spinner && isVisible(spinner))
  }

  function writeDraftToEditor(editor, text) {
    editor.focus()
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value')?.set
      if (setter) setter.call(editor, text)
      else editor.value = text
      editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}))
      editor.dispatchEvent(new Event('change', {bubbles: true}))
      return Boolean(readEditorText(editor))
    }
    try {
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.execCommand('insertText', false, text)
    } catch {}
    if (!readEditorText(editor)) {
      const lines = text.split('\n')
      const nodes = lines.map(line => {
        const p = document.createElement('p')
        if (line) p.textContent = line
        else p.append(document.createElement('br'))
        return p
      })
      editor.replaceChildren(...nodes)
    }
    editor.classList?.remove?.('ql-blank')
    editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}))
    editor.dispatchEvent(new Event('change', {bubbles: true}))
    return Boolean(readEditorText(editor))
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
    return wait(async () => {
      const turns = getAnswerTurns()
      if (!turns.length) return null

      let candidates = turns.filter(el => normalize(body(el).innerText || body(el).textContent || '').includes(normQuote))
      if (!candidates.length && compactQuote.length >= 6) {
        candidates = turns.filter(el => compact(body(el).innerText || body(el).textContent || '').includes(compactQuote))
      }
      if (!candidates.length) return null
      // Unique quote match: return directly! Never fail because responsive 420px layout or thinking blocks changed turn hash.
      if (candidates.length === 1) return candidates[0]

      if (job.anchor) {
        const exactHash = []
        for (const el of candidates) {
          if (await fingerprint(el) === job.anchor) exactHash.push(el)
        }
        if (exactHash.length === 1) return exactHash[0]
      }
      if (typeof job.turnIndex === 'number' && job.turnIndex >= 0 && candidates.includes(turns[job.turnIndex])) {
        return turns[job.turnIndex]
      }
      return candidates[candidates.length - 1]
    }, 14000).catch(() => null)
  }

  async function fork(job, show) {
    const sourceChatId = chatIdOfPath(new URL(job.source).pathname)
    show(job.isEmbed ? '正在侧边页面定位原回答并创建分支…' : '正在定位原回答并创建分支…')
    const turn = await locateTargetTurn(job)

    if (!turn) {
      show(job.notebookUrl ? '正在侧边 Notebook 新对话中回答…' : '正在侧边新对话中带引用回答…')
      await request('fallback')
      return 'auto-fallback'
    }

    // Scroll to the bottom action bar (<message-actions>) of tall responses so ⋮ More options is mounted & visible!
    const actionZone = turn.querySelector?.('message-actions') || turn
    actionZone.scrollIntoView?.({block: 'end'})
    for (const target of [turn, turn.querySelector?.('response-container'), actionZone].filter(Boolean)) {
      try {
        target.dispatchEvent(new Event('pointerenter', {bubbles: true}))
        target.dispatchEvent(new Event('mouseenter', {bubbles: true}))
        target.dispatchEvent(new Event('mouseover', {bubbles: true}))
      } catch {}
    }

    const more = await wait(() => findMoreOptionsButton(turn), 3500).catch(() => null)
    if (!more) {
      show(job.notebookUrl ? '此回答无分叉菜单，正在侧边 Notebook 新对话中回答…' : '此回答无分叉菜单，正在侧边新对话中回答…')
      await request('fallback')
      return 'auto-fallback'
    }
    if (chatIdOfPath(location.pathname) !== sourceChatId || !more.isConnected) throw Error('原会话已变化。')
    more.click()

    let sawOpenMenuAt = 0
    const item = await wait(() => {
      const found = findBranchMenuItem()
      if (found) return found
      const menuOpen = document.querySelector('[role="menu"], .mat-mdc-menu-panel, gem-popover-menu')
      if (menuOpen && isVisible(menuOpen)) {
        if (!sawOpenMenuAt) sawOpenMenuAt = Date.now()
        else if (Date.now() - sawOpenMenuAt >= 900) return 'NO_BRANCH_OPTION'
      }
      return null
    }, 3000).catch(() => null)

    if (!item || item === 'NO_BRANCH_OPTION') {
      dismissOpenMenus()
      show(job.notebookUrl ? '此会话无分叉按钮，正在侧边 Notebook 中发起新对话…' : '此会话无分叉按钮，正在侧边新会话中带引用回答…')
      await request('fallback')
      return 'auto-fallback'
    }

    if (chatIdOfPath(location.pathname) !== sourceChatId) throw Error('原会话已变化。')
    show('正在创建侧边分支…')
    const command = item.querySelector?.('button') || item
    command.click()
    await wait(() => {
      const nowId = chatIdOfPath(location.pathname)
      return Boolean(nowId && nowId !== sourceChatId)
    }, 25000)
    syncEmbedLocationIfNeeded()
    if (!await request('bind', {url: location.href})) throw Error('无法关联，请在工作台手动关联新链接。')
    return 'forked'
  }

  async function triggerSendAction(editor) {
    const sendBtn = await wait(() => findSendButton(), 3500).catch(() => null)
    if (sendBtn) {
      sendBtn.click()
    } else {
      editor.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}))
    }
    // Verify submission actually landed; retry once after 1.1s if draft is still sitting in editor!
    await pause(1100)
    if (isAlive() && editor.isConnected && readEditorText(editor) && !isGenerating()) {
      editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: ''}))
      const retryBtn = await wait(() => findSendButton(), 1500).catch(() => null)
      if (retryBtn) retryBtn.click()
      else editor.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}))
    }
  }

  async function autoSendAndHarvest(job, show, host) {
    let keepOpen = !job.autoClose
    const sourceChatId = chatIdOfPath(new URL(job.source).pathname)
    const baseCount = getAnswerTurns().length
    const baseLast = getLatestAnswerText()

    const editor = await wait(() => {
      const ed = findEditor()
      return ed && !readEditorText(ed) ? ed : null
    }, 12000).catch(() => null)

    if (!editor || !writeDraftToEditor(editor, job.draft)) {
      return false
    }

    await triggerSendAction(editor)

    const renderWaiting = text => {
      const actions = {}
      if (!keepOpen && !job.isEmbed) {
        actions['保留此分页'] = {
          run: () => {
            keepOpen = true
            renderWaiting('⚡ 正在等待回答（完成后将保留此分页）…')
          },
          alt: true
        }
      }
      actions[job.isEmbed ? '同步当前内容' : '立即采纳并关闭'] = {
        run: async () => {
          await request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed})
          host.remove()
        }
      }
      actions['收起'] = {run: () => host.remove(), alt: true}
      show(text, actions)
    }

    const nbPrefix = job.mode === 'notebook' ? 'Notebook ' : ''
    if (job.isEmbed) {
      renderWaiting(`⚡ 已发送 ${nbPrefix}侧边问题 · 正在生成并同步结论…`)
    } else {
      renderWaiting(
        job.autoClose
          ? `⚡ 已自动发送 ${nbPrefix}问题 · 回答完成后将自动保存结论并关闭此分页…`
          : `⚡ 已自动发送 ${nbPrefix}问题 · 正在同步回答到工作台…`
      )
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

    while (Date.now() < deadline && isAlive()) {
      await pause(300)
      await bindIfReady()
      scanAndApprove()

      const turns = getAnswerTurns()
      const currentText = turns.length ? normalize(body(turns[turns.length - 1]).innerText || body(turns[turns.length - 1]).textContent || '') : ''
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

      if (busy || pendingCards || !currentText || (turns.length === baseCount && currentText === baseLast)) {
        stableSince = Date.now()
        continue
      }

      if (!stableSince) stableSince = Date.now()
      if (Date.now() - stableSince >= 1600) {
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
          show('✓ 回答已同步到对话树结论，可继续在此侧边页追问。', {
            '收起提示': {run: () => host.remove(), alt: true}
          })
          setTimeout(() => host.remove(), 2600)
        } else if (keepOpen) {
          show('✓ 回答已自动保存到工作台结论。', {
            '关闭此分页': () => request('cancel', {closeTab: true}),
            '收起': {run: () => host.remove(), alt: true}
          })
        }
        return true
      }
    }
    if (!isAlive()) return true
    show('等待回答超时，可继续查看或手动采纳结论。', {
      [job.isEmbed ? '同步结论' : '采纳并关闭分页']: () => request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed}),
      '收起': {run: () => host.remove(), alt: true}
    })
    return true
  }

  async function run(job) {
    if (job.settings) settings = {...settings, ...job.settings}
    const {host, show} = surface()
    host.style.cssText += ';top:10px;left:12px;right:12px;'
    const close = () => { host.remove(); request('cancel').catch(() => {}) }
    const native = job.mode === 'native' || job.mode === 'bound'

    if (job.mode === 'native') {
      try {
        const forkStatus = await fork(job, show)
        if (forkStatus === 'auto-fallback') return
      } catch (e) {
        show(e.message, {
          [job.notebookUrl ? '改用侧边 Notebook 新会话' : '改用空白会话']: () => request('fallback'),
          ...(!job.isEmbed ? {'关闭此分页': {run: () => request('cancel', {closeTab: true}), alt: true}} : {'收起': {run: close, alt: true}})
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
      render('已复制，请在下方粘贴。')
    }
    const fill = async autoSend => {
      if (expected !== path() || (!native && job.mode !== 'notebook' && isSavedChatPath())) {
        render('地址已变化，请检查会话。', false)
        return
      }
      const editor = findEditor()
      if (!editor || readEditorText(editor)) return render('输入框未就绪或已有内容，请自行粘贴。', false)
      const ok = writeDraftToEditor(editor, job.draft)
      if (ok && autoSend) {
        await triggerSendAction(editor)
        render('已填入并发送，回答完成后可一键采纳。', false)
        return
      }
      render(ok ? '请核对后发送。' : '请复制并手动粘贴。', false)
    }

    function render(label, allowFill = true) {
      show(label, {
        ...(allowFill ? {'填入并发送': () => fill(true), '仅填入草稿': {run: () => fill(false), alt: true}} : {}),
        '复制': {run: copy, alt: true},
        ...(!saved ? {
          '关联此会话': async () => {
            if (!isSavedChatPath() || !await request('bind', {url: location.href})) {
              return render('请在发送后关联，或手动保存链接。', false)
            }
            saved = true
            render('分支已关联。', false)
          }
        } : {}),
        [job.isEmbed ? '同步最新回答' : '采纳回答并关闭']: async () => {
          await request('complete', {id: job.id, url: location.href, answer: getLatestAnswerText(), closeTab: !job.isEmbed})
          host.remove()
        },
        '收起': {run: close, alt: true}
      })
    }
    render(job.mode === 'notebook' ? 'Notebook 侧边对话已就绪。' : native ? '已关联侧边分支。' : '新会话 · 发送后将关联。')
  }

  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (!isAlive()) return false
    if (m?.type === 'harvest') {
      reply({answer: getLatestAnswerText()})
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
            await pause(450)
          }
        }
        const list = collectNotebooksOnPage().map(({id, title, url}) => ({id, title, url}))
        reply({notebooks: list, activeNotebook: detectActiveNotebook()})
      })()
      return true
    }
    return false
  })

  syncEmbedLocationIfNeeded()
  checkAndRunHello()
})()
