"""Exercise the packaged MV3 build in a clean Chromium profile, with offline pages."""
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

EXT = Path(__file__).resolve().parents[1] / 'dist' / 'ai-chat-workbench'
BASE = 'https://gemini.google.com/app'
PARENT = BASE + '/parent'
CHILD = BASE + '/child'
TEXT = '光线穿过大气层时，短波长的蓝光更容易发生散射。'
TURN = f"""<model-response><response-container><message-content><p>{TEXT}</p></message-content>
<gem-icon-button data-test-id="more-menu-button"><button onclick="document.querySelector('gem-menu-item').hidden=false">More</button></gem-icon-button>
</response-container></model-response>"""
HTML = """<!doctype html><meta charset="UTF-8">
<style>body{padding:130px 24px} [contenteditable]{min-height:40px} [hidden]{display:none}</style>
<main>CONTENT</main><gem-menu-item data-test-id="branch-button" hidden
onclick="history.pushState({},'', '/app/child');this.hidden=true;document.body.append(document.createElement('branch-info'))">Branch</gem-menu-item>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>"""

def fixture(route):
    url = route.request.url
    if not url.startswith(BASE):
        route.abort()
        return
    turns = '' if url == BASE else TURN * (2 if url.endswith('/repeat') else 1)
    route.fulfill(content_type='text/html; charset=utf-8', body=HTML.replace('CONTENT',turns))

def click_surface(page, x=50):
    host = page.locator('html > div').last
    expect(host).to_be_visible()
    box = host.bounding_box()
    page.mouse.click(box['x']+x,box['y']+box['height']/2)

def capture(page):
    p = page.locator('p').first
    p.click(click_count=3)
    click_surface(page)

def run(ctx):
    ctx.set_default_timeout(7000)
    errors = []
    ctx.on('weberror',lambda err: errors.append(str(err.error)))
    ctx.route('https://**/*',fixture)
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    root = worker.url.split('/')[2]
    panel_url = f'chrome-extension://{root}/panel.html'
    main = ctx.pages[0]
    main.goto(PARENT)
    main.locator('.ql-editor').fill('keep my draft')
    panel = ctx.new_page()
    panel.goto(panel_url)
    expect(panel.locator('#empty')).to_be_visible()
    capture(main)
    expect(panel.locator('#quote')).to_have_text(TEXT)
    panel.locator('#question').fill('为什么日落时天空会变红？')
    panel.locator('#title').fill('日落时的天空为什么会变红？')
    panel.locator('#project').fill('光学')
    panel.locator('#star').click()
    panel.locator('#libTab').click()
    expect(panel.locator('article p')).to_have_text(TEXT)
    panel.locator('article button').first.click()
    expect(panel.locator('#context')).to_have_value(TEXT)
    panel.locator('#materials summary').click()
    with ctx.expect_page() as win:
        panel.locator('#native').click()
    child = win.value
    expect(child).to_have_url(CHILD)
    expect(panel.locator('#resume')).to_be_visible()
    expect(child.locator('.ql-editor')).to_have_text('')
    # The closed shadow-root button sits immediately after the status text.
    child.locator('.ql-editor').focus()
    child.keyboard.press('Tab')
    child.keyboard.press('Enter')
    expect(child.locator('.ql-editor')).to_contain_text('为什么日落')
    expect(main).to_have_url(PARENT)
    expect(main.locator('.ql-editor')).to_have_text('keep my draft')
    expect(main.locator('model-response')).to_have_count(1)
    print('PASS native fork, explicit draft fill, main conversation isolation')
    child.close()
    panel.reload()
    expect(panel.locator('#project')).to_have_value('光学')
    with ctx.expect_page() as restored:
        panel.locator('#resume').click()
    expect(restored.value).to_have_url(CHILD)
    capture(restored.value)
    expect(panel.locator('#list button')).to_have_count(2)
    expect(panel.locator('#list i').last).to_have_text('└')
    expect(panel.locator('#question')).to_have_value('')
    panel.locator('#title').fill('波长和散射强度的关系')
    panel.locator('#question').fill('散射强度与波长之间有什么定量关系？')
    panel.locator('#note').fill('瑞利散射强度与波长的四次方成反比。')
    expect(panel.locator('#saved')).to_have_text('已保存')
    if os.environ.get('PREVIEW'):
        panel.set_viewport_size({'width':390,'height':920})
        panel.screenshot(path=os.environ['PREVIEW'],full_page=True)
    panel.locator('#search').fill('四次方')
    expect(panel.locator('#list button')).to_have_count(1)
    panel.locator('#search').clear()
    with panel.expect_download() as download:
        panel.locator('#export').click()
    assert '瑞利散射' in download.value.path().read_text()
    print('PASS restore, nested tree, library, search, Markdown')
    panel.on('dialog',lambda dialog:dialog.accept())
    panel.locator('#delete').click()
    expect(panel.locator('#list button')).to_have_count(1)
    main.goto(BASE+'/repeat')
    capture(main)
    expect(panel.locator('#native')).to_be_visible()
    with ctx.expect_page() as win:
        panel.locator('#native').click()
    dup = win.value
    expect(dup).to_have_url(BASE+'/repeat')
    expect(dup.locator('html > div')).to_be_visible()
    # Ambiguous anchors never trigger the branch menu.
    expect(dup.locator('gem-menu-item')).to_be_hidden()
    expect(dup.locator('.ql-editor')).to_have_text('')
    dup.locator('.ql-editor').focus()
    dup.keyboard.press('Tab')
    dup.keyboard.press('Enter')
    fresh=dup
    expect(fresh).to_have_url(BASE)
    expect(fresh.locator('html > div')).to_be_visible()
    expect(fresh.locator('.ql-editor')).to_have_text('')
    fresh.locator('.ql-editor').focus()
    fresh.keyboard.press('Tab')
    fresh.keyboard.press('Enter')
    expect(fresh.locator('.ql-editor')).to_contain_text(TEXT)
    fresh.evaluate("history.pushState({}, '', '/app/fresh')")
    fresh.locator('.ql-editor').focus()
    for _ in range(2):
        fresh.keyboard.press('Tab')
    fresh.keyboard.press('Enter')
    expect(panel.locator('#resume')).to_be_visible()
    assert not errors, errors
    print('PASS deletion, ambiguous anchors, fresh chat, no page errors')
    return panel_url

with tempfile.TemporaryDirectory() as profile, sync_playwright() as pw:
    options = dict(channel='chromium', headless=True,
                   args=[f'--disable-extensions-except={EXT}',f'--load-extension={EXT}'])
    if os.environ.get('CHROME_PATH'):
        options['executable_path']=os.environ['CHROME_PATH']
    ctx=pw.chromium.launch_persistent_context(profile,**options)
    try:
        url=run(ctx)
    finally:
        ctx.close()
    ctx=pw.chromium.launch_persistent_context(profile,**options)
    try:
        ctx.pages[0].goto(url)
        expect(ctx.pages[0].locator('#list button')).to_have_count(2)
        print('PASS persisted records after full browser restart')
    finally:
        ctx.close()
