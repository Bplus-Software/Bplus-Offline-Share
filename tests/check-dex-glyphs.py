#!/usr/bin/env python3
"""Check the APK's DEX literals, not just fonts or source encoding."""
import struct
import sys
from zipfile import ZipFile


def strings(dex):
    assert dex.startswith(b'dex\n'), 'Not a DEX file'
    count, table = struct.unpack_from('<II', dex, 56)
    for (start,) in struct.iter_unpack('<I', dex[table:table + count * 4]):
        while dex[start] & 128:  # skip leading UTF-16 length (ULEB128)
            start += 1
        start += 1
        end = dex.index(0, start)
        # DEX stores supplementary characters as UTF-16 surrogate pairs and
        # represents an embedded NUL as C0 80 (modified UTF-8).
        yield (dex[start:end].replace(b'\xc0\x80', b'\0')
               .decode('utf-8', 'surrogatepass').encode('utf-16-le', 'surrogatepass')
               .decode('utf-16-le'))


with ZipFile(sys.argv[1]) as apk:
    values = set(strings(apk.read('classes.dex')))
expected = ('\u2039', '\u22ee', '\uff0b', '\u263a', '\u25cf ', '\u2713\u2713 ', '\U0001f399', ' \u00b7 ')
missing = set(expected) - values
for value in expected:
    print(ascii(value), 'present' if value in values else 'MISSING')
replacements = sum('\ufffd' in value for value in values)
print('DEX literals containing U+FFFD:', replacements)
if missing or replacements:
    sys.exit('Glyph regression: verify Java compilation uses -encoding UTF-8')
