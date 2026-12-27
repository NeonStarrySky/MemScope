"""Exercise the packaged collector with deterministic, ordinary Windows binaries."""
from collections import Counter, defaultdict
from pathlib import Path
import os
import re
import struct
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'build'
RUNTIME = ROOT / 'dist' / 'MemScope' / 'runtime'
LOG = BUILD / 'native-test.log'


def command(bits, trace, app, *args, limit=500000, skip=0, libraries=False, debug=False):
    use_dist = os.environ.get('MEMSCOPE_DIST') and not debug
    sdk = RUNTIME if use_dist else ROOT / '.deps' / 'dr'
    arch = 'x64' if bits == 64 else 'x86'
    client = RUNTIME / arch if use_dist else BUILD / arch
    run = [sdk / f'bin{bits}' / 'drrun.exe']
    if debug:
        run += ['-debug']
    return [*run, '-quiet', '-no_follow_children', '-msgbox_mask', '0', '-stderr_mask', '63',
            '-c', client / 'mscope.dll', trace, str(limit), str(int(libraries)), str(skip),
            '--', app, *args]


def invoke(*args, **options):
    with LOG.open('ab') as log:
        p = subprocess.run(command(*args, **options), stderr=log, stdout=subprocess.PIPE,
                           timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    assert p.returncode == 0, (p.returncode, LOG.read_text(encoding='utf-8',errors='replace')[-1800:])
    return p.stdout.decode(errors='replace')


def records(trace, bits, status=1):
    data = trace.read_bytes()
    assert data[:8] == b'MSCOPE01'
    size, stride, width, libraries, pid, state, low, high, limit, skip, missed = struct.unpack_from(
        '<6I2Q3I', data, 8)
    assert (size, stride, width, state) == (128, 24, bits, status), (width, state, status)
    assert low < high and 0 < pid and missed == 0, (low, high, pid, missed)
    events = list(struct.iter_unpack('<QQII', data[128:]))
    assert 0 < len(events) <= limit
    for addr, pc, flags, tid in events:
        assert tid and flags & 0xffffff and addr < (1 << bits)
        assert libraries or low <= pc < high, (hex(pc), hex(low), hex(high))
    return events


def probe_test(folder, bits, mode, debug=False):
    arch = 'x64' if bits == 64 else 'x86'
    trace = folder / f'测试 trace {arch}-{mode}-{debug}.mtrace'
    text = invoke(bits, trace, BUILD / arch / 'probe.exe', mode, debug=debug)
    bases = {name: int(value, 16) for name, value in re.findall(r'(a|b|src|dst)=([0-9A-Fa-f]+)', text)}
    events = records(trace, bits)
    n = 5003
    assert f'n={n}' in text
    lanes = defaultdict(list)
    for address, pc, tag, thread in events:
        for k in ['a', 'b', 'src', 'dst']:
            offset = address - bases[k]
            if 0 <= offset < (n * 4 if k in ('a', 'b') else 517):
                lanes[thread].append((k, offset, tag >> 31, tag & 0xffffff))
    expected = [('a', i * 4, 1, 4) for i in range(n)]
    pairs = [v for i in range(n) for v in [('a', i*4, 0, 4), ('b', i*4, 1, 4)]]
    expected.extend(pairs)
    expected.extend(v for i in range(517) for v in [('src', i, 0, 1), ('dst', i, 1, 1)])
    actual = sorted(lanes.values(), key=len, reverse=True)
    assert actual[0] == expected, (Counter(row[0] for row in actual[0]), actual[0][:4], actual[0][-4:])
    assert actual[1:] == ([pairs[6:]] if mode == 't' else []), [len(x) for x in actual]
    print(f'OK {arch} {mode}: {len(events):,} records, {sum(map(len, actual)):,} known operands, '
          f'{len(lanes)} threads, debug={debug}', flush=True)


def cap_test(folder, bits):
    trace = folder / f'cap{bits}.mtrace'
    app = BUILD / ('x64' if bits == 64 else 'x86') / 'probe.exe'
    invoke(bits, trace, app, 'b', '20', limit=10001, skip=10000, libraries=True)
    assert len(records(trace, bits, 2)) == 10001
    assert struct.unpack_from('<I', trace.read_bytes(), 52)[0] == 10000
    print(f'OK {bits} bit: library scope and non-aligned limit', flush=True)


def stop_test(folder):
    trace = folder / 'stop.mtrace'
    with LOG.open('ab') as log:
        proc = subprocess.Popen(command(64, trace, BUILD / 'x64/probe.exe', 's'),
                                stdout=subprocess.PIPE, stderr=log,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            deadline = time.monotonic() + 12
            while not trace.exists() or trace.stat().st_size < 4096:
                assert proc.poll() is None and time.monotonic() < deadline
                time.sleep(.02)
            with trace.open('rb') as live:
                assert live.read(8) == b'MSCOPE01'
            print('OK file readable during capture', flush=True)
            Path(str(trace) + '.stop').touch()
        finally:
            proc.wait(timeout=30)
    assert proc.returncode == 0
    print(f'OK stopped writing without killing process: {len(records(trace, 64, 3)):,}', flush=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir=BUILD) as d:
        folder = Path(d)
        for width in (64, 32):
            for mode in ('a', 't'):
                probe_test(folder, width, mode)
            cap_test(folder, width)
        stop_test(folder)
        if not os.environ.get('MEMSCOPE_DIST'):
            probe_test(folder, 64, 't', debug=True)
