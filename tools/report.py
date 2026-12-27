"""Create a self-contained, symbolized local replay from a MemScope recording.

Use the unchanged, trusted EXE from the capture and its adjacent PDB. The
symbol session reads files locally. It never opens a target process.
"""
import argparse
import base64
from collections import Counter
import ctypes as c
import gzip
import json
import os
from pathlib import Path
import re
import struct

ROOT = Path(__file__).resolve().parents[1]
P, U, Q, B, T, W = c.c_void_p, c.c_uint32, c.c_uint64, c.c_int, c.c_wchar, c.c_wchar_p
ptr = c.POINTER


# SYMBOL_INFOW, IMAGEHLP_LINEW64 and IMAGEHLP_MODULEW64 from the Windows SDK.
class Info(c.Structure):
    _fields_ = [
        ('size', U), ('type', U), ('reserved', Q*2), ('index', U), ('length', U),
        ('base', Q), ('flags', U), ('value', Q), ('address', Q), ('reg', U), ('scope', U),
        ('tag', U), ('n', U), ('cap', U), ('name', T*1)
    ]


class Line(c.Structure):
    _fields_ = [('size', U), ('key', P), ('number', U), ('name', W), ('address', Q)]


class Module(c.Structure):
    _fields_ = [
        ('size', U), ('base', Q), ('image_size', U), ('timestamp', U), ('checksum', U),
        ('symbols', U), ('kind', U), ('module', T*32), ('image', T*256), ('loaded', T*256),
        ('pdb', T*256), ('cv', U), ('cvdata', T*780), ('sig', U), ('guid', U*4),
        ('age', U), ('mismatch', B), ('dbg_mismatch', B), ('lines', B), ('flags', U*6)
    ]


def symbols(exe, base, end, pcs):
    lib = c.WinDLL(str(Path(os.environ['WINDIR']) / 'System32/dbghelp.dll'), use_last_error=True)

    def func(name, out, *args):
        fn = getattr(lib, name)
        fn.argtypes = args
        fn.restype = out
        return fn

    init = func('SymInitializeW', B, P, W, B)
    load = func('SymLoadModuleExW', Q, P, P, W, W, Q, U, P, U)
    find = func('SymFromAddrW', B, P, Q, ptr(Q), ptr(Info))
    lookup = func('SymGetLineFromAddrW64', B, P, Q, ptr(U), ptr(Line))
    cleanup = func('SymCleanup', B, P)
    details = func('SymGetModuleInfoW64', B, P, Q, ptr(Module))
    # Undecorate names, require matching symbols, load lines, suppress prompts,
    # ignore symbol path environment variables and disable automatic servers.
    func('SymSetOptions', U, U)(2 | 16 | 0x200 | 0x400 | 0x1000 | 0x80000 | 0x02000000 | 0x40000000)
    session = P(id(lib))
    if not init(session, str(exe.parent), False):
        raise c.WinError(c.get_last_error())
    try:
        if load(session, None, str(exe), None, base, 0, None, 0) != base:
            raise c.WinError(c.get_last_error())
        m = Module()
        m.size = c.sizeof(m)
        if not details(session, base, c.byref(m)):
            raise c.WinError(c.get_last_error())
        if (m.kind != 3 or m.mismatch or m.image_size != end-base or not m.pdb or
                not Path(m.pdb).samefile(exe.with_suffix('.pdb'))):
            raise ValueError('模块大小或 PDB 不匹配。请选择采集时的原版 EXE 和同目录的配套 PDB。')
        buf = c.create_string_buffer(c.sizeof(Info) + 2*4096)
        p = c.cast(buf, ptr(Info))
        p.contents.size = c.sizeof(Info)
        p.contents.cap = 4096
        for pc in sorted(pcs):
            if not find(session, pc, c.byref(Q()), p):
                yield pc, 0, '未解析指令', '', 0
                continue
            sym = p.contents
            if sym.tag not in (5, 27) or (sym.length and pc >= sym.address + sym.length):
                yield pc, 0, '未解析指令', '', 0
                continue
            name = c.wstring_at(c.addressof(buf) + Info.name.offset, sym.n)
            line = Line()
            line.size = c.sizeof(line)
            file, number = '', 0
            if lookup(session, pc, c.byref(U()), c.byref(line)):
                file, number = Path(line.name).name, line.number
            yield pc, sym.address, name, file, number
    finally:
        cleanup(session)


def group_symbols(resolved, reads, writes, labels):
    groups = {}
    for pc, start, name, file, number in resolved:
        if start not in groups:
            # Display short template names, but keep different compiled specializations
            # separate by grouping on the actual symbol start.
            while re.search(r'<[^<>]*>', name):
                name = re.sub(r'<[^<>]*>', '', name)
            short = name.rsplit('::', 1)[-1]
            annotation = labels.get(name, {})
            groups[start] = dict(name=name, start=start, short=annotation.get('short', short),
                                 label=annotation.get('label', short), hint=annotation.get('hint', ''),
                                 instructions=[], reads=0, writes=0)
        g = groups[start]
        g['instructions'].append([pc, file, number])
        g['reads'] += reads[pc]
        g['writes'] += writes[pc]
    return sorted(groups.values(), key=lambda g: -(g['reads']+g['writes']))


def inspect(raw, exe):
    if len(raw) < 152 or raw[:8] != b'MSCOPE01' or (len(raw)-128) % 24:
        raise ValueError('不是完整的 MemScope 记录。')
    header, stride, bits, libs, _, state, base, end, limit, skip, _, manual = struct.unpack_from('<6I2Q4I', raw, 8)
    n = (len(raw)-128) // 24
    if (header != 128 or stride != 24 or state not in (1, 2, 3) or libs or bits not in (32, 64)
            or not 0 < base < end <= 2**min(53, bits) or not n <= limit <= 10_000_000
            or skip > 1_000_000_000 or manual > 1):
        raise ValueError('请选择已完成、仅采集主程序指令的记录。')
    name = raw[64:128].partition(b'\0')[0].decode('utf8', 'replace')
    if name.casefold() != exe.name.casefold():
        raise ValueError('程序名与记录不一致。')
    reads, writes = Counter(), Counter()
    threads, sites = set(), set()
    upper = 2**min(53, bits)
    for addr, pc, flags, tid in struct.iter_unpack('<QQII', memoryview(raw)[128:]):
        if not base <= pc < end:
            raise ValueError('记录包含主程序之外的指令。')
        width = flags & 0xffffff
        if not 1 <= width <= 65536 or flags & 0x3f000000 or addr + width > upper:
            raise ValueError('记录中的访问地址、标记或长度无效。')
        threads.add(tid)
        sites.add(pc)
        if len(threads) > 65536 or len(sites) > 100000:
            raise ValueError('线程或指令位置过多，请缩短采集。')
        (writes if flags >> 31 else reads)[pc] += 1
    return base, end, reads, writes


def create_report(trace, exe, template, output, notes):
    if trace.stat().st_size > 240000128:
        raise ValueError('单份记录最多支持 1,000 万条事件。')
    if output.suffix.lower() != '.html' or output.resolve() == template.resolve():
        raise ValueError('请为报告指定独立的 HTML 文件。')
    if not exe.with_suffix('.pdb').is_file() or str(exe).startswith('\\\\'):
        raise ValueError('需要本地 EXE 和同目录的同名 PDB。')
    raw = trace.read_bytes()
    base, end, reads, writes = inspect(raw, exe)
    pcs = reads.keys() | writes.keys()
    resolved = symbols(exe, base, end, pcs)
    groups = group_symbols(resolved, reads, writes, notes.get('labels', {}))
    n = (len(raw)-128) // 24
    report = dict(title=notes.get('title', exe.name), fileName=trace.name, count=n, groups=groups,
                  description=notes.get('description', f'{exe.name} 主模块的 {n:,} 次访存，按本地调试符号分组。'),
                  payload=base64.b64encode(gzip.compress(raw, compresslevel=5, mtime=0)).decode())
    if 'spot' in notes:
        spot = notes['spot'].copy()
        pc = base + int(spot.pop('rva'), 0)
        if not 1 <= spot['position'] <= reads[pc]+writes[pc]:
            raise ValueError('指定的观察位置在这份记录中不存在。')
        report['spot'] = dict(spot, pc=pc)
    text = template.read_text(encoding='utf8')
    if 'function showFunctions(' not in text or 'id="reportData"' in text or text.count('<body>') != 1:
        raise ValueError('请先生成支持函数回放的独立查看器。')
    # Non-executable data. Never put symbol names or file names into script source.
    data = json.dumps(report, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    embedded = '<body>\n<script type="application/json" id="reportData">' + data + '</script>'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(text.replace('<body>', embedded, 1), encoding='utf8', newline='\n')
    print(f'{output} · {n:,} 次访问 · {len(pcs):,} 个指令地址 · {len(groups):,} 组')
    for g in groups[:5]:
        print(g['name'], g['reads'], g['writes'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('trace', type=Path)
    parser.add_argument('image', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--notes', type=Path, help='Optional local annotations in JSON')
    parser.add_argument('--viewer', type=Path, default=ROOT/'dist/MemScope-Viewer.html')
    args = parser.parse_args()
    notes = json.loads(args.notes.read_text(encoding='utf8')) if args.notes else {}
    create_report(args.trace, args.image.resolve(strict=True), args.viewer, args.output, notes)
