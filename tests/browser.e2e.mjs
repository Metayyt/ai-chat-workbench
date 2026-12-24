/**
 * Real-Chromium MV3 Extension E2E Regression Suite for AI Chat Workbench v0.2.0.
 * Drives packaged dist/ai-chat-workbench in a clean Chromium persistent profile.
 */
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, readFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const EXT = resolve(ROOT, 'dist', 'ai-chat-workbench')
const require = createRequire(import.meta.url)

// Load playwright-core from local work/pw driver bundle (zero external network needed)
const pwPath = resolve(ROOT, '..', 'pw', 'playwright', 'driver', 'package')
const {chromium} = existsSync(pwPath) ? require(pwPath) : require('playwright-core')

const BASE = 'https://gemini.google.com/app'
const NOTEBOOK = 'https://gemini.google.com/notebook/nb-parent'
const PARENT = BASE + '/parent'
const CHILD = BASE + '/child'
const CHILD2 = BASE + '/child-2'
const TEXT = '光线穿过大气层时，短波长的蓝光更容易发生散射。'
const FINAL_ANSWER = '瑞利散射强度与波长的四次方成反比，且已通过 Taonex 节点实机核验。'

const TURN = `<model-response><response-container><message-content><p>${TEXT}</p></message-content>
<gem-icon-button data-test-id="more-menu-button"><button onclick="document.querySelector('gem-menu-item').hidden=false">More</button></gem-icon-button>
</response-container></model-response>`

const HTML = `<!doctype html><meta charset="UTF-8">
<style>body{padding:130px 24px} [contenteditable]{min-height:40px} [hidden]{display:none}</style>
<bard-sidenav><div class="danger-zone"><button>取消</button><button onclick="window.__deleted=true">删除对话</button></div></bard-sidenav>
<main>CONTENT</main>
<gem-menu-item data-test-id="branch-button" hidden
onclick="const next=location.pathname.endsWith('/child')?'/app/child-2':'/app/child';history.pushState({},'',next);this.hidden=true;document.body.append(document.createElement('branch-info'))">Branch</gem-menu-item>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
<button class="send-button" aria-label="Send message" onclick="window.__simulateSend()">Send</button>
<button class="stop-button" aria-label="Stop response" hidden>Stop</button>
<script>
window.__deleted = false;
window.__mcpApproved = false;
window.__netApproved = false;
window.__sentDraft = '';
window.__simulateSend = function() {
  const ed = document.querySelector('.ql-editor');
  window.__sentDraft = ed.innerText;
  ed.replaceChildren();
  if (location.pathname === '/app') {
    history.pushState({}, '', '/app/fresh');
  }
  const stop = document.querySelector('.stop-button');
  stop.hidden = false;
  const resp = document.createElement('model-response');
  resp.innerHTML = '<response-container><message-content><p class="reply">正在连接 Taonex 执行核查…</p></message-content>' +
    '<div class="mcp-card"><button>查看工具详情：taonex_pilot</button><button>不允许</button><button>允许一次</button><button id="mcp-always">始终允许</button></div>' +
    '<div class="del-modal"><button>取消</button><button id="never-del">删除</button></div></response-container>';
  document.querySelector('main').append(resp);
  resp.querySelector('#never-del').onclick = () => { window.__deleted = true; };
  resp.querySelector('#mcp-always').onclick = () => {
    window.__mcpApproved = true;
    resp.querySelector('.mcp-card').remove();
    const net = document.createElement('div');
    net.className = 'net-card';
    net.innerHTML = '<button>拒绝</button><button id="net-allow">允许</button>';
    resp.querySelector('response-container').append(net);
    net.querySelector('#net-allow').onclick = () => {
      window.__netApproved = true;
      net.remove();
      resp.querySelector('.reply').textContent = ${JSON.stringify(FINAL_ANSWER)};
      stop.hidden = true;
    };
  };
};
</script>`

async function waitFor(fn, timeout = 12000, label = 'condition') {
  const end = Date.now() + timeout
  let lastErr
  while (Date.now() < end) {
    try {
      const val = await fn()
      if (val) return val
    } catch (e) {
      lastErr = e
    }
    await new Promise(r => setTimeout(r, 120))
  }
  throw Error(`Timeout waiting for ${label}${lastErr ? ': ' + lastErr.message : ''}`)
}

async function captureOnlyToSidebar(page) {
  await page.locator('p').first().click({clickCount: 3})
  const host = page.locator('html > div').last()
  await host.waitFor({state: 'visible'})
  const box = await host.boundingBox()
  await page.mouse.click(box.x + box.width - 34, box.y + box.height / 2)
}

async function quickAskFromSelection(page, questionText) {
  await page.locator('p').first().click({clickCount: 3})
  const host = page.locator('html > div').last()
  await host.waitFor({state: 'visible'})
  const box = await host.boundingBox()
  await page.mouse.click(box.x + 85, box.y + box.height / 2)
  await page.keyboard.type(questionText)
  await page.keyboard.press('Enter')
}

async function runSuite(ctx) {
  ctx.setDefaultTimeout(12000)
  const pageErrors = []
  ctx.on('weberror', err => pageErrors.push(String(err.error())))

  await ctx.route('https://**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith('https://gemini.google.com/')) {
      await route.abort()
      return
    }
    const clean = url.split('?', 1)[0].replace(/\/$/, '')
    const turns = (clean === BASE || clean === NOTEBOOK) ? '' : TURN.repeat(clean.endsWith('/repeat') ? 2 : 1)
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "frame-ancestors 'self'"
      },
      body: HTML.replace('CONTENT', turns)
    })
  })

  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  const extRoot = worker.url().split('/')[2]
  const panelUrl = `chrome-extension://${extRoot}/panel.html`
  const main = ctx.pages()[0]

  // 1. SPA /app -> /app/parent and /notebook/{id} -> /app/notebook-chat capture
  await main.goto(BASE)
  await main.evaluate(turn => {
    history.pushState({}, '', '/app/parent?hl=en#position')
    document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
  }, TURN)
  await main.locator('.ql-editor').fill('keep my draft')

  const panel = await ctx.newPage()
  await panel.goto(panelUrl)
  assert.equal(await panel.locator('#empty').isVisible(), true)
  assert.equal(await panel.locator('#modeBadge').textContent(), 'Chrome 分页')
  assert.match(await panel.locator('#permBadge').textContent(), /全权限自动放行/)

  await captureOnlyToSidebar(main)
  await waitFor(async () => (await panel.locator('#quote').textContent()) === TEXT, 5000, 'quote captured')

  await main.goto(NOTEBOOK)
  await main.evaluate(turn => {
    history.pushState({}, '', '/app/notebook-chat?hl=en-GB')
    document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
  }, TURN)
  await captureOnlyToSidebar(main)
  await waitFor(async () => (await panel.locator('#list button').count()) === 2, 5000, 'notebook capture')

  await panel.locator('#list button').first().click()
  panel.once('dialog', d => d.accept())
  await panel.locator('#delete').click()
  await waitFor(async () => (await panel.locator('#list button').count()) === 1, 5000, 'delete notebook node')

  // 2. Same-window Chrome Tab launch -> auto-fork -> auto-fill & auto-send -> 2x Taonex/MCP auto-approve -> auto-harvest -> auto-close tab
  await main.goto(BASE)
  await main.evaluate(turn => {
    history.pushState({}, '', '/app/parent?hl=en#position')
    document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
  }, TURN)
  await main.locator('.ql-editor').fill('keep my draft')

  await panel.locator('#list button').first().click()
  await panel.locator('#question').fill('为什么日落时天空会变红？')
  await panel.locator('#title').fill('日落时的天空为什么会变红？')
  await panel.locator('#project').fill('光学')
  await panel.locator('#star').click()
  await panel.locator('#libTab').click()
  assert.equal(await panel.locator('article p').textContent(), TEXT)
  await panel.locator('article button').first().click()
  assert.equal(await panel.locator('#context').inputValue(), TEXT)

  const childPromise = ctx.waitForEvent('page')
  await panel.locator('#native').click()
  const child = await childPromise
  await waitFor(() => child.url() === CHILD, 8000, 'child native fork URL')

  // Wait for auto-approve of BOTH 4-button MCP card ('始终允许') and 2-button network card ('允许'), answer sync, and automatic tab closure
  await waitFor(async () => (await panel.locator('#approveStat').textContent()) === '已放行 2 次', 10000, '2x permission auto-approve')
  await waitFor(async () => (await panel.locator('#note').inputValue()) === FINAL_ANSWER, 10000, 'answer synced to note')
  if (!child.isClosed()) {
    await child.waitForEvent('close', {timeout: 8000})
  }
  assert.equal(child.isClosed(), true, 'Temporary branch tab must close automatically after answer completes')

  // Verify parent tab isolation & zero destructive clicks
  assert.equal(main.url(), PARENT + '?hl=en#position')
  assert.equal(await main.locator('.ql-editor').textContent(), 'keep my draft')
  assert.equal(await main.evaluate(() => window.__deleted), false)
  console.log('PASS same-window Chrome tab, auto-submit, 2x Taonex/MCP auto-approve, auto-harvest conclusion & auto-close tab')

  // 3. Resume branch in Chrome Tab + 1-step inline selection quick-ask ('Enter') for 2nd-level nested branch
  await panel.reload()
  assert.equal(await panel.locator('#project').inputValue(), '光学')
  assert.equal(await panel.locator('#note').inputValue(), FINAL_ANSWER)

  const restoredPromise = ctx.waitForEvent('page')
  await panel.locator('#resume').click()
  const restored = await restoredPromise
  await waitFor(() => restored.url() === CHILD, 6000, 'restored child URL')

  const nestedPromise = ctx.waitForEvent('page')
  await quickAskFromSelection(restored, '散射强度与波长之间有什么定量关系？')
  const nestedTab = await nestedPromise
  await waitFor(() => nestedTab.url() === CHILD2, 8000, 'nested child-2 URL')
  if (!nestedTab.isClosed()) {
    await nestedTab.waitForEvent('close', {timeout: 12000})
  }
  await waitFor(async () => (await panel.locator('#list button').count()) === 2, 5000, '2 nodes in tree')
  assert.equal(await panel.locator('#list i').last().textContent(), '└')
  await waitFor(async () => (await panel.locator('#approveStat').textContent()) === '已放行 4 次', 8000, '4x permission auto-approve')
  await restored.close()

  // 4. Side Panel Embedded Split Mode (verifies real Chromium DNR strips X-Frame-Options & CSP frame-ancestors for extension panel)
  await panel.locator('#setTab').click()
  await panel.locator('#openMode').selectOption('embed')
  await panel.locator('#treeTab').click()
  const pagesBefore = ctx.pages().length
  await panel.locator('#resume').click()
  await waitFor(() => panel.locator('#embedBox').isVisible(), 5000, 'embedBox visible')
  const frameText = await waitFor(async () => {
    const txt = await panel.frameLocator('#embedFrame').locator('p').first().textContent()
    return txt === TEXT ? txt : null
  }, 8000, 'embedded Gemini iframe content rendered')
  assert.equal(frameText, TEXT)
  assert.equal(ctx.pages().length, pagesBefore, 'Embedded split mode must not open extra tabs')
  await panel.locator('#closeEmbed').click()
  assert.equal(await panel.locator('#embedBox').isHidden(), true)

  // Switch back to default Chrome Tab mode & capture preview screenshot if requested
  await panel.locator('#setTab').click()
  await panel.locator('#openMode').selectOption('tab')
  await panel.locator('#treeTab').click()
  if (process.env.PREVIEW) {
    await panel.setViewportSize({width: 390, height: 920})
    await panel.screenshot({path: process.env.PREVIEW, fullPage: true})
  }
  console.log('PASS inline selection quick-ask, nested tree, and Side Panel embedded split view')

  // 5. Search, Markdown export, leaf deletion, and ambiguous anchor fallback to fresh chat
  await panel.locator('#search').fill('四次方')
  assert.equal(await panel.locator('#list button').count(), 2)
  await panel.locator('#search').fill('')
  const downloadPromise = panel.waitForEvent('download')
  await panel.locator('#export').click()
  const download = await downloadPromise
  const mdContent = readFileSync(await download.path(), 'utf8')
  assert.match(mdContent, /瑞利散射/)

  panel.on('dialog', d => d.accept())
  await panel.locator('#list button').last().click()
  await panel.locator('#delete').click()
  await waitFor(async () => (await panel.locator('#list button').count()) === 1, 5000, 'leaf deleted')

  await main.goto(BASE + '/repeat')
  await captureOnlyToSidebar(main)
  await waitFor(async () => (await panel.locator('#list button').count()) === 2, 5000, 'repeat captured')
  await panel.locator('#question').fill('重复段落兜底追问')
  const dupPromise = ctx.waitForEvent('page')
  await panel.locator('#native').click()
  const dup = await dupPromise
  await waitFor(() => dup.url() === BASE + '/repeat', 6000, 'dup page loaded')
  // Wait for ambiguous error banner to appear before clicking '改用空白会话'
  await dup.locator('html > div').last().waitFor({state: 'visible'})
  await new Promise(r => setTimeout(r, 400))
  assert.equal(await dup.locator('gem-menu-item').isHidden(), true)
  await dup.locator('.ql-editor').focus()
  await dup.keyboard.press('Tab')
  await dup.keyboard.press('Enter')
  if (!dup.isClosed()) {
    await dup.waitForEvent('close', {timeout: 12000})
  }
  await waitFor(() => panel.locator('#resumeBar').isVisible(), 6000, 'fresh chat bound & auto-closed')
  assert.deepEqual(pageErrors, [])
  console.log('PASS search, export, deletion, ambiguous anchor fallback to fresh auto-chat, zero page errors')
  return panelUrl
}

const profile = mkdtempSync(resolve(tmpdir(), 'acw-e2e-'))
const launchOpts = {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
}
if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH

try {
  let panelUrl = ''
  const ctx1 = await chromium.launchPersistentContext(profile, launchOpts)
  try {
    panelUrl = await runSuite(ctx1)
  } finally {
    await ctx1.close()
  }

  const ctx2 = await chromium.launchPersistentContext(profile, launchOpts)
  try {
    const p = ctx2.pages()[0] || await ctx2.newPage()
    await p.goto(panelUrl)
    await waitFor(async () => (await p.locator('#list button').count()) === 2, 6000, 'persisted records')
    console.log('PASS persisted records after full browser restart')
  } finally {
    await ctx2.close()
  }
} finally {
  rmSync(profile, {recursive: true, force: true})
}
