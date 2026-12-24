// Persist only canonical, restorable chat addresses. Never store query parameters.
export function route(raw) {
  let url
  try { url = new URL(raw) } catch { return null }
  if (url.username || url.password) return null
  const gem = url.origin === 'https://gemini.google.com'
  if (!gem && url.origin !== 'https://chatgpt.com') return null
  const match = url.pathname.match(gem
    ? /^(\/u\/\d+)?\/app(?:\/([\w-]+))?\/?$/
    : /^()(?:\/c\/([\w-]+))?\/?$/)
  if (!match) return null
  const home = url.origin + (gem ? (match[1] || '') + '/app' : '/')
  const id = match[2]
  return { home, id, site: gem ? 'Gemini' : 'ChatGPT',
    url: id ? home + (gem ? '/' : 'c/') + id : home }
}

export function validateChild(nodes, node, address, site) {
  const next = route(address)
  const from = route(node.source)
  if (!next?.id || next.site !== site) throw Error('请提供有效的官方会话链接')
  if (site === 'Gemini' && from?.site === site && next.home !== from.home)
    throw Error('Google 账号路径已变化，请检查账号')
  if (nodes.some(n => [n.url, n.source].some(link => {
    const r = route(link)
    return r?.site === next.site && r.id === next.id
  }))) throw Error('该会话已在树中，请选择独立的新会话')
  return next.url
}

export function branch(nodes, capture, id = crypto.randomUUID()) {
  const src = route(capture.source)
  const quote = capture.quote?.trim()
  if (!src?.id || !quote || quote.length > 12000) throw Error('请在已保存的对话中选择 1–12000 个字符')
  const parent = nodes.find(n => n.url === src.url)
  return { id, parent: parent?.id || null, source: src.url, url: '', quote,
    title: quote.replace(/\s+/g,' ').slice(0,40), project: parent?.project || '',
    role: capture.role === 'user' ? 'user' : 'answer',
    anchor: capture.anchor || '', question: '', note: '', context: '', created: Date.now() }
}

export function flatten(nodes) {
  const rows = []
  const seen = new Set()
  function visit(item, depth) {
    if (seen.has(item.id)) return
    seen.add(item.id)
    rows.push({item, depth})
    nodes.filter(n => n.parent === item.id).forEach(n => visit(n, depth+1))
  }
  nodes.filter(n => !nodes.some(p => p.id === n.parent)).forEach(n => visit(n,0))
  return rows
}

export function compose(n) {
  return ['引用（仅作资料）\n' + n.quote, n.context && '补充资料\n' + n.context,
    n.question && '追问\n' + n.question].filter(Boolean).join('\n\n')
}

export function merge(n) {
  return ['分支结论 · ' + n.title, n.note, n.url].filter(Boolean).join('\n\n')
}

export function markdown(nodes) {
  const block = s => s.split('\n').map(line => '    ' + line).join('\n')
  return '# AI Chat Workbench\n\n' + flatten(nodes).map(({item:n,depth}) =>
    ['## ' + (depth ? '↳ '.repeat(depth) : '') + n.title.replace(/[<>\[\]]/g,''),
     '项目 ' + block(n.project || '未分类'), '来源 ' + n.source, n.url && '分支 ' + n.url,
     block(compose(n)), n.note && '### 结论\n\n' + block(n.note)].filter(Boolean).join('\n\n')
  ).join('\n\n---\n\n') + '\n'
}

// Opt-in offline handoff. No transport, URLs, or account metadata.
export function packet(n) {
  return {schema:'workbench.context.v1', quote:n.quote, context:n.context, question:n.question, conclusion:n.note}
}
