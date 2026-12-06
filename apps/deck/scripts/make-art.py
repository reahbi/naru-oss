"""naru deck (M15, deck.md §5, §6.2): cut the landscape into whole-subject crops.

Keys get five square crops (each holds one whole subject, never a cut figure);
the idle strip gets four panels, the joined strip one whole scene, and the joined idle strip
four 8:1 paintings from apps/deck/art (one every two hours). Writes plugin assets/art.json with JPEG data URIs,
plain (hanji) and inverted (ink, night) versions. Run: python3 scripts/make-art.py <landscape.webp>
"""
import base64, io, json, os, sys
from PIL import Image, ImageOps

src = Image.open(sys.argv[1])
paper = (236, 220, 176)  # the deck's hanji paper (render.js HANJI.bg #ecdcb0)
im = Image.new('RGB', src.size, paper)
im.paste(src, mask=src.split()[-1] if src.mode == 'RGBA' else None)
KEYS = {'boat': (1180, 700, 380), 'pine': (1020, 420, 360), 'peak': (1360, 120, 520), 'far': (760, 300, 380), 'rock': (1480, 600, 420)}
# The joined strip (800x100): the whole scene — pine, cliff, boatman — at the right end.
SCENE = (1080, 450, 968, 540)
PANELS = [(700, 300, 450, 286), (980, 400, 450, 286), (1150, 760, 450, 286), (1380, 150, 560, 356)]

def uri(img):
    buf = io.BytesIO(); img.save(buf, 'JPEG', quality=78, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()

def ink(img):
    inv = ImageOps.invert(img)
    return Image.blend(inv, Image.new('RGB', inv.size, (13, 12, 10)), 0.35)

out = {'keys': {}, 'keysInk': {}, 'panels': [], 'panelsInk': []}
for name, (x, y, c) in KEYS.items():
    tile = im.crop((x, y, x + c, y + c)).resize((112, 112), Image.LANCZOS)
    out['keys'][name] = uri(tile); out['keysInk'][name] = uri(ink(tile))
for (x, y, w, h) in PANELS:
    panel = im.crop((x, y, x + w, y + h)).resize((176, 112), Image.LANCZOS)
    out['panels'].append(uri(panel)); out['panelsInk'].append(uri(ink(panel)))
x, y, w, h = SCENE
scene = im.crop((x, y, x + w, y + h)).resize((360, 200), Image.LANCZOS)
out['scene'] = uri(scene); out['sceneInk'] = uri(ink(scene))
# The idle strip (§6.2): four 8:1 paintings in the landscape's brush (Gemini, apps/deck/art), turned every two hours.
art = os.path.join(os.path.dirname(__file__), '..', 'art')
out['strip'] = [uri(Image.open(os.path.join(art, f)).convert('RGB').resize((800, 100), Image.LANCZOS))
                for f in sorted(os.listdir(art)) if f.startswith('strip-') and f.endswith('.jpg')]
dst = os.path.join(os.path.dirname(__file__), '..', 'plugin', 'com.naru.deck.sdPlugin', 'assets', 'art.json')
with open(dst, 'w') as f:
    json.dump(out, f)
print('art.json', os.path.getsize(dst), 'bytes')
