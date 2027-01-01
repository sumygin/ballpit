# Writes fonts/Digits.ttf: Pixelify Sans draws 2, 3 and 5 too much like 8 and S at small sizes,
# so the numbers come from this 5x7 set instead. Run: python3 scripts/make-digits.py
import struct
from pathlib import Path

DIGITS = [
    '01110 10001 10011 10101 11001 10001 01110', '00100 01100 00100 00100 00100 00100 01110',
    '01110 10001 00001 00110 01000 10000 11111', '11110 00001 00001 01110 00001 00001 11110',
    '00010 00110 01010 10010 11111 00010 00010', '11111 10000 11110 00001 00001 10001 01110',
    '00110 01000 10000 11110 10001 10001 01110', '11111 00001 00010 00100 01000 01000 01000',
    '01110 10001 10001 01110 10001 10001 01110', '01110 10001 10001 01111 00001 00010 01100',
]
PX, ADVANCE = 100, 600

def glyph(rows):
    boxes = []  # one rectangle for each run of lit pixels in a row
    for r, row in enumerate(rows.split()):
        x = 0
        while x < 5:
            if row[x] == '0':
                x += 1
                continue
            end = x
            while end < 5 and row[end] == '1':
                end += 1
            boxes.append((x * PX + 50, (6 - r) * PX, end * PX + 50, (7 - r) * PX))
            x = end
    pts = [p for x0, y0, x1, y1 in boxes for p in ((x0, y0), (x0, y1), (x1, y1), (x1, y0))]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    data = struct.pack('>hhhhh', len(boxes), min(xs), min(ys), max(xs), max(ys))
    data += b''.join(struct.pack('>H', i * 4 + 3) for i in range(len(boxes)))
    data += struct.pack('>H', 0) + bytes([1]) * len(pts)
    last = 0
    for axis in (0, 1):
        last = 0
        for p in pts:
            data += struct.pack('>h', p[axis] - last)
            last = p[axis]
    return data + b'\0' * (-len(data) % 4), min(xs), len(pts), len(boxes)

made = [glyph(d) for d in DIGITS]
glyphs = [b''] + [m[0] for m in made]  # glyph 0 is the empty "missing" one
count = len(glyphs)
loca, at = [0], 0
for g in glyphs:
    at += len(g)
    loca.append(at)
lsb = [0] + [m[1] for m in made]
points, contours = max(m[2] for m in made), max(m[3] for m in made)

sub = struct.pack('>HHHHHHH', 4, 32, 0, 4, 4, 1, 0)
sub += struct.pack('>HHHHHhhHH', 0x39, 0xFFFF, 0, 0x30, 0xFFFF, 1 - 0x30, 1, 0, 0)
names = [(1, 'Ballpit Digits'), (2, 'Regular'), (4, 'Ballpit Digits'), (6, 'BallpitDigits')]
strings, records = b'', b''
for nid, text in names:
    raw = text.encode('utf-16-be')
    records += struct.pack('>HHHHHH', 3, 1, 0x409, nid, len(raw), len(strings))
    strings += raw

tables = {
    'OS/2': struct.pack('>HhHHHhhhhhhhhhhh10sLLLL4sHHHhhhHH', 0, ADVANCE, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0,
                        bytes(10), 1, 0, 0, 0, b'NONE', 0x40, 0x30, 0x39, 800, -200, 0, 800, 200),
    'cmap': struct.pack('>HHHHL', 0, 1, 3, 1, 12) + sub,
    'glyf': b''.join(glyphs),
    'head': struct.pack('>LLLLHHqqhhhhHHhhh', 0x10000, 0x10000, 0, 0x5F0F3CF5, 3, 1000, 0, 0, 0, 0, 550, 700, 0, 8, 2, 1, 0),
    'hhea': struct.pack('>LhhhHhhhhhhhhhhhH', 0x10000, 800, -200, 0, ADVANCE, 0, 0, 550, 1, 0, 0, 0, 0, 0, 0, 0, count),
    'hmtx': b''.join(struct.pack('>Hh', ADVANCE, x) for x in lsb),
    'loca': b''.join(struct.pack('>L', o) for o in loca),
    'maxp': struct.pack('>LHHHHHHHHHHHHHH', 0x10000, count, points, contours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
    'name': struct.pack('>HHH', 0, len(names), 6 + len(records)) + records + strings,
    'post': struct.pack('>LLhhLLLLL', 0x30000, 0, -100, 50, 0, 0, 0, 0, 0),
}
checksum = lambda b: sum(struct.unpack(f'>{(len(b) + 3) // 4}L', b + b'\0' * (-len(b) % 4))) & 0xFFFFFFFF
n = len(tables)
head = struct.pack('>LHHHH', 0x10000, n, 128, 3, n * 16 - 128)
offset, directory, body = 12 + n * 16, b'', b''
for tag, data in sorted(tables.items()):
    directory += struct.pack('>4sLLL', tag.encode(), checksum(data), offset + len(body), len(data))
    body += data + b'\0' * (-len(data) % 4)
Path(__file__).resolve().parent.parent.joinpath('fonts/Digits.ttf').write_bytes(head + directory + body)
