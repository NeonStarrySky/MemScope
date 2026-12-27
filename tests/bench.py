"""Start-to-exit capture benchmark and independent replay timings on real traces."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import time
from native_test import BUILD, ROOT, LOG, command

os.environ['MEMSCOPE_DIST'] = '1'


def measured(cmd):
    with LOG.open('ab') as log:
        start = time.perf_counter_ns()
        ret = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=log, timeout=120,
                             creationflags=subprocess.CREATE_NO_WINDOW)
        elapsed = (time.perf_counter_ns() - start) / 1e6
    assert ret.returncode == 0, (ret.returncode, LOG)
    return round(elapsed,2),ret.stdout


def bench(folder,n,repeats):
    target = ROOT / 'dist/MemScope/examples/matrix.exe'
    cmd = [target,'16',str(n//32768+2)]
    bare, traced = [], []
    measured(cmd)
    for i in range(repeats):
        t0,out0=measured(cmd)
        path=folder/f'matrix-{n}-{i}.mtrace'
        t1,out1=measured(command(64,path,*cmd,limit=n))
        assert out0.splitlines()[-1] == out1.splitlines()[-1]
        assert path.stat().st_size == 128+24*n
        bare.append(t0)
        traced.append(t1)
        print(f'{n:,} cap, round {i+1}: {t0:.1f} ms native / {t1:.1f} ms captured',flush=True)
    stats = json.loads(subprocess.check_output(['node',ROOT/'tests/bench.js',path],timeout=120))
    stats.update(native_ms=bare, capture_ms=traced,
                 mevents_per_sec=round(n/statistics.median(traced)/1000,2))
    print(stats,flush=True)
    return stats


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--repeats',type=int,default=3)
    parser.add_argument('--counts',nargs='+',type=int,default=[1000000,10000000])
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(dir=BUILD) as name:
        all_stats = [bench(Path(name),n,args.repeats) for n in args.counts]
    (BUILD/'bench.json').write_text(json.dumps(all_stats,indent=2),encoding='utf-8')
