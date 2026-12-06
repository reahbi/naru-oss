"""naru (2026-12-02): the font picker's previews — each catalog font's name drawn in that
font, as an SVG of outlines (a picture of the letters, not a copy of the font), so the
picker shows every font's look before it is downloaded.

    python3 -I scripts/font-previews.py <folder with <id>.ttf for each catalog font>

Writes public/fonts/preview/<id>.svg. Run again when the catalog gets a font.
"""
import json
import os
import re
import sys

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, '..', 'shared', 'fontCatalog.ts')
OUT = os.path.join(HERE, '..', 'public', 'fonts', 'preview')


def catalog():
    text = open(CATALOG, encoding='utf8').read()
    for match in re.finditer(r"\{ id: '([a-z0-9-]+)', name: \{ ko: '([^']+)'.*?source: (g\(|\{ kind: 'builtin')", text):
        if match.group(3) == 'g(':
            yield match.group(1), match.group(2)


def draw(font_path, text):
    font = TTFont(font_path)
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    upm = font['head'].unitsPerEm
    ascent = font['hhea'].ascent
    descent = font['hhea'].descent
    x = 0
    paths = []
    low, high = 0, 0
    for char in text:
        name = cmap.get(ord(char))
        if name is None:
            x += upm // 3
            continue
        pen = SVGPathPen(glyphs)
        glyphs[name].draw(TransformPen(pen, (1, 0, 0, -1, x, ascent)))
        bounds = BoundsPen(glyphs)
        glyphs[name].draw(bounds)
        if bounds.bounds:
            low, high = min(low, bounds.bounds[1]), max(high, bounds.bounds[3])
        commands = pen.getCommands()
        if commands:
            paths.append(commands)
        x += glyphs[name].width
    # The letters' own height (not the font's line box), so every name shows at one size in the list.
    pad = round((high - low) * 0.06)
    top = ascent - high - pad
    height = high - low + 2 * pad
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {top} {x} {height}"><path d="{" ".join(paths)}"/></svg>\n'


def main():
    source = sys.argv[1]
    os.makedirs(OUT, exist_ok=True)
    made = {}
    for font_id, name in catalog():
        path = os.path.join(source, f'{font_id}.ttf')
        svg = draw(path, name)
        with open(os.path.join(OUT, f'{font_id}.svg'), 'w', encoding='utf8') as file:
            file.write(svg)
        made[font_id] = len(svg)
    print(json.dumps(made, ensure_ascii=False))


if __name__ == '__main__':
    main()
