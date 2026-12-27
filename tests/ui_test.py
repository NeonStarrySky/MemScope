"""Exercise the real local viewer through Edge, including the non-WebGL path."""
import argparse
from pathlib import Path
import time
from playwright.sync_api import sync_playwright, expect
from preview import ROOT, OUT, ready, open_browser


def run(pw, cpu, document):
    browser = open_browser(pw, cpu)
    page = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
    page.set_default_timeout(8000)
    expect.set_options(timeout=6000)
    q = page.locator
    click = lambda id: q('#' + id).click()
    read = lambda id: q('#' + id).text_content()
    def check(id, text):
        expect(q('#' + id)).to_have_text(text)
    def settled():
        page.evaluate("""async () => {
            for(let i=0;i<240 && (S.busy || pending || again || !S.frame);++i)
                await new Promise(r=>requestAnimationFrame(r));
            if(S.busy || pending || again || !S.frame) throw Error('not settled');
        }""")
    ready(page,document)
    settled()
    print('Testing', page.evaluate('paint.backend'), flush=True)
    check('now','20,958')
    check('sourceName','矩阵转置')
    check('reads','10,479')
    check('writes','10,479')
    assert q('#byteDiagram b.active').count() == 4
    if cpu: assert page.evaluate("paint.backend") == 'Canvas 2D'
    if not cpu: page.screenshot(path=OUT / 'main.png')
    click('next')
    check('now','20,959')
    check('typeBadge','读取')
    page.keyboard.press('ArrowLeft')
    check('typeBadge','写入')
    click('home')
    check('now','1')
    check('origin','A[0][0]')
    click('next')
    check('origin','B[0][0]')
    click('position')
    q('#menu input').fill('20958')
    page.keyboard.press('Enter')
    check('now','20,958')
    r = q('#grid').bounding_box()
    x,y = r['x'] + r['width'] * 16.5/64, r['y'] + r['height'] * 3.5/32
    page.mouse.move(x,y)
    expect(q('#tooltip')).to_be_visible()
    expect(q('#tooltip')).to_contain_text('读取 16')
    page.mouse.click(x,y)
    check('inspectorTitle','已锁定地址块')
    settled()
    assert page.evaluate('S.frame.match.count') == 16
    locked = read('eventAddress')
    click('pinPrev')
    settled()
    assert int(read('eventAddress'),16) == int(locked,16) - 4
    click('pinNext')
    check('eventAddress',locked)
    if not cpu: page.screenshot(path=OUT / 'locked.png')
    page.keyboard.press('Escape')
    check('inspectorTitle','访问详情')
    page.mouse.move(x,y)
    page.mouse.wheel(0,-120)
    check('scale','32 B / 格')
    settled()
    old = page.evaluate('S.view.base')
    page.mouse.down()
    page.mouse.move(x + 46,y,steps=3)
    page.mouse.up()
    settled()
    assert page.evaluate('S.view.base') != old
    click('fit')
    check('scale','64 B / 格')
    click('search')
    q('#menu input').fill(locked)
    page.keyboard.press('Enter')
    check('inspectorTitle','已锁定地址块')
    settled()
    assert int(read('eventAddress'),16) // 64 == int(locked,16) // 64
    click('unpin')
    click('region')
    q('#menu button').first.click()
    check('regionTitle','活跃页总览')
    click('follow')
    check('regionTitle','连续地址')
    q('[data-style=heat]').click()
    check('keyStart','1 次')
    click('trail')
    q('#menu button').nth(1).click()
    settled()
    assert page.evaluate('S.frame.trail') == 1
    q('[data-op=write]').click()
    check('total','/ 16,384')
    check('reads','0')
    q('[data-op=write]').click()
    check('total','/ 32,768')
    click('filters')
    q('#menu button').last.click()
    settled()
    assert page.evaluate('S.filter.tid') is not None
    click('filters')
    q('#menu button').first.click()
    settled()
    t = q('#timeline').bounding_box()
    page.mouse.click(t['x'] + t['width'] * 0.5, t['y']+5)
    settled()
    assert abs(page.evaluate('S.pos') - 16384) < 60
    click('rate')
    q('#menu button').filter(has_text='100 次/秒').first.click()
    click('play')
    expect(q('#play')).to_have_attribute('aria-label','暂停')
    before = read('now')
    expect(q('#now')).not_to_have_text(before)
    page.keyboard.press('Space')
    expect(q('#play')).to_have_attribute('aria-label','播放')
    click('explain')
    expect(q('#modal')).to_be_visible()
    if not cpu: page.screenshot(path=OUT / 'lesson.png')
    click('compare')
    check('sourceName','分块转置')
    click('source')
    q('#menu button').filter(has_text='随机读取').click()
    check('sourceName','随机读取')
    settled()
    if not cpu: page.screenshot(path=OUT / 'gather.png')
    click('help')
    expect(q('#modal')).to_be_visible()
    page.keyboard.press('Escape')
    click('sessionInfo')
    with page.expect_download() as download:
        click('save')
    temp = OUT / 'export.mtrace'
    download.value.save_as(temp)
    assert temp.stat().st_size == 128 + 32768 * 24
    page.keyboard.press('Escape')
    q('#file').set_input_files(temp)
    check('sourceName','matrix.exe')
    q('#file').set_input_files({'name':'bad.mtrace', 'mimeType':'application/octet-stream', 'buffer':b'bad'})
    expect(q('#notice')).to_contain_text('不完整')
    check('sourceName','matrix.exe')
    click('capture')
    expect(q('#modal')).to_contain_text('桌面版')
    page.keyboard.press('Escape')
    print('UI assertions finished', errors, flush=True)
    assert not errors,errors
    browser.close()


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--document',type=Path)
    parser.add_argument('--cpu',action='store_true')
    args=parser.parse_args()
    with sync_playwright() as pw:
        run(pw,args.cpu,args.document and args.document.resolve())
