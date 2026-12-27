"""Validate the portable archive and its collector in an isolated Unicode path."""
import hashlib
import os
from pathlib import Path, PurePosixPath
import tempfile
import zipfile

import native_test as nt


def verify():
    archive = nt.ROOT / 'dist' / 'MemScope-Windows-x64.zip'
    root = nt.ROOT / 'dist'
    with tempfile.TemporaryDirectory(prefix='便携版 验收 ', dir=nt.BUILD) as folder:
        with zipfile.ZipFile(archive) as z:
            names = z.namelist()
            assert len(set(names)) == len(names) and len(names) > 30
            assert z.testzip() is None
            for name in names:
                path = PurePosixPath(name)
                assert path.parts[0] == 'MemScope' and '..' not in path.parts and '\\' not in name, name
                assert 'records' not in path.parts and not name.endswith(('.mtrace', '.log', '.pdb', '.start', '.stop'))
                assert z.read(name) == (root / name).read_bytes(), name
            for item in ['MemScope.exe','README.md','docs/trace-format.md','docs/performance.md',
                         'docs/preview.png','examples/matrix.exe','licenses/WebView2.txt','licenses/DynamoRIO.txt']:
                assert 'MemScope/' + item in names
            for item in (nt.ROOT / 'ui').iterdir():
                if item.suffix in ('.svg','.html','.css','.js'):
                    assert z.read('MemScope/ui/' + item.name) == item.read_bytes(), item
            z.extractall(folder)
        print('Archive contents verified:', len(names), 'files', flush=True)
        app = Path(folder) / 'MemScope'
        nt.RUNTIME = app / 'runtime'
        os.environ['MEMSCOPE_DIST'] = '1'
        for bits in (64, 32):
            nt.probe_test(app, bits, 't')
        trace = app / '普通 转置.mtrace'
        out = nt.invoke(64, trace, app/'examples/matrix.exe', '128', '1')
        assert 'matrix[1][0] = 1' in out and len(nt.records(trace,64)) > 32768
        print('Packaged matrix and runtime OK, SHA-256', hashlib.sha256(archive.read_bytes()).hexdigest())


if __name__ == '__main__':
    verify()
