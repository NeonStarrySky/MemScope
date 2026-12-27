"""Optional compatibility test. Execute only help/version requests of local tools."""
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import tempfile
from native_test import BUILD, command, LOG, records

os.environ['MEMSCOPE_DIST'] = '1'


def check(path, bits, arg, index, folder):
    if not path.is_file():
        print('SKIP', path.name)
        return
    trace = folder / (str(index) + '.mtrace')
    digest = hashlib.sha256(path.read_bytes()).digest()
    def call(args):
        with LOG.open('ab') as log:
            return subprocess.run(args, stdout=subprocess.PIPE, stderr=log, timeout=40,
                                  creationflags=subprocess.CREATE_NO_WINDOW, cwd=str(path.parent))
    before = call([path,arg])
    actual = call(command(bits,trace,path,arg,limit=1000000))
    assert hashlib.sha256(path.read_bytes()).digest() == digest
    assert actual.returncode == before.returncode, (actual.returncode,before.returncode)
    assert before.stdout == actual.stdout
    status = 2 if trace.stat().st_size == 24000128 else 1
    events = records(trace,bits,status)
    reads = sum(not (tag >> 31) for _,_,tag,_ in events)
    print(f'OK {path.name} {bits} bit {arg}: {reads:,} reads, {len(events)-reads:,} writes, '
          'same binary digest, same stdout and exit code', flush=True)


if __name__ == '__main__':
    windir = Path(os.environ['WINDIR'])
    tools = [(windir/'System32/sort.exe',64,'/?'),(windir/'SysWOW64/sort.exe',32,'/?')]
    if shutil.which('node'):
        tools.append((Path(shutil.which('node')),64,'--version'))
    with tempfile.TemporaryDirectory(dir=BUILD) as f:
        for i,(path,bits,arg) in enumerate(tools):
            check(path,bits,arg,i,Path(f))
