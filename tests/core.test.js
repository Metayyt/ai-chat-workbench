import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {branch, route, compose, flatten, packet, markdown, validateChild} from '../extension/core.js'

const source = 'https://gemini.google.com/u/1/app/root'
const root = branch([],{source,quote:'  开始研究  '},'first')
const linked = {...root, url:'https://gemini.google.com/u/1/app/child',project:'物理'}
test('canonical links retain the account path, strip query & hash',()=>{
  assert.equal(route(source+'/?secret=1#fragment').url,source)
  assert.equal(route('https://chatgpt.com/c/id-2').id,'id-2')
  assert.equal(route(source).home,'https://gemini.google.com/u/1/app')
})
test('deny other origins, credentials, ports and unsupported routes',()=>{
  for (const addr of ['https://gemini.google.com.example.org/app/x','http://chatgpt.com/',
    'https://user@chatgpt.com/','https://chatgpt.com:8443/','javascript:alert(1)',
    'https://gemini.google.com/share/thing','https://example.com/c/id','https://chatgpt.com/c/x/more'])
    assert.equal(route(addr),null)
})
test('requires a persistent parent and bounded selection',()=>{
  for (const quote of ['','x'.repeat(12001)]) assert.throws(()=>branch([],{source,quote}))
  assert.throws(()=>branch([],{source:route(source).home,quote:'x'}))
})
test('refuses parent, duplicate child, different account, wrong site and blank',()=>{
  for (const url of [source,linked.url,source.replace('/1/','/2/'),route(source).home,'https://chatgpt.com/c/test'])
    assert.throws(()=>validateChild([linked],root,url,'Gemini'))
  assert.equal(validateChild([root],root,linked.url,'Gemini'),linked.url)
})
test('restores nested nodes independent of storage order',()=>{
  const nested=branch([linked],{source:linked.url,quote:'追问'},'second')
  assert.equal(nested.project,'物理')
  assert.deepEqual(flatten([nested,linked]).map(x=>[x.item.id,x.depth]),[['first',0],['second',1]])
  assert.match(markdown([nested,linked]),/↳ 追问/)
})
test('handoff contains only opt-in text, no source or metadata',()=>{
  const n={...linked,question:'为什么？',context:'参考',note:'结论'}
  assert.match(compose(n),/参考.*为什么/s)
  assert.doesNotMatch(compose(n),/结论|https/)
  assert.deepEqual(Object.keys(packet(n)),['schema','quote','context','question','conclusion'])
})
test('extension capabilities and destinations are closed by default',()=>{
  const manifest=JSON.parse(readFileSync('extension/manifest.json'))
  assert.deepEqual(manifest.host_permissions,['https://gemini.google.com/*'])
  assert.deepEqual(manifest.permissions,['sidePanel','storage'])
  assert.deepEqual(manifest.content_scripts.flatMap(x=>x.matches),manifest.host_permissions)
  assert.match(manifest.content_security_policy.extension_pages,/connect-src 'none'/)
  for(const file of readdirSync('extension').filter(x=>/\.(js|html)$/.test(x))){
    const code=readFileSync('extension/'+file,'utf8')
    assert.doesNotMatch(code,/\b(fetch|XMLHttpRequest|WebSocket|eval|sendBeacon|innerHTML)\b/)
    for(const [,host] of code.matchAll(/https?:\/\/([\w.-]+)/g))
      assert.ok(['gemini.google.com','chatgpt.com'].includes(host),host)
  }
})
test('package uses the restricted license and provides all assets',()=>{
  assert.equal(JSON.parse(readFileSync('package.json')).license,'SEE LICENSE IN LICENSE')
  const terms=readFileSync('LICENSE','utf8')
  assert.match(terms,/LicenseRef-ACW-MITNC-Strict-1.0/)
  assert.match(terms,/EVERY individual/)
  assert.match(terms,/EVERY organization/)
  const m=JSON.parse(readFileSync('extension/manifest.json'))
  for(const file of [...Object.values(m.icons),m.side_panel.default_path,m.background.service_worker])
    assert.ok(readFileSync('extension/'+file).length)
})
