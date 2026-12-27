"""Render local build screenshots without opening a visible browser window."""
from pathlib import Path
import argparse
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'build' / 'preview'
OUT.mkdir(parents=True, exist_ok=True)


def open_browser(p, software=False):
    flags = ['--disable-webgl'] if software else ['--enable-unsafe-swiftshader']
    return p.chromium.launch(channel='msedge', headless=True, args=flags)


def ready(page, path=None):
    page.goto((path or ROOT / 'ui' / 'index.html').as_uri())
    page.locator('#now').filter(has_not_text='—').or_(page.locator('#notice:visible')).first.wait_for()
    page.evaluate("document.fonts.ready")
    page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--cpu', action='store_true')
    parser.add_argument('--sizes', nargs='+', default=['1440x900','1280x720','1920x1080'])
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = open_browser(pw, args.cpu)
        page = browser.new_page()
        page.on('pageerror', lambda e: print('ERROR', str(e)))
        page.on('console', lambda m: print('CONSOLE', m.type, m.text) if m.type in ('error','warning') else None)
        page.set_default_timeout(12000)
        ready(page)
        print(page.evaluate("({backend:paint.backend,notice:$('notice').textContent,active:S.frame?.pos})"))
        for size in args.sizes:
            w, h = map(int, size.split('x'))
            page.set_viewport_size(dict(width=w, height=h))
            page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
            page.screenshot(path=OUT / (size + ('-cpu' if args.cpu else '') + '.png'),full_page=True)
        browser.close()
