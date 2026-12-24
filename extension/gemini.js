(() => {
  const answer = 'model-response, response-container, [data-test-id="model-response"]'
  const question = 'user-query, [data-test-id="user-query"]'
  const normalize = s => s.replace(/\s+/g,' ').trim()
  const body = turn => turn.querySelector('message-content, .markdown') || turn
  const fingerprint = async turn => {
    const data = new TextEncoder().encode(normalize(body(turn).innerText))
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).join('-')
  }
  async function request(type, fields={}) {
    const result = await chrome.runtime.sendMessage({type,...fields})
    if (result.error) throw Error(result.error)
    return result.value
  }

  function surface() {
    const host = document.createElement('div')
    host.style.cssText='all:initial;position:fixed;z-index:2147483647;max-width:calc(100vw - 24px)'
    const root = host.attachShadow({mode:'closed'})
    const style = document.createElement('style')
    style.textContent = 'div{font:14px/1.6 system-ui;color:#f4fff8;background:#123d34;border-radius:14px;box-shadow:0 6px 25px #092d2e32;padding:8px 12px}button{font:600 13px system-ui;color:#12352d;background:#d6f777;border:0;border-radius:9px;cursor:pointer;padding:8px 12px;margin:3px}button:hover{background:white}'
    const box = document.createElement('div')
    root.append(style,box)
    document.documentElement.append(host)
    function show(text,actions={}) {
      box.replaceChildren(document.createTextNode(text))
      for (const [name,action] of Object.entries(actions)) {
        const button = document.createElement('button')
        button.textContent=name
        button.onmousedown=e=>e.preventDefault()
        button.onclick=async e=>{
          if (!e.isTrusted) return
          button.disabled=true
          try { await action() } catch (error) {
            show(error.message,{'关闭':()=>host.remove()})
          } finally {button.disabled=false}
        }
        box.append(button)
      }
    }
    return {host, show}
  }

  let bubble
  function offer() {
    bubble?.remove()
    const sel = getSelection()
    if (!sel.rangeCount || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const turn = range.startContainer.parentElement?.closest(answer + ',' + question)
    if (!turn || !turn.contains(range.endContainer) || turn.closest('[contenteditable=true]')) return
    const quote = sel.toString().trim()
    if (!quote) return
    const role = turn.matches(question) ? 'user' : 'answer'
    const source = location.pathname
    const rect = range.getBoundingClientRect()
    const {show,host} = surface()
    bubble = host
    host.style.left=Math.max(8,Math.min(innerWidth-166,rect.left))+'px'
    host.style.top=(rect.bottom+64<innerHeight ? rect.bottom+6 : Math.max(8,rect.top-64))+'px'
    const signature = fingerprint(turn)
    show('',{'⑂  侧边追问':async()=>{
      const anchor = await signature
      if (location.pathname!==source) throw Error('会话已变化，请重新选择')
      await request('capture',{quote,role,anchor})
      show('已保存 · 点击扩展图标可打开工作台')
      setTimeout(()=>host.remove(),2200)
    }})
  }
  document.addEventListener('mouseup',e=>{
    if (e.isTrusted && e.target!==bubble && e.button===0) setTimeout(offer,0)
  })
  document.addEventListener('keyup',e=>{
    if (e.key==='Escape') bubble?.remove()
    else if (e.shiftKey) offer()
  })
  window.addEventListener('scroll',()=>bubble?.remove(),true)

  const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms))
  async function wait(read,timeout=15000) {
    const end = Date.now()+timeout
    while (Date.now()<end) {
      const result = await read()
      if (result) return result
      await pause(250)
    }
    throw Error('未确认原生分支，请勿在原会话中发送。')
  }
  const path = ()=>location.origin+location.pathname.replace(/\/$/,'')
  const isChat = ()=>/^\/(u\/\d+\/)?app\/[\w-]+\/?$/.test(location.pathname)
  async function fork(job,show) {
    show('正在副本中定位原回答，请勿输入…')
    const turn = await wait(async()=>{
      const turns = [...document.querySelectorAll(answer)].filter(el=>!el.querySelector(answer))
      const matches=[]
      for (const el of turns) {
        if (normalize(body(el).innerText).includes(normalize(job.quote)) &&
            await fingerprint(el)===job.anchor) matches.push(el)
      }
      if (matches.length>1) throw Error('发现相同回答，无法安全定位。')
      return matches[0]
    })
    turn.scrollIntoView({block:'center'})
    const more = await wait(()=>turn.querySelector('[data-test-id="more-menu-button"] button,button[data-test-id="more-menu-button"],button[aria-label="Show more options"]'),3500)
    if (path()!==job.source || !more.isConnected) throw Error('原会话已变化。')
    more.click()
    const item = await wait(()=>{
      const items = [...document.querySelectorAll('[data-test-id="branch-button"]')].filter(x=>x.getClientRects().length)
      return items.length===1 && items[0]
    },3500)
    if (path()!==job.source) throw Error('原会话已变化。')
    show('正在创建分支。若菜单仍打开，请点击「在新对话中创建分支」。')
    const command = item.querySelector('button') || item
    command.click()
    await wait(()=>isChat() && path()!==job.source && document.querySelector('branch-info'),25000)
    if (!await request('bind',{url:location.href})) throw Error('无法关联，请在工作台手动关联新链接。')
  }

  async function run(job) {
    const {host,show}=surface()
    host.style.cssText+=';top:10px;left:12px;right:12px;'
    const close=()=>{host.remove();request('cancel').catch(()=>{})}
    const native=job.mode==='native'
    if (native) {
      try { await fork(job,show) }
      catch (e) {
        show(e.message,{'改用空白会话':()=>request('fallback'),'关闭侧窗':()=>window.close()})
        return
      }
    }
    const expected=path()
    let saved=native
    const copy=async()=>{await navigator.clipboard.writeText(job.draft); render('已复制，请在下方粘贴。')}
    const fill=()=>{
      if (expected!==path() || path()===job.source || (!native && isChat())) {
        render('地址已变化，请检查会话。',false)
        return
      }
      const editor=document.querySelector('rich-textarea .ql-editor[contenteditable="true"]')
      if (!editor || editor.innerText.trim()) return render('输入框未就绪或已有内容，请自行粘贴。',false)
      editor.focus()
      document.execCommand('insertText',false,job.draft)
      render(editor.innerText.trim() ? '请核对后手动发送。' : '请复制并手动粘贴。',false)
    }
    function render(label, allowFill=true) {
      show(label,{...(allowFill?{'填入草稿':fill}:{}),'复制':copy,...(!saved?{'关联此会话':async()=>{
        if (!isChat() || !await request('bind',{url:location.href})) return render('请在发送后关联，或手动保存链接。',false)
        saved=true
        render('分支已关联。',false)
      }}:{}),'收起':close})
    }
    render(native?'已关联原生分支。':'新会话 · 发送后请关联。')
  }
  request('hello').then(job=>job && run(job)).catch(()=>{})
})()
