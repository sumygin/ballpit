# Draws the pixel icon everywhere it is used: the website, the iPhone app icon and the launch screens.
# Run: python3 scripts/make-icon.py
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'ios/App/App/Assets.xcassets'
RED, ORANGE, WHITE = (224, 51, 51), (248, 137, 7), (255, 255, 255)

def cell(x, y):
    """The colour of one block of a ring 18 blocks across, or None outside it and in its hole."""
    far = ((x - 8.5) ** 2 + (y - 8.5) ** 2) ** 0.5
    if far > 9.1 or far <= 5.2:
        return None
    return RED if far > 7.1 else ORANGE

def png(path, size, block, background=None, hole=None):
    """A square image with the ring in the middle. No background means a see-through one."""
    alpha = background is None
    clear = bytes(4) if alpha else bytes(background)
    paint = lambda c: bytes(c) + (b'\xff' if alpha else b'')
    inside = clear if hole is None else paint(hole)
    start = (size - 18 * block) // 2
    plain = b'\0' + clear * size
    rows = [plain] * size
    for gy in range(18):
        line = b''
        for gx in range(18):
            c = cell(gx, gy)
            hollow = c is None and (gx - 8.5) ** 2 + (gy - 8.5) ** 2 < 36
            line += (paint(c) if c else inside if hollow else clear) * block
        row = b'\0' + clear * start + line + clear * (size - start - 18 * block)
        rows[start + gy * block:start + (gy + 1) * block] = [row] * block
    chunk = lambda tag, data: struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    head = struct.pack('>IIBBBBB', size, size, 8, 6 if alpha else 2, 0, 0, 0)
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', head) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b''))

png(ROOT / 'ballpit_icon.png', 2000, 100)  # 20 blocks: the ring and one block of space round it
png(ASSETS / 'AppIcon.appiconset/AppIcon-512@2x.png', 1024, 45, background=WHITE)
png(ASSETS / 'Splash.imageset/dark.png', 2732, 12, background=(19, 19, 19))
png(ASSETS / 'Splash.imageset/light.png', 2732, 12, background=(246, 244, 239))
