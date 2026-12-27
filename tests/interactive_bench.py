"""Reproducible full viewer timing with real matrix traces and an isolated Edge profile."""
import argparse
import json
import os
from pathlib import Path
import tempfile
from playwright.sync_api import sync_playwright, expect
from native_test import BUILD, ROOT, command
from bench import measured
from preview import open_browser, ready

os.environ['MEMSCOPE_DIST'] = '1'

def run(browser, filename, n):
    page = browser.new_page(viewport={'width':1440,'height':900}, device_scale_factor=1)
    errors = []
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_default_timeout(50000)
    ready(page)
    page.evaluate("""()=>{
        globalThis.loadedAt=0;
        const basePaint=paintFrame;
        paintFrame=()=>{
            basePaint();
            if (S.index?.meta?.name==='matrix.exe' && !S.source?.demo && !loadedAt)
                loadedAt=performance.now();
        };
        $('file').addEventListener('change',()=>globalThis.readAt=performance.now(),true);
    }""")
    page.locator('#file').set_input_files(filename,timeout=90000)
    expect(page.locator('#now')).to_have_text(f'{n:,}',timeout=50000)
    result=page.evaluate("""async () => {
        const raf=()=>new Promise(r=>requestAnimationFrame(r));
        const waitFrame=async()=>{while(S.busy || again || pending) await raf();};
        await waitFrame();
        const initial = {size:S.index.n, renderer:paint.backend, index:S.perf.index,
                         read_and_paint:loadedAt-readAt};
        seek(1); await waitFrame();
        S.rate=1000000;
        S.loop=true;
        const gaps=[], worker=[];
        let lastDraw=0, paints=0, callbacks=0, lastPos=-1;
        const start=performance.now();
        togglePlay();
        while (performance.now()-start<3200) {
            await raf();
            const now=performance.now();
            ++callbacks;
            if (S.frame.pos!==lastPos) {
                paints++;
                if (lastDraw) gaps.push(now-lastDraw);
                worker.push(S.perf.frame);
                lastDraw=now; lastPos=S.frame.pos;
            }
        }
        stopPlayback();
        const elapsed=(performance.now()-start)/1000;
        const quantile=(values,q)=>values.sort((a,b)=>a-b)[Math.floor((values.length-1)*q)];
        return {...initial,submitted_fps:paints/elapsed, raf_hz:callbacks/elapsed,
                frame_gap_p95_ms:quantile(gaps,.95), worker_p95_ms:quantile(worker,.95),
                duration_s:elapsed, frames:paints};
    }""")
    assert not errors,errors
    assert result['frames'] > 0
    page.close()
    return {k:round(v,2) if isinstance(v,float) else v for k,v in result.items()}


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--counts',nargs='+',type=int,default=[1000000,10000000])
    parser.add_argument('--cpu',action='store_true')
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(dir=BUILD) as d, sync_playwright() as p:
        browser = open_browser(p,args.cpu)
        rows=[]
        for n in args.counts:
            filename=Path(d)/f'ui-{n}.mtrace'
            measured(command(64,filename,ROOT/'dist/MemScope/examples/matrix.exe','16',str(n//32768+2),limit=n))
            assert filename.stat().st_size == 24*n + 128
            result=run(browser,filename,n)
            print(result,flush=True)
            rows.append(result)
        browser.close()
    (BUILD/('interactive-cpu.json' if args.cpu else 'interactive.json')).write_text(json.dumps(rows,indent=2))
