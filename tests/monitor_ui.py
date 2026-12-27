"""Exercise the continuous monitor with a deterministic in-memory producer."""
import sys
from playwright.sync_api import sync_playwright, expect
from preview import OUT, open_browser, ready

with sync_playwright() as p:
    browser = open_browser(p, '--cpu' in sys.argv)
    page = browser.new_page(viewport={'width': 1280, 'height': 720})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(13000)
    ready(page)
    q = page.locator
    def wait(condition):
        page.wait_for_function("() => ("+condition+")")
    do = page.evaluate
    try:
        do("""() => {
          const buf = new ArrayBuffer(12288+256*24576);
          const d = new Uint32Array(buf);
          d.set([0x4f43534d,0x31304550,128,24,64,0,1234,0,0x400000,0,0x411000,0,262144]);
          new Uint8Array(buf,64,64).set(new TextEncoder().encode('work.exe'));
          let seq=0;
          window.burst = () => {
            for(let k=0;k<4;k++){
              const i=seq&1023;
              d[256+i]=64;
              for(let j=0;j<64;j++){
                const a=3072+(i*64+j)*6;
                const pos=seq*64+j;
                d.set([0x880000+((pos*12)%0x48000),0x101,0x402001,0,(pos%3?4:0x80000008),11],a);
              }
              d[1280+i]=++seq;
              d[33]=seq; d[34]=seq*4096; d[36]=seq*64;
            }
          };
          Monitor.start(buf,{key:'abc',name:'work.exe',bits:64,rate:64});
          for(let i=0;i<65;i++) burst();
          window.run = setInterval(burst,40);
        }""")
        wait("Monitor.current.data.pages.length>=40 && Monitor.current.frames>10")
        print('Backend:', do('Monitor.backend'))
        for w,h in [(1440,900),(1280,720),(1024,660),(710,780),(960,620)]:
            page.set_viewport_size({'width':w,'height':h})
            do("new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res)))")
            assert do("document.documentElement.scrollWidth<=innerWidth && $('moGrid').clientHeight>180")
            assert do("Array.from(document.querySelectorAll('.mo-row,.mo-tools,.mo-legend,.mo-body')).every(e=>e.scrollWidth<=e.clientWidth+1)")
            page.screenshot(path=OUT/f'monitor-{w}.png')
        q('#moWrite').click()
        assert do("Monitor.current.data.op===2")
        q('#moStack').click()
        q('#moHeat').click()
        assert do('Monitor.current.heat && Monitor.current.data.hideStack')
        q('#moFade').click()
        q('#menu button').first.click()
        assert do('Monitor.current.data.pulse===180')
        q('#moHot button').first.click()
        wait('Monitor.current.data.focus!==null')
        q('#moGrid').click(position={'x':100,'y':52})
        wait('Monitor.current.locked!=null')
        q('#moUnlock').click()
        q('#moGrid').hover(position={'x':95,'y':55})
        page.mouse.wheel(0,-120)
        wait('Monitor.current.data.scale===1')
        q('#moFit').click()
        q('#moPause').click()
        wait('Monitor.current.paused')
        held=do('Monitor.current.data.count')
        q('#moPrev').click()
        assert do('Monitor.current.cursor===Monitor.current.data.count-2')
        page.keyboard.press('ArrowLeft')
        assert do('Monitor.current.cursor===Monitor.current.data.count-3')
        q('#moLast').click()
        assert do('Monitor.current.cursor===Monitor.current.data.count-1')
        page.screenshot(path=OUT/'monitor-frozen.png')
        assert do('Monitor.current.data.count')==held
        page.keyboard.press('Space')
        wait('!Monitor.current.paused && Monitor.current.data.count>'+str(held))
        q('#moGoto').click()
        q('#moInput').fill('10100880000')
        page.keyboard.press('Enter')
        wait('Monitor.current.locked===0x10100880000')
        q('#moInfo').click()
        expect(q('#modal')).to_be_visible()
        page.keyboard.press('Escape')
        do("clearInterval(run); Monitor.end({key:'abc'})")
        q('#moReplay').click()
        wait('!Monitor.current && !S.busy && !pending && S.source.sample===64 && S.frame.pos===S.index.n')
        expect(q('#sourceTag')).to_have_text('监视样本 · 1/64')
        assert not errors, errors
        print('PASS', do('S.index.n'))
    finally:
        if errors: print(errors)
        browser.close()
