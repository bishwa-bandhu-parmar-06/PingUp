"""
Generates PingUp's alternative Android launcher icons from assets/app-icons/icons.json:
  assets/app-icons/<id>-foreground.png  (adaptive foreground, 432 px: the glyph recoloured)
  assets/app-icons/<id>-background.png  (adaptive background, 432 px: diagonal gradient)
  assets/app-icons/<id>-legacy.png      (192 px square icon for Android 7 and older)
The glyph comes from assets/android-icon-foreground.png (white bubble + arrow, pink dot).
Run:  python scripts/gen-app-icons.py      (needs Pillow). plugins/withAppIcons.js copies them in.
"""
import json, os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(ROOT, 'assets')
OUT = os.path.join(A, 'app-icons')
SIZE = 432

def rgb(h):
    h = h.lstrip('#'); return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

def gradient(c1, c2, size):
    a, b = rgb(c1), rgb(c2)
    im = Image.new('RGB', (size, size))
    px = im.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    return im

glyph = Image.open(os.path.join(A, 'android-icon-foreground.png')).convert('RGBA').resize((SIZE, SIZE), Image.LANCZOS)

def recolor(fg, dot):
    f, d = rgb(fg), rgb(dot)
    out = Image.new('RGBA', glyph.size)
    src, dst = glyph.load(), out.load()
    for y in range(SIZE):
        for x in range(SIZE):
            r, g, b, al = src[x, y]
            if al == 0:
                continue
            # the pink dot is the only non-white part (G and B well below R)
            c = d if (r - g) > 18 else f
            dst[x, y] = (*c, al)
    return out

icons = json.load(open(os.path.join(OUT, 'icons.json'), encoding='utf-8'))
for ic in icons:
    bg = gradient(ic['bg'][0], ic['bg'][1], SIZE)
    fg = recolor(ic['fg'], ic['dot'])
    bg.save(os.path.join(OUT, f"{ic['id']}-background.png"), optimize=True)
    fg.save(os.path.join(OUT, f"{ic['id']}-foreground.png"), optimize=True)
    # legacy: the adaptive safe zone is the middle 66%, so crop 18% off each side before scaling
    full = bg.convert('RGBA'); full.alpha_composite(fg)
    m = round(SIZE * 0.18)
    full.crop((m, m, SIZE - m, SIZE - m)).resize((192, 192), Image.LANCZOS).save(os.path.join(OUT, f"{ic['id']}-legacy.png"), optimize=True)
    print('ok', ic['id'])
