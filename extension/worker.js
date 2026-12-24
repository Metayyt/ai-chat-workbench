import {route, validateChild, branch, compose} from './core.js'

const {local, session} = chrome.storage
const panel = chrome.runtime.getURL('panel.html')
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
const ready = local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
const jobKey = tabId => 'job:' + tabId
const getJob = async id => (await session.get(jobKey(id)))[jobKey(id)]
const forget = id => session.remove(jobKey(id))
const ownerKey = tabId => 'owner:'+tabId
chrome.tabs.onRemoved.addListener(id => session.remove([jobKey(id),ownerKey(id)]))

async function popup(url, windowId, job) {
  const target = route(url)
  if (!target) throw Error('不允许访问此地址')
  const base = await chrome.windows.get(windowId)
  const width = Math.min(560, base.width)
  const options = {type:'popup', url:'about:blank', width, height:base.height}
  let win
  try {
    win = await chrome.windows.create({...options,left:base.left+base.width-width,top:base.top})
  } catch (error) {
    // Display size or screen layout changed. Let Chrome choose a visible origin.
    if (!/bounds/i.test(error.message)) throw error
    win = await chrome.windows.create(options)
  }
  const tabId = win.tabs[0].id
  await session.set({[ownerKey(tabId)]:windowId})
  if (job) await session.set({[jobKey(tabId)]:{...job, expires:Date.now()+600000}})
  await chrome.tabs.update(tabId,{url:target.url})
}

async function handle(m, sender) {
  await ready
  const {nodes=[], library=[]} = await local.get(['nodes','library'])
  const src = route(sender.url)
  const tab = sender.tab
  if (src?.site === 'Gemini' && tab && sender.frameId === 0) {
    if (m.type === 'capture') {
      const n = branch(nodes,{...m, source:sender.url})
      await local.set({nodes:[n,...nodes]})
      const owner = (await session.get(ownerKey(tab.id)))[ownerKey(tab.id)]
      await session.set({['focus:'+(owner ?? tab.windowId)]:n.id})
      return
    }
    const job = await getJob(tab.id)
    if (!job || Date.now() > job.expires) return null
    const n = nodes.find(x=>x.id===job.id)
    if (!n || n.url || (route(n.source)?.site === 'Gemini' && route(n.source).home !== src.home)) return null
    if (m.type === 'hello') {
      if (job.mode === 'native' && src.url !== n.source) return null
      if (job.mode === 'fresh' && src.id) return null
      if (job.started) return null
      await session.set({[jobKey(tab.id)]:{...job,started:true}})
      return {mode:job.mode, source:n.source, quote:n.quote, anchor:n.anchor, draft:compose(n)}
    }
    if (m.type === 'bind' && job.started) {
      const actual = route((await chrome.tabs.get(tab.id)).url)
      if (!actual?.id || actual.url !== route(m.url)?.url || actual.home !== src.home)
        throw Error('会话地址未确认，请稍后再试')
      n.url = validateChild(nodes,n,actual.url,'Gemini')
      await local.set({nodes})
      await forget(tab.id)
      return true
    }
    if (m.type === 'fallback' && job.mode === 'native') {
      await session.set({[jobKey(tab.id)]:{...job,mode:'fresh',started:false}})
      await chrome.tabs.update(tab.id,{url:src.home})
      return
    }
    if (m.type === 'cancel') return forget(tab.id)
    return null
  }
  if (sender.url !== panel) throw Error('请求来源无效')
  if (m.type === 'add') {
    if (!m.text?.trim() || m.text.length > 24000) throw Error('资料长度须在 1–24000 字符以内')
    return local.set({library:[{id:crypto.randomUUID(),text:m.text.trim(),kind:m.kind},...library]})
  }
  if (m.type === 'remove') return local.set({library:library.filter(x=>x.id!==m.id)})
  if (m.type === 'manual') {
    const fresh = branch(nodes,{source:m.source,quote:m.quote})
    await local.set({nodes:[fresh,...nodes]})
    return fresh.id
  }
  const n = nodes.find(x=>x.id===m.id)
  if (!n) throw Error('找不到分支')
  switch (m.type) {
    case 'save':
      for (const [key,limit] of Object.entries({title:100,project:60,question:8000,note:24000,context:48000})) {
        if (typeof m.fields[key] === 'string') n[key] = m.fields[key].slice(0,limit)
      }
      n.title = n.title.trim() || n.quote.slice(0,40)
      return local.set({nodes})
    case 'delete':
      if (nodes.some(x=>x.parent===n.id)) throw Error('请先删除下级分支')
      return local.set({nodes:nodes.filter(x=>x!==n)})
    case 'link':
      if (n.url) throw Error('已经关联会话')
      n.url = validateChild(nodes,n,m.url,route(m.url)?.site)
      return local.set({nodes})
    case 'open': {
      const from = route(n.source)
      if (m.mode === 'parent') return chrome.tabs.create({url:from.url}).then(()=>true)
      if (m.mode === 'resume' && n.url) return popup(n.url,m.windowId)
      if (n.url) throw Error('此分支已关联，请恢复会话')
      if (m.mode === 'handoff') return popup('https://chatgpt.com/',m.windowId)
      if (m.mode === 'native' && (!n.anchor || n.role!=='answer' || from.site!=='Gemini'))
        throw Error('此节点仅支持选段追问')
      if (['fresh','native'].includes(m.mode)) {
        const start = m.mode==='native' ? n.source :
          from.site==='Gemini' ? from.home : 'https://gemini.google.com/app'
        return popup(start,m.windowId,{mode:m.mode,id:n.id})
      }
    }
  }
  throw Error('操作无效')
}

// Serialize all read/modify/write operations across open panels and tabs.
let queue = Promise.resolve()
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if (m.type==='capture' && sender.tab && route(sender.url)?.site==='Gemini') {
    chrome.sidePanel.open({windowId:sender.tab.windowId}).catch(()=>{})
  }
  queue = queue.then(()=>handle(m,sender)).then(value=>reply({value}),e=>reply({error:e.message}))
  return true
})
