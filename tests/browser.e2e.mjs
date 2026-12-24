/**
 * Real-Chromium MV3 Extension E2E Regression Suite for AI Chat Workbench v0.5.0.
 * Drives packaged dist/ai-chat-workbench inside a real Chromium browser process:
 *  1. Minimal Slate/Emerald Side Panel UI & DNR embedded Gemini iframe
 *  2. en-GB "More actions" -> nested "Branch in new chat" native branching in Side Panel + MCP auto-approve + conclusion harvest
 *  3. Same-window Chrome Tab branching + auto-close tab
 *  4. Closed-Loop Agent Self-Scheduled Task:
 *     - Side Panel injects Agent Schedule Protocol into Gemini composer
 *     - Gemini replies with a rendered <code-block> acw-schedule directive (2s delay)
 *     - Extension captures & displays "🤖 Gemini 自设" bound to that conversation
 *     - User navigates away to another conversation with an unsent draft
 *     - Timer fires in real Chromium -> extension locates/re-opens the bound conversation ->
 *       injects scheduled prompt into .ql-editor -> clicks Send -> wakes Gemini + auto-approves MCP -> marks Done!
 *     - Manual "⚡ 立即唤起" instant re-trigger from Side Panel also verified!
 */
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const EXT = resolve(ROOT, 'dist', 'ai-chat-workbench')
const require = createRequire(import.meta.url)

const pwPath = resolve(ROOT, '..', 'pw', 'playwright', 'driver', 'package')
const {chromium} = existsSync(pwPath) ? require(pwPath) : require('playwright-core')

const BASE = 'https://gemini.google.com/app'
const PARENT = BASE + '/parent'
const CHILD = BASE + '/child'
const SCHED_CHAT = BASE + '/agent-sched-demo'
const OTHER_CHAT = BASE + '/other-chat'
const TEXT = '光线穿过大气层时，短波长的蓝光更容易发生散射。'
const FINAL_ANSWER = '瑞利散射强度与波长的四次方成反比，且已通过 Taonex 节点实机核验。'
const SCHED_WAKE_ANSWER = '定时复查完成：epoch 43 全部 155,992 条记录已落盘并通过收据校验！'

// Realistic en-GB Gemini 4 Carbon turn with aria-label="More actions" and nested <gem-menu-item><button>Branch in new chat</button></gem-menu-item>
const TURN = `<div class="conversation-container">
<model-response><response-container><message-content><p>${TEXT}</p></message-content></response-container></model-response>
<div class="actions-container-v2">
  <button aria-label="Good response">Like</button>
  <button aria-label="Copy">Copy</button>
  <button aria-label="More actions" aria-haspopup="menu" onclick="window.__openMoreMenu()">⋯</button>
</div>
</div>`

const HTML = `<!doctype html><meta charset="UTF-8">
<title>TaoQuant 实盘调度 - Google Gemini</title>
<style>body{padding:90px 20px;font-family:system-ui,sans-serif} [contenteditable]{min-height:42px;border:1px solid #ccc;padding:8px} [hidden]{display:none}</style>
<bard-sidenav><div class="danger-zone"><button>取消</button><button onclick="window.__deleted=true">删除对话</button></div></bard-sidenav>
<main>CONTENT</main>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
<button class="send-button" aria-label="Send message" onclick="window.__simulateSend()">Send</button>
<button class="stop-button" aria-label="Stop response" hidden>Stop</button>
<script>
window.__deleted = false;
window.__mcpApproved = false;
window.__netApproved = false;
window.__sentMessages = [];

window.__openMoreMenu = function() {
  let old = document.querySelector('.cdk-overlay-container');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.className = 'cdk-overlay-container';
  overlay.innerHTML = '<div role="menu" class="mat-mdc-menu-panel">' +
    '<gem-menu-item role="menuitem"><button class="mat-mdc-menu-item" role="menuitem" id="real-branch-btn"><span>Branch in new chat</span></button></gem-menu-item>' +
    '</div>';
  document.body.append(overlay);
  overlay.querySelector('gem-menu-item').onclick = () => {
    const next = location.pathname.endsWith('/child') ? '/app/child-2' : '/app/child';
    history.pushState({}, '', next);
    overlay.remove();
    document.body.append(document.createElement('branch-info'));
  };
};

window.__simulateSend = function() {
  const ed = document.querySelector('.ql-editor');
  const draft = (ed.innerText || ed.textContent || '').trim();
  window.__sentMessages.push(draft);
  ed.replaceChildren();
  if (location.pathname === '/app') {
    history.pushState({}, '', '/app/fresh');
  }
  const stop = document.querySelector('.stop-button');
  stop.hidden = false;

  // Case A: User asked Gemini to set a 2-second scheduled task!
  if (draft.includes('定时自唤起协议') || draft.includes('设定2秒定时')) {
    setTimeout(() => {
      const resp = document.createElement('model-response');
      resp.innerHTML = '<response-container><message-content>' +
        '<p class="reply">好的，我已设定 2 秒后自动回到本对话复查 epoch 43 落盘状态：</p>' +
        '<code-block><span>acw-schedule Copy code</span><code>{"acwSchedule": true, "delay": "2s", "prompt": "复查 epoch 43 落盘进度并完成最终收尾"}</code></code-block>' +
        '</message-content></response-container>';
      document.querySelector('main').append(resp);
      stop.hidden = true;
    }, 180);
    return;
  }

  // Case B: Scheduled wake-up prompt injected by AI Chat Workbench!
  const isWake = draft.includes('定时任务唤起') || draft.includes('复查 epoch 43');
  const finalReplyText = isWake ? ${JSON.stringify(SCHED_WAKE_ANSWER)} : ${JSON.stringify(FINAL_ANSWER)};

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
      resp.querySelector('.reply').textContent = finalReplyText;
      stop.hidden = true;
    };
  };
};
</script>`

async function waitFor(fn, timeout = 14000, label = 'condition') {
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

async function quickAskFromSelection(page, questionText) {
  await page.locator('p').first().click({clickCount: 3})
  const host = page.locator('html > div').last()
  await host.waitFor({state: 'visible'})
  const box = await host.boundingBox()
  await page.mouse.click(box.x + 80, box.y + box.height / 2)
  await page.keyboard.type(questionText)
  await page.keyboard.press('Enter')
}

async function runSuite(ctx) {
  ctx.setDefaultTimeout(14000)
  const pageErrors = []
  ctx.on('weberror', err => pageErrors.push(String(err.error())))

  await ctx.route('https://**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith('https://gemini.google.com/')) {
      await route.abort()
      return
    }
    const clean = url.split('?', 1)[0].replace(/\/$/, '')
    const turns = clean === BASE ? '' : TURN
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

  // 1. Default Side Panel Embed Mode + en-GB "More actions" -> nested "Branch in new chat" Native Branching!
  await main.goto(PARENT)
  await main.locator('.ql-editor').fill('parent unsent draft stays safe')

  const panel = await ctx.newPage()
  await panel.goto(panelUrl)
  assert.match(await panel.locator('#permBadge').textContent(), /⚡ 自动/)

  const pagesBeforeEmbed = ctx.pages().length
  await quickAskFromSelection(main, '为什么日落时天空会变红？')

  await waitFor(() => panel.locator('#embedBox').isVisible(), 6000, 'Side Panel switched to Side Chat embed view')
  assert.equal(ctx.pages().length, pagesBeforeEmbed, 'In-sidebar branching opened ZERO extra browser tabs!')

  // Wait for en-GB More actions -> Branch in new chat -> auto-send -> 2x MCP auto-approve -> answer synced to note!
  await panel.locator('#treeTab').click()
  await waitFor(async () => (await panel.locator('#list button').count()) === 1, 6000, 'branch node created')
  await panel.locator('#list button').first().click()
  await waitFor(async () => (await panel.locator('#note').inputValue()) === FINAL_ANSWER, 14000, 'embedded native branch answer harvested into 分支结论')
  assert.match(await panel.locator('#permBadge').textContent(), /⚡ 自动 · 2/)
  assert.equal(await main.locator('.ql-editor').textContent(), 'parent unsent draft stays safe')
  assert.equal(await main.evaluate(() => window.__deleted), false)
  console.log('PASS [1/3] Real Chromium Side Panel en-GB "More actions" -> nested "Branch in new chat" native branch + 2x MCP auto-approve + conclusion harvest')

  // 2. Closed-Loop Agent Self-Scheduled Task -> Navigate Away -> Auto-Locate Bound Conversation -> Input Injection & Wake-Up!
  await main.goto(SCHED_CHAT)
  await main.bringToFront()
  await panel.locator('#schedTab').click()
  await panel.locator('#bindActiveConv').click()
  await waitFor(async () => (await panel.locator('#schedTargetUrl').inputValue()) === SCHED_CHAT, 5000, 'bound active conversation URL')

  // Inject Agent Schedule Protocol into Gemini's real .ql-editor composer via Side Panel button
  await panel.locator('#injectAgentProto').click()
  await waitFor(async () => (await main.locator('.ql-editor').textContent()).includes('定时自唤起协议'), 5000, 'protocol injected into Gemini composer')

  // User submits request asking Gemini to schedule a 2s wake-up
  await main.locator('.send-button').click()

  // Wait for extension to detect Gemini's rendered <code-block> acw-schedule reply & display 🤖 Gemini 自设 in Side Panel!
  await waitFor(async () => (await panel.locator('#schedList .schedItem').count()) === 1, 8000, 'Gemini Agent self-scheduled task appeared in Side Panel')
  assert.match(await panel.locator('#schedList .schedBadge').first().textContent(), /Gemini 自设/)
  assert.equal(await panel.locator('#schedCount').textContent(), '1')

  // Navigate main tab away to a completely different conversation with an unsent user draft!
  await main.goto(OTHER_CHAT)
  await main.locator('.ql-editor').fill('其他对话里正在写的草稿绝不能被覆盖')

  // Wait for real Chromium MV3 timer to fire -> open dedicated tab to SCHED_CHAT -> inject prompt -> auto-send -> auto-approve MCP -> complete!
  const reopenedChatPage = await waitFor(async () => {
    return ctx.pages().find(p => p !== main && p !== panel && p.url().startsWith(SCHED_CHAT)) || null
  }, 10000, 'Extension automatically located/re-opened bound conversation SCHED_CHAT')

  await waitFor(async () => {
    const replies = await reopenedChatPage.locator('model-response .reply').allTextContents()
    return replies.some(t => t.includes('155,992 条记录已落盘'))
  }, 12000, 'Scheduled prompt injected into composer, woke Gemini up, auto-approved MCP & produced final reply')

  const sentInWokenChat = await reopenedChatPage.evaluate(() => window.__sentMessages)
  assert.ok(sentInWokenChat.some(m => m.includes('复查 epoch 43 落盘进度并完成最终收尾')), 'Exact scheduled task content was injected and submitted!')
  assert.equal(await main.locator('.ql-editor').textContent(), '其他对话里正在写的草稿绝不能被覆盖', 'Other conversation draft stayed 100% untouched!')

  await waitFor(async () => (await panel.locator('#schedList .schedCountdown').first().textContent()).includes('已完成'), 8000, 'Schedule card marked 已完成 ✓')
  console.log('PASS [2/3] Real Chromium Agent Self-Scheduled Task -> Tab Switch Isolation -> Auto-Locate Conversation -> Input Injection & Wake-Up')

  // 3. Test 1-Click Manual "⚡ 立即唤起" Re-Trigger on Existing Open Conversation Tab!
  await panel.locator('#schedList .schedActions button').first().click()
  await waitFor(async () => {
    const sent = await reopenedChatPage.evaluate(() => window.__sentMessages)
    return sent.length >= 2
  }, 10000, 'Manual ⚡ 立即唤起 re-located existing conversation tab & injected wake-up prompt')
  assert.deepEqual(pageErrors, [])
  console.log('PASS [3/3] Real Chromium 1-Click Instant Wake-Up on Existing Open Conversation Tab (zero page errors)')
}

const profile = mkdtempSync(resolve(tmpdir(), 'acw-e2e-v050-'))
const launchOpts = {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
}
if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH

try {
  const ctx = await chromium.launchPersistentContext(profile, launchOpts)
  try {
    await runSuite(ctx)
  } finally {
    await ctx.close()
  }
} finally {
  rmSync(profile, {recursive: true, force: true})
}
