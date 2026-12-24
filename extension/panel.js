import {route, flatten, merge, compose, markdown, packet} from './core.js'

const $ = id=>document.getElementById(id)
const {local,session} = chrome.storage
const windowId = (await chrome.windows.getCurrent()).id
const key = 'focus:'+windowId
let nodes=[], library=[], selected, timer
const current = ()=>nodes.find(x=>x.id===selected)
const fields=['title','question','context','note','project']
function toast(text) {
  $('toast').textContent=text
  $('toast').hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>$('toast').hidden=true,3500)
}
async function send(type,props={}) {
  const r = await chrome.runtime.sendMessage({type,id:selected,windowId,...props})
  if (r.error) throw Error(r.error)
  return r.value
}
function on(id,callback) {
  $(id).onclick=async()=>{
    $(id).disabled=true
    try {await callback()} catch(e) {toast(e.message)}
    finally {$(id).disabled=false}
  }
}
function tab(tree) {
  $('tree').hidden=!tree
  $('lib').hidden=tree
  $('treeTab').ariaPressed=String(tree)
  $('libTab').ariaPressed=String(!tree)
}
function element(tag,text) {
  const el=document.createElement(tag)
  el.textContent=text
  return el
}
function list() {
  const box=$('list')
  box.replaceChildren()
  $('empty').hidden=!!nodes.length
  $('export').hidden=!nodes.length
  const q=$('search').value.toLowerCase().trim()
  for (const {item:n,depth} of flatten(nodes)) {
    if (![n.quote,...fields.map(f=>n[f])].join(' ').toLowerCase().includes(q)) continue
    const b=element('button','')
    b.style.paddingLeft=(10+Math.min(depth,6)*14)+'px'
    b.setAttribute('aria-current',n.id===selected)
    b.append(element('i',depth?'└':'⑂'),element('span',n.title),element('small',n.url?route(n.url).site:'草稿'))
    b.onclick=()=>select(n.id)
    box.append(b)
  }
  if (q && !box.children.length) box.append(element('p','没有匹配的分支'))
  $('projects').replaceChildren(...[...new Set(nodes.map(n=>n.project).filter(Boolean))].map(s=>element('option',s)))
}
function status(n) {
  $('launch').hidden=!!n.url
  $('native').hidden=!n.anchor || n.role!=='answer'
  $('resume').hidden=!n.url
  $('resume').textContent='恢复 '+(route(n.url)?.site || '')+' 分支 ↗'
  $('materialsTitle').textContent='补充资料'+(n.context?' · '+n.context.length+' 字符':'')
}
function select(id) {
  selected=id
  if (!current()) selected=nodes[0]?.id
  const n=current()
  $('detail').hidden=!n
  list()
  if (!n) return
  session.set({[key]:selected})
  for (const f of fields) $(f).value=n[f]
  $('site').textContent=route(n.source).site+' / '+(n.role==='answer'?'回答':'提问')
  $('quote').textContent=n.quote
  $('url').value=''
  $('saved').textContent='已保存'
  $('materials').open=!!n.context
  status(n)
  $('list').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
}
let revision=0
async function save(f) {
  const value=$(f).value
  const rev=++revision
  $('saved').textContent='保存中'
  try {
    await send('save',{fields:{[f]:value}})
    if (rev===revision) $('saved').textContent='已保存'
  } catch(e) { $('saved').textContent='保存失败';toast(e.message) }
}
for (const f of fields) $(f).oninput=()=>save(f)
function download(name,text) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function renderLibrary() {
  $('library').replaceChildren()
  for (const item of library) {
    const card=element('article','')
    const prompt=item.kind==='prompt'
    const add=element('button',prompt?'加入追问':'加入补充资料')
    const del=element('button','删除')
    add.onclick=async()=>{
      if (!current()) return toast('请先创建一个分支')
      const name=prompt?'question':'context'
      const field=$(name)
      const value=[field.value,item.text].filter(Boolean).join('\n\n')
      if (value.length>field.maxLength) return toast('已超出长度限制')
      field.value=value
      await save(name)
      tab(true)
      if (!prompt) $('materials').open=true
      field.focus()
    }
    del.onclick=()=>{if(confirm('从资料库删除此条目？'))send('remove',{id:item.id}).catch(e=>toast(e.message))}
    card.append(element('b',prompt?'提示词':'资料'),element('p',item.text),add,del)
    $('library').append(card)
  }
}

on('treeTab',()=>tab(true))
on('libTab',()=>tab(false))
on('new',()=>{$('invalid').textContent='';$('manual').showModal()})
on('cancel',()=>$('manual').close())
on('create',async()=>{
  try {
    const id=await send('manual',{source:$('source').value,quote:$('passage').value})
    $('manual').close()
    $('source').value=$('passage').value=$('search').value=''
    nodes=(await local.get('nodes')).nodes
    select(id)
  } catch(e) {$('invalid').textContent=e.message}
})
for (const mode of ['native','fresh','resume','parent']) on(mode,()=>send('open',{mode}))
on('handoff',async()=>{
  await navigator.clipboard.writeText(compose(current()))
  await send('open',{mode:'handoff'})
  toast('请粘贴发送，随后手动关联新会话链接')
})
on('link',()=>send('link',{url:$('url').value.trim()}))
on('star',async()=>{await send('add',{text:current().quote,kind:'clip'});toast('已加入资料库')})
on('copy',async()=>{await navigator.clipboard.writeText(compose(current()));toast('追问已复制')})
on('merge',async()=>{
  if (!current().note.trim()) return toast('请先填写分支结论')
  await navigator.clipboard.writeText(merge(current()))
  await send('open',{mode:'parent'})
  toast('结论已复制，请粘贴核对')
})
on('delete',async()=>{
  if (confirm('删除本地记录和草稿？官方会话会保留。')) await send('delete')
})
on('export',()=>download('workbench.md',markdown(nodes)))
on('packet',()=>download('context.json',JSON.stringify(packet(current()),null,2)))
for (const id of ['add','prompt']) on(id,async()=>{
  await send('add',{text:$('clip').value,kind:id})
  $('clip').value=''
})
on('import',()=>$('file').click())
$('file').onchange=async()=>{
  const file=$('file').files[0]
  $('file').value=''
  if (!file) return
  if (!/\.(txt|md)$/i.test(file.name)||file.size>96000) return toast('请选择小于 96 KB 的 TXT 或 Markdown 文件')
  const text=await file.text()
  if (text.length>24000) return toast('请截取不超过 24000 字符的资料')
  $('clip').value=text
}
$('search').oninput=list

chrome.storage.onChanged.addListener(async(changes,area)=>{
  if (area==='session' && changes[key]?.newValue && changes[key].newValue!==selected) {
    const id=changes[key].newValue
    nodes=(await local.get('nodes')).nodes || []
    $('search').value=''
    tab(true)
    select(id)
  }
  if (area==='local' && changes.nodes) {
    nodes=changes.nodes.newValue
    if (!current()) select(nodes[0]?.id)
    else {list();status(current())}
  }
  if (area==='local' && changes.library) { library=changes.library.newValue;renderLibrary() }
})
;({nodes=[],library=[]}=await local.get(['nodes','library']))
select((await session.get(key))[key])
renderLibrary()
