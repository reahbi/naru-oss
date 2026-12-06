// naru (docs/specs/theming.md §5.2, P2): the part of fontkit 2 the seal mark uses (no @types/fontkit).
declare module 'fontkit' {
  export interface Glyph {
    id: number;
    name?: string;
    path: { toSVG(): string };
    bbox: { minX: number; minY: number; maxX: number; maxY: number };
  }
  export interface Font {
    postscriptName: string;
    unitsPerEm: number;
    numGlyphs: number;
    variationAxes: Record<string, { name: string; min: number; default: number; max: number }>;
    glyphForCodePoint(codePoint: number): Glyph;
    hasGlyphForCodePoint(codePoint: number): boolean;
    getVariation(settings: Record<string, number>): Font;
  }
  export function openSync(filename: string, postscriptName?: string): Font;
  export function create(buffer: Buffer, postscriptName?: string): Font;
}
