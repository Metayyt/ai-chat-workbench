"""Exercise the packaged MV3 v0.2.0 build in a clean Chromium profile, with offline pages."""
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

EXT = Path(__file__).resolve().parents[1] / 'dist' / 'ai-chat-workbench'
BASE = 'https://gemini.google.com/app'
NOTEBOOK = 'https://gemini.google.com/notebook/nb-parent'
PARENT = BASE + '/parent'
CHILD = BASE + '/child'
CHILD2 = BASE + '/child-2'
TEXT = '光线穿过大气层时，短波长的蓝光更容易发生散射。'
FINAL_ANSWER = '瑞利散射强度与波长的四次方成反比，且已通过 Taonex 节点实机核验。'

TURN = f"""<model-response><response-container><message-content><p>{TEXT}</p></message-content>
<gem-icon-button data-test-id="more-menu-button"><button onclick="document.querySelector('gem-menu-item').hidden=false">More</button></gem-icon-button>
</response-container></model-response>"""

HTML = f"""<!doctype html><meta charset="UTF-8">
<style>body{{padding:130px 24px}} [contenteditable]{{min-height:40px}} [hidden]{{display:none}}</style>
<bard-sidenav><div class="danger-zone"><button>取消</button><button onclick="window.__deleted=true">删除对话</button></div></bard-sidenav>
<main>CONTENT</main>
<gem-menu-item data-test-id="branch-button" hidden
onclick="const next=location.pathname.endsWith('/child')?'/app/child-2':'/app/child';history.pushState({{}},'',next);this.hidden=true;document.body.append(document.createElement('branch-info'))">Branch</gem-menu-item>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
<button class="send-button" aria-label="Send message" onclick="window.__simulateSend()">Send</button>
<button class="stop-button" aria-label="Stop response" hidden>Stop</button>
<script>
window.__deleted = false;
window.__mcpApproved = false;
window.__netApproved = false;
window.__sentDraft = '';
window.__simulateSend = function() {{
  const ed = document.querySelector('.ql-editor');
  window.__sentDraft = ed.innerText;
  ed.replaceChildren();
  if (location.pathname === '/app') {{
    history.pushState({{}}, '', '/app/fresh');
  }}
  const stop = document.querySelector('.stop-button');
  stop.hidden = false;
  const resp = document.createElement('model-response');
  resp.innerHTML = '<response-container><message-content><p class="reply">正在连接 Taonex 执行核查…</p></message-content>' +
    '<div class="mcp-card"><button>查看工具详情：taonex_pilot</button><button>不允许</button><button>允许一次</button><button id="mcp-always">始终允许</button></div>' +
    '<div class="del-modal"><button>取消</button><button id="never-del">删除</button></div></response-container>';
  document.querySelector('main').append(resp);
  resp.querySelector('#never-del').onclick = () => {{ window.__deleted = true; }};
  resp.querySelector('#mcp-always').onclick = () => {{
    window.__mcpApproved = true;
    resp.querySelector('.mcp-card').remove();
    const net = document.createElement('div');
    net.className = 'net-card';
    net.innerHTML = '<button>拒绝</button><button id="net-allow">允许</button>';
    resp.querySelector('response-container').append(net);
    net.querySelector('#net-allow').onclick = () => {{
      window.__netApproved = true;
      net.remove();
      resp.querySelector('.reply').textContent = {FINAL_ANSWER!r};
      stop.hidden = true;
    }};
  }};
}};
</script>"""


def fixture(route):
    url = route.request.url
    if not url.startswith('https://gemini.google.com/'):
        route.abort()
        return
    path = url.split('?', 1)[0].rstrip('/')
    turns = '' if path in {BASE, NOTEBOOK} else TURN * (2 if path.endswith('/repeat') else 1)
    route.fulfill(
        status=200,
        headers={
            'content-type': 'text/html; charset=utf-8',
            'x-frame-options': 'SAMEORIGIN',
            'content-security-policy': "frame-ancestors 'self'",
        },
        body=HTML.replace('CONTENT', turns),
    )


def capture_only_to_sidebar(page):
    """Select first paragraph and click the secondary '仅存侧栏' button on the right of the floating bar."""
    p = page.locator('p').first
    p.click(click_count=3)
    host = page.locator('html > div').last
    expect(host).to_be_visible()
    box = host.bounding_box()
    page.mouse.click(box['x'] + box['width'] - 36, box['y'] + box['height'] / 2)


def quick_ask_from_selection(page, question_text):
    """Select first paragraph, type into the floating quick-ask input, and press Enter."""
    p = page.locator('p').first
    p.click(click_count=3)
    host = page.locator('html > div').last
    expect(host).to_be_visible()
    box = host.bounding_box()
    page.mouse.click(box['x'] + 90, box['y'] + box['height'] / 2)
    page.keyboard.type(question_text)
    page.keyboard.press('Enter')


def run(ctx):
    ctx.set_default_timeout(12000)
    errors = []
    ctx.on('weberror', lambda err: errors.append(str(err.error)))
    ctx.route('https://**/*', fixture)
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    root = worker.url.split('/')[2]
    panel_url = f'chrome-extension://{root}/panel.html'
    main = ctx.pages[0]

    # 1. SPA /app -> /app/parent & /notebook/{id} -> /app/notebook-chat capture
    main.goto(BASE)
    main.evaluate('''turn => {
        history.pushState({}, '', '/app/parent?hl=en#position')
        document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
    }''', TURN)
    main.locator('.ql-editor').fill('keep my draft')
    panel = ctx.new_page()
    panel.goto(panel_url)
    expect(panel.locator('#empty')).to_be_visible()
    expect(panel.locator('#modeBadge')).to_have_text('Chrome 分页')
    expect(panel.locator('#permBadge')).to_contain_text('全权限自动放行')

    capture_only_to_sidebar(main)
    expect(panel.locator('#quote')).to_have_text(TEXT)

    main.goto(NOTEBOOK)
    main.evaluate('''turn => {
        history.pushState({}, '', '/app/notebook-chat?hl=en-GB')
        document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
    }''', TURN)
    capture_only_to_sidebar(main)
    expect(panel.locator('#list button')).to_have_count(2)
    panel.locator('#list button').first.click()
    panel.once('dialog', lambda dialog: dialog.accept())
    panel.locator('#delete').click()
    expect(panel.locator('#list button')).to_have_count(1)

    # 2. Launch branch in same-window Chrome Tab -> auto-send -> auto-approve MCP + terminal network cards -> auto-harvest note -> auto-close branch tab!
    main.goto(BASE)
    main.evaluate('''turn => {
        history.pushState({}, '', '/app/parent?hl=en#position')
        document.querySelector('main').insertAdjacentHTML('afterbegin', turn)
    }''', TURN)
    main.locator('.ql-editor').fill('keep my draft')

    panel.locator('#list button').first.click()
    panel.locator('#question').fill('为什么日落时天空会变红？')
    panel.locator('#title').fill('日落时的天空为什么会变红？')
    panel.locator('#project').fill('光学')
    panel.locator('#star').click()
    panel.locator('#libTab').click()
    expect(panel.locator('article p')).to_have_text(TEXT)
    panel.locator('article button').first.click()
    expect(panel.locator('#context')).to_have_value(TEXT)

    with ctx.expect_page() as tab_event:
        panel.locator('#native').click()
    child = tab_event.value
    expect(child).to_have_url(CHILD)

    # Verify same Chrome window (not a narrow 560px popup) & destructive buttons untouched
    assert child.evaluate('window.__deleted') is False

    # Wait for auto-approve (2 cards: 4-button MCP '始终允许' + 2-button network '允许'), answer sync to #note, and automatic tab closure!
    expect(panel.locator('#approveStat')).to_have_text('已放行 2 次', timeout=10000)
    expect(panel.locator('#note')).to_have_value(FINAL_ANSWER, timeout=10000)
    child.wait_for_event('close', timeout=8000)
    assert child.is_closed()

    # Main conversation remained 100% isolated
    expect(main).to_have_url(PARENT + '?hl=en#position')
    expect(main.locator('.ql-editor')).to_have_text('keep my draft')
    assert main.evaluate('window.__deleted') is False
    print('PASS same-window Chrome tab, auto-submit, 2x Taonex/MCP auto-approve, auto-harvest conclusion & auto-close tab')

    # 3. Resume branch in Chrome Tab (persists open), then 1-step inline quick-ask from selection bubble for nested branch!
    panel.reload()
    expect(panel.locator('#project')).to_have_value('光学')
    expect(panel.locator('#note')).to_have_value(FINAL_ANSWER)
    with ctx.expect_page() as restored_event:
        panel.locator('#resume').click()
    restored = restored_event.value
    expect(restored).to_have_url(CHILD)

    with ctx.expect_page() as nested_event:
        quick_ask_from_selection(restored, '散射强度与波长之间有什么定量关系？')
    nested_tab = nested_event.value
    expect(nested_tab).to_have_url(CHILD2)
    nested_tab.wait_for_event('close', timeout=10000)
    expect(panel.locator('#list button')).to_have_count(2)
    expect(panel.locator('#list i').last).to_have_text('└')
    expect(panel.locator('#approveStat')).to_have_text('已放行 4 次')
    restored.close()

    # 4. Side Panel Embedded Split Mode (declarativeNetRequest strips X-Frame-Options & CSP frame-ancestors only for extension panel!)
    panel.locator('#setTab').click()
    panel.locator('#openMode').select_option('embed')
    panel.locator('#treeTab').click()
    pages_before = len(ctx.pages)
    panel.locator('#resume').click()
    expect(panel.locator('#embedBox')).to_be_visible()
    frame = panel.frame_locator('#embedFrame')
    expect(frame.locator('p').first).to_have_text(TEXT)
    assert len(ctx.pages) == pages_before, 'Embedded split mode must not open extra browser tabs'
    panel.locator('#closeEmbed').click()
    expect(panel.locator('#embedBox')).to_be_hidden()

    # Switch back to default Chrome Tab mode
    panel.locator('#setTab').click()
    panel.locator('#openMode').select_option('tab')
    panel.locator('#treeTab').click()
    print('PASS inline selection quick-ask, nested tree, and Side Panel embedded split view')

    # 5. Search, Markdown export, deletion, and ambiguous anchor fallback to fresh chat
    panel.locator('#search').fill('四次方')
    expect(panel.locator('#list button')).to_have_count(2)
    panel.locator('#search').clear()
    with panel.expect_download() as download:
        panel.locator('#export').click()
    assert '瑞利散射' in download.value.path().read_text()

    panel.on('dialog', lambda dialog: dialog.accept())
    panel.locator('#list button').last.click()
    panel.locator('#delete').click()
    expect(panel.locator('#list button')).to_have_count(1)

    main.goto(BASE + '/repeat')
    capture_only_to_sidebar(main)
    panel.locator('#question').fill('重复段落兜底追问')
    with ctx.expect_page() as dup_event:
        panel.locator('#native').click()
    dup = dup_event.value
    expect(dup).to_have_url(BASE + '/repeat')
    expect(dup.locator('gem-menu-item')).to_be_hidden()
    # Click '改用空白会话' in the top status bar -> auto-sends on /app -> auto-binds /app/fresh -> auto-closes!
    dup.locator('.ql-editor').focus()
    dup.keyboard.press('Tab')
    dup.keyboard.press('Enter')
    dup.wait_for_event('close', timeout=10000)
    expect(panel.locator('#resume')).to_be_visible()
    assert not errors, errors
    print('PASS search, export, deletion, ambiguous anchor fallback to fresh auto-chat, zero page errors')
    return panel_url


with tempfile.TemporaryDirectory() as profile, sync_playwright() as pw:
    options = dict(
        channel='chromium',
        headless=True,
        args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'],
    )
    if os.environ.get('CHROME_PATH'):
        options['executable_path'] = os.environ['CHROME_PATH']
    ctx = pw.chromium.launch_persistent_context(profile, **options)
    try:
        url = run(ctx)
    finally:
        ctx.close()
    ctx = pw.chromium.launch_persistent_context(profile, **options)
    try:
        ctx.pages[0].goto(url)
        expect(ctx.pages[0].locator('#list button')).to_have_count(2)
        print('PASS persisted records after full browser restart')
    finally:
        ctx.close()
