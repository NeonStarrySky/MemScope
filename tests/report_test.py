"""Run with python -B tests/report_test.py. No user trace or PDB required."""
import base64
import gzip
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import report


BASE = 0x7ff800000000
IMAGE = Path('demo.exe')


def recording():
    raw = bytearray(128)
    struct.pack_into('<8s6I2QI', raw, 0, b'MSCOPE01', 128, 24, 64, 0, 42, 2, BASE, BASE+4096, 4)
    raw[64:72] = b'Demo.exe'
    for pos, (pc, flags) in enumerate([(16, 4), (24, 0x80000008), (16, 4), (36, 0x40000004)]):
        raw.extend(struct.pack('<QQII', 0x10000+pos*16, BASE+pc, flags, 7))
    return raw


class ReportTest(unittest.TestCase):
    def test_invalid_traces_never_enter_symbol_lookup(self):
        for offset, fmt, value in [(20, 'I', 1), (28, 'I', 0), (28, 'I', 4), (48, 'I', 3),
                                   (60, 'I', 2), (128, 'Q', 2**53-1), (136, 'Q', BASE+4096),
                                   (144, 'I', 0), (144, 'I', 65537), (144, 'I', 0x01000004)]:
            with self.subTest(offset=offset, value=value):
                raw = recording()
                struct.pack_into('<'+fmt, raw, offset, value)
                with self.assertRaises(ValueError):
                    report.inspect(raw, IMAGE)
        with self.assertRaises(ValueError):
            report.inspect(recording()[:-1], IMAGE)
        with self.assertRaises(ValueError):
            report.inspect(recording(), Path('other.exe'))

    def test_export_preserves_bytes_and_groups_by_symbol_address(self):
        resolved = [(BASE+16, BASE+16, 'app::step<float>', 'demo.cpp', 2),
                    (BASE+24, BASE+16, 'app::step<float>', 'demo.cpp', 3),
                    (BASE+36, BASE+32, 'app::step<int>', 'demo.cpp', 4)]
        notes = {'title': '示例</script>', 'spot': {'rva': '0x10', 'position': 2, 'label': '定位', 'hint': ''}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(report, 'symbols', return_value=resolved):
            root = Path(tmp)
            exe, trace = root/IMAGE, root/'sample.mtrace'
            exe.touch()
            exe.with_suffix('.pdb').touch()
            trace.write_bytes(recording())
            template, out = root/'viewer.html', root/'replay.html'
            template.write_text('<body><script>function showFunctions(){}</script></body>', encoding='utf8')
            report.create_report(trace, exe, template, out, notes)
            html = out.read_text(encoding='utf8')
            data = json.loads(html.split('id="reportData">')[1].split('</script>')[0])
            self.assertEqual(data['title'], notes['title'])
            self.assertEqual(data['spot']['pc'], BASE+16)
            self.assertEqual(gzip.decompress(base64.b64decode(data['payload'])), recording())
            self.assertEqual([(g['reads'], g['writes']) for g in data['groups']], [(2, 1), (1, 0)])
            self.assertEqual(data['groups'][0]['instructions'][1], [BASE+24, 'demo.cpp', 3])
            notes['spot']['position'] = 3
            with self.assertRaises(ValueError):
                report.create_report(trace, exe, template, out, notes)
            self.assertEqual(out.read_text(encoding='utf8'), html)


if __name__ == '__main__':
    unittest.main()
