"""Exercise named shared memory and live sampling on ordinary Windows EXEs."""
from contextlib import contextmanager
import mmap
import re
import statistics
import struct
import subprocess
import sys
import time
import uuid

from native_test import BUILD, LOG, command

LAYOUT = {1: (256, 1024), 8: (512, 512), 64: (1024, 64)}
DATA = 12288


@contextmanager
def run_stream(bits, rate, mode, *args, debug=False):
    name = 'Local\\MemScope-' + uuid.uuid4().hex
    app = BUILD / ('x64' if bits == 64 else 'x86') / 'probe.exe'
    cmd = command(bits, name, app, mode, *args, debug=debug)
    i = cmd.index(name) + 1
    cmd[i:i+3] = ['stream', str(rate)]
    with mmap.mmap(-1, DATA + 256 * 24576, tagname=name) as ring, LOG.open('ab') as log:
        struct.pack_into('<I', ring, 156, 1)
        with subprocess.Popen(cmd, stderr=log, stdout=subprocess.PIPE,
                              creationflags=subprocess.CREATE_NO_WINDOW) as proc:
            try:
                yield ring, proc
            finally:
                if proc.poll() is None:
                    proc.kill()
            assert proc.returncode == 0 and ring[:8] == b'MSCOPE01', (
                proc.returncode, LOG.read_text(encoding='utf8', errors='replace')[-1500:])
            assert struct.unpack_from('<I', ring, 16)[0] == bits
            assert struct.unpack_from('<I', ring, 56)[0] == 0
            assert struct.unpack_from('<I', ring, 152)[0] == rate


def check(ring, rate, status):
    slots, batch = LAYOUT[rate]
    assert struct.unpack_from('<I', ring, 28)[0] == status
    base, end = struct.unpack_from('<QQ', ring, 32)
    seq, raw, samples = struct.unpack_from('<IQQ', ring, 132)
    assert 0 < raw <= samples * rate < raw + 8 * rate
    retain = []
    for k in range(max(1, seq-slots+1), seq+1):
        j = (k-1) % slots
        n = struct.unpack_from('<I', ring, 1024 + 4*j)[0]
        assert 0 < n <= batch
        assert struct.unpack_from('<I', ring, 5120 + 4*j)[0] == k
        start = DATA + 24*batch*j
        retain.extend(struct.iter_unpack('<QQII', ring[start:start+24*n]))
    assert all(base <= pc < end and tid and 0 < flags & 0xffffff <= 65536
               for addr, pc, flags, tid in retain)
    assert (len(retain) == samples if seq <= slots else len(retain) < samples)
    print(f'  1/{rate} · {raw:,} attempts, {samples:,} sampled in {seq} slots, '
          f'{len(retain):,} retained', flush=True)
    return retain


def wrap(bits, rate):
    # Execute enough real, single-threaded copies for over two laps. Only
    # the last slot may be partial, so we know the exact retained length.
    slots, batch = LAYOUT[rate]
    repeats = (slots * batch * rate * 2) // 10000 + 15
    with run_stream(bits, rate, 'b', str(repeats)) as (ring, proc):
        assert proc.wait(timeout=45) == 0
        retained = check(ring, rate, 1)
        seq, raw, samples = struct.unpack_from('<IQQ', ring, 132)
        assert seq > 2 * slots and seq == (samples + batch - 1) // batch
        assert samples == (raw + rate - 1) // rate
        assert len(retained) == samples - (seq - slots) * batch
        assert not any(ring[1024 + 4*slots:5120])
        assert not any(ring[5120 + 4*slots:DATA])
        assert not any(ring[DATA + 24*slots*batch:])


def probe(bits, rate, debug=False):
    with run_stream(bits, rate, 't', debug=debug) as (ring, proc):
        output = proc.communicate(timeout=45)[0].decode()
        assert 'n=5003' in output, LOG.read_text(encoding='utf8', errors='replace')[-1500:]
        assert proc.returncode == 0
        if ring[:8] != b'MSCOPE01':
            raise AssertionError(LOG.read_text(encoding='utf8', errors='replace')[-1500:])
        events = check(ring, rate, 1)
        a, b, src, dst = [int(v, 16) for v in re.findall('(?:a|b|src|dst)=([0-9a-fA-F]+)', output)]
        cols = []
        for start, width, write in [(a, 4, 1), (a, 4, 0), (b, 4, 1), (src, 1, 0), (dst, 1, 1)]:
            length = 5003 if width == 4 else 517
            cols.append([addr-start for addr, pc, flags, tid in events
                         if start <= addr < start + width*length and
                         flags & 0x80ffffff == (write << 31) | width])
        if rate == 1:
            full = list(range(0, 5003*4, 4))
            pair = full + full[3:]
            # The tail of the main thread may follow a worker-thread batch.
            assert cols[0] == full and sorted(cols[1]) == sorted(cols[2]) == sorted(pair)
            assert cols[3] == cols[4] == list(range(517))
        else:
            # Jitter must not constantly pick the same half of the read/write pairs.
            assert min(map(len, cols[:3])) > 20


def stop(bits):
    with run_stream(bits, 8, 's', '12') as (ring, proc):
        deadline = time.monotonic() + 20
        while struct.unpack_from('<I', ring, 132)[0] == 0:
            assert proc.poll() is None and time.monotonic() < deadline
            time.sleep(.01)
        struct.pack_into('<I', ring, 128, 1)
        assert proc.wait(timeout=30) == 0
        check(ring, 8, 3)


def heartbeat_timeout():
    # Leave the initial beat unchanged for more than 15 seconds. Sampling
    # must stop while our underlying slow test program still runs normally.
    with run_stream(64, 64, 's', '155') as (ring, proc):
        deadline = time.monotonic() + 45
        while struct.unpack_from('<I', ring, 28)[0] != 3:
            assert proc.poll() is None and time.monotonic() < deadline
            time.sleep(.05)
        snapshot = ring[:]
        assert proc.wait(timeout=20) == 0
        assert snapshot == ring[:]
        check(ring, 64, 3)


def throughput():
    """Measure producer-only steady state, excluding startup and teardown.

    A passive observer reads the count once every few ms. Total attempts
    include those not emitted. No UI, rendering or replay work is included.
    """
    runs = {1: [], 8: [], 64: []}
    for _ in range(3):
        for rate in runs:
            with run_stream(64, rate, 'b', '6500') as (ring, proc):
                start = last = None
                deadline = time.monotonic() + 45
                while proc.poll() is None:
                    raw = struct.unpack_from('<Q', ring, 136)[0]
                    stamp = time.perf_counter()
                    if raw > 1_000_000 and (last is None or raw != last[0]):
                        last = raw, stamp
                        if start is None:
                            start = last
                    assert time.monotonic() < deadline
                    time.sleep(.003)
                assert start is not None and last[0] > 60_000_000
                speed = (last[0] - start[0]) / (last[1] - start[1]) / 1e6
                print(f'1/{rate} · {speed:.2f} M attempts/s', flush=True)
                runs[rate].append(speed)
    for rate, values in runs.items():
        print(f'1/{rate} · median {statistics.median(values):.2f} M attempts/s')


if __name__ == '__main__':
    if '--bench' in sys.argv:
        throughput()
        sys.exit()
    if '--orphan' in sys.argv:
        heartbeat_timeout()
        sys.exit()
    for bits in (64, 32):
        print(f'Testing {bits}-bit stream', flush=True)
        for rate in LAYOUT:
            probe(bits, rate)
            wrap(bits, rate)
        stop(bits)
        if '--debug' in sys.argv:
            probe(bits, 1, debug=True)
