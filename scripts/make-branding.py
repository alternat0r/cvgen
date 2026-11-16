"""Builds the logo and favicon files the site uses from the original artwork.

    python scripts/make-branding.py [path/to/logo.jpg]

The original (default: logo.jpg in the project folder) is a wide wordmark with an icon on its left. This makes:

    public/brand/cvgen-logo.jpg        the wordmark, sized for the header (shown at about 36 px tall)
    public/brand/icon-512.png          the icon alone, as a square
    public/brand/icon-192.png          the same, for Android and "add to home screen"
    public/brand/apple-touch-icon.png  180 px, for iPhones and iPads
    public/favicon-32.png, favicon-16.png
    public/favicon.ico                 16, 32 and 48 px in one file, for browsers that ask for /favicon.ico

Needs Pillow (pip install pillow). Run it again whenever the artwork changes.
"""

import sys
from pathlib import Path

from PIL import Image, ImageChops

root = Path(__file__).resolve().parent.parent
source = Path(sys.argv[1]) if len(sys.argv) > 1 else root / 'logo.jpg'
out = root / 'public'
(out / 'brand').mkdir(parents=True, exist_ok=True)

art = Image.open(source).convert('RGB')
width, height = art.size

# --- The wordmark for the header: the artwork without its wide empty margins, so the lettering fills the badge
background = art.getpixel((8, 8))
ink = ImageChops.difference(art, Image.new('RGB', art.size, background)).convert('L').point(lambda value: 255 if value > 40 else 0)
left, top, right, bottom = ink.getbbox()
margin = int((bottom - top) * 0.14)
header = art.crop((max(0, left - margin), max(0, top - margin), min(width, right + margin), min(height, bottom + margin)))
header.thumbnail((480, 480), Image.LANCZOS)
header.save(out / 'brand' / 'cvgen-logo.jpg', quality=90, optimize=True, progressive=True)
print(f'Header logo is {header.width}x{header.height}.')

# --- The icon: the first shape from the left, found by looking for the empty gap before the lettering
difference = ink
columns = [difference.crop((x, 0, x + 1, height)).getbbox() is not None for x in range(width)]
start = columns.index(True)
end = start
gap = 0
for x in range(start, width):
    gap = 0 if columns[x] else gap + 1
    if columns[x]:
        end = x
    elif gap > 25:  # a clear gap: the icon is over and the lettering begins
        break
box = difference.crop((start, 0, end + 1, height)).getbbox()
if box is None:
    sys.exit('Could not find the icon in the artwork.')
x0, y0, x1, y1 = start + box[0], box[1], start + box[2], box[3]
side = int(max(x1 - x0, y1 - y0) * 1.22)  # a little breathing room round the icon
cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
square = Image.new('RGB', (side, side), background)
square.paste(art.crop((x0, y0, x1, y1)), (side // 2 - (x1 - x0) // 2, side // 2 - (y1 - y0) // 2))


def icon(size):
    return square.resize((size, size), Image.LANCZOS)


icon(512).save(out / 'brand' / 'icon-512.png', optimize=True)
icon(192).save(out / 'brand' / 'icon-192.png', optimize=True)
icon(180).save(out / 'brand' / 'apple-touch-icon.png', optimize=True)
icon(32).save(out / 'favicon-32.png', optimize=True)
icon(16).save(out / 'favicon-16.png', optimize=True)
icon(256).save(out / 'favicon.ico', format='ICO', sizes=[(16, 16), (32, 32), (48, 48)])

print(f'Header logo and favicons written from {source.name} ({width}x{height}).')
