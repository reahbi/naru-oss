/**
 * naru (2026-12-01; requirement: fonts can be customised, more free fonts are included, and one is downloaded when needed):
 * the fonts a user can pick for the body, headings and the brush lettering.
 *
 * Two are in the app already (Pretendard, 조선궁서체 subset). The others are free
 * Korean fonts (SIL Open Font License 1.1) from the Google Fonts repository, pinned
 * to one commit so a file never changes under us. A computer downloads one the
 * first time it is picked or asked for (a Korean font is 1–10 MB, too much to ship
 * them all), keeps it with its licence, and serves it to its own pages.
 */

export type FontRole = 'body' | 'heading' | 'brush';
export type FontFile = { weight: number; file: string; bytes: number };
export type CatalogFont = {
  id: string;
  name: { ko: string; en: string };
  /** What it suits: body text only gets fonts that stay readable for long text. */
  roles: FontRole[];
  /** CSS fallback after the font. */
  fallback: 'sans-serif' | 'serif' | 'cursive' | 'monospace';
  /** In the app (public/fonts) or downloaded from the pinned Google Fonts commit. */
  source: { kind: 'builtin'; family: string } | { kind: 'google'; dir: string; files: FontFile[] };
  /** Locales where this font is recommended first (extensible; omitted means neutral/all). */
  preferredLocales?: readonly string[];
  /** A short line in the font itself for the picker. */
  sample?: string;
  /**
   * How much bigger to draw it so it reads as large as the others (2026-12-02: 동글's Hangul
   * is 0.57 em tall against Noto Sans KR's 0.85, so at the same size it looked tiny). Measured
   * from the glyph outlines (scripts/font-previews.py's fonts); only fonts 15% or more off.
   */
  size?: number;
};

export const GOOGLE_FONTS_COMMIT = '3be84ecb1cb6f259e6766badc72d86fcb28f5232';
export const fontFileUrl = (dir: string, file: string) => `https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/${dir}/${encodeURIComponent(file)}`;

const g = (dir: string, files: [number, string, number][]) => ({ kind: 'google' as const, dir, files: files.map(([weight, file, bytes]) => ({ weight, file, bytes })) });

export const FONT_CATALOG: CatalogFont[] = [
  { id: 'pretendard', name: { ko: '프리텐다드', en: 'Pretendard' }, roles: ['body', 'heading'], fallback: 'sans-serif', preferredLocales: ['ko', 'en'], source: { kind: 'builtin', family: 'Pretendard Variable' } },
  { id: 'gungseo', name: { ko: '조선궁서체', en: 'Chosun Gungseo' }, roles: ['heading', 'brush'], fallback: 'serif', preferredLocales: ['ko'], source: { kind: 'builtin', family: 'Chosun Gungseo' } },
  // Zero-download cross-platform Latin typography (Mac & Windows) recommended first for English users.
  { id: 'system-sans', name: { ko: '시스템 산세리프', en: 'System Sans' }, roles: ['body', 'heading'], fallback: 'sans-serif', preferredLocales: ['en'], source: { kind: 'builtin', family: 'system-ui, -apple-system, Segoe UI' } },
  { id: 'editorial-serif', name: { ko: '에디토리얼 세리프 (Georgia)', en: 'Editorial Serif (Georgia)' }, roles: ['body', 'heading', 'brush'], fallback: 'serif', preferredLocales: ['en'], source: { kind: 'builtin', family: 'Georgia, Cambria, Times New Roman' } },
  { id: 'classic-serif', name: { ko: '클래식 세리프 (Palatino)', en: 'Classic Serif (Palatino)' }, roles: ['heading', 'brush'], fallback: 'serif', preferredLocales: ['en'], source: { kind: 'builtin', family: 'Palatino, Palatino Linotype, Book Antiqua' } },
  { id: 'code-mono', name: { ko: '고정폭 모노', en: 'Clean Mono' }, roles: ['body', 'heading'], fallback: 'monospace', preferredLocales: ['en'], source: { kind: 'builtin', family: 'SFMono-Regular, Menlo, Consolas' } },
  // Body (and headings): long text stays easy to read.
  { id: 'nanum-gothic', name: { ko: '나눔고딕', en: 'Nanum Gothic' }, roles: ['body', 'heading'], fallback: 'sans-serif', source: g('nanumgothic', [[400, 'NanumGothic-Regular.ttf', 2054744], [700, 'NanumGothic-Bold.ttf', 2073868]]) },
  { id: 'ibm-plex-sans-kr', name: { ko: 'IBM Plex Sans KR', en: 'IBM Plex Sans KR' }, roles: ['body', 'heading'], fallback: 'sans-serif', source: g('ibmplexsanskr', [[400, 'IBMPlexSansKR-Regular.ttf', 2797100], [600, 'IBMPlexSansKR-SemiBold.ttf', 2854744]]) },
  { id: 'noto-sans-kr', name: { ko: '본고딕(Noto Sans KR)', en: 'Noto Sans KR' }, roles: ['body', 'heading'], fallback: 'sans-serif', source: g('notosanskr', [[0, 'NotoSansKR[wght].ttf', 10414588]]) },
  { id: 'gowun-dodum', name: { ko: '고운돋움', en: 'Gowun Dodum' }, roles: ['body', 'heading'], fallback: 'sans-serif', source: g('gowundodum', [[400, 'GowunDodum-Regular.ttf', 7229088]]) },
  { id: 'nanum-myeongjo', name: { ko: '나눔명조', en: 'Nanum Myeongjo' }, roles: ['body', 'heading', 'brush'], fallback: 'serif', source: g('nanummyeongjo', [[400, 'NanumMyeongjo-Regular.ttf', 3058408], [700, 'NanumMyeongjo-Bold.ttf', 3074720]]) },
  { id: 'gowun-batang', name: { ko: '고운바탕', en: 'Gowun Batang' }, roles: ['body', 'heading', 'brush'], fallback: 'serif', source: g('gowunbatang', [[400, 'GowunBatang-Regular.ttf', 8433296]]) },
  // Headings.
  { id: 'hahmlet', name: { ko: '함렛', en: 'Hahmlet' }, roles: ['heading', 'brush'], fallback: 'serif', source: g('hahmlet', [[0, 'Hahmlet[wght].ttf', 3559144]]) },
  { id: 'song-myung', name: { ko: '송명', en: 'Song Myung' }, roles: ['heading', 'brush'], fallback: 'serif', source: g('songmyung', [[400, 'SongMyung-Regular.ttf', 2035300]]) },
  { id: 'do-hyeon', name: { ko: '도현', en: 'Do Hyeon' }, roles: ['heading'], fallback: 'sans-serif', source: g('dohyeon', [[400, 'DoHyeon-Regular.ttf', 879764]]) },
  { id: 'black-han-sans', name: { ko: '검은고딕', en: 'Black Han Sans' }, roles: ['heading'], fallback: 'sans-serif', source: g('blackhansans', [[400, 'BlackHanSans-Regular.ttf', 998424]]) },
  { id: 'jua', name: { ko: '주아', en: 'Jua' }, roles: ['heading', 'brush'], fallback: 'sans-serif', source: g('jua', [[400, 'Jua-Regular.ttf', 2119352]]) },
  { id: 'sunflower', name: { ko: '해바라기', en: 'Sunflower' }, roles: ['heading'], fallback: 'sans-serif', source: g('sunflower', [[500, 'Sunflower-Medium.ttf', 770536], [700, 'Sunflower-Bold.ttf', 746300]]) },
  // Brush lettering ("나루", the first screen's verses).
  { id: 'nanum-brush-script', name: { ko: '나눔손글씨 붓', en: 'Nanum Brush Script' }, roles: ['brush'], fallback: 'cursive', size: 1.2, source: g('nanumbrushscript', [[400, 'NanumBrushScript-Regular.ttf', 3564804]]) },
  { id: 'nanum-pen-script', name: { ko: '나눔손글씨 펜', en: 'Nanum Pen Script' }, roles: ['brush'], fallback: 'cursive', size: 1.2, source: g('nanumpenscript', [[400, 'NanumPenScript-Regular.ttf', 3201664]]) },
  { id: 'east-sea-dokdo', name: { ko: '동해 독도', en: 'East Sea Dokdo' }, roles: ['brush'], fallback: 'cursive', size: 1.25, source: g('eastseadokdo', [[400, 'EastSeaDokdo-Regular.ttf', 3178684]]) },
  { id: 'yeon-sung', name: { ko: '연성', en: 'Yeon Sung' }, roles: ['brush'], fallback: 'cursive', source: g('yeonsung', [[400, 'YeonSung-Regular.ttf', 2511004]]) },
  { id: 'gaegu', name: { ko: '개구', en: 'Gaegu' }, roles: ['brush'], fallback: 'cursive', size: 1.2, source: g('gaegu', [[400, 'Gaegu-Regular.ttf', 3165816]]) },
  { id: 'dongle', name: { ko: '동글', en: 'Dongle' }, roles: ['brush'], fallback: 'sans-serif', size: 1.5, source: g('dongle', [[400, 'Dongle-Regular.ttf', 4458600]]) },
];

export const FONT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const findFont = (id: unknown) => FONT_CATALOG.find((font) => font.id === id) ?? null;
export const fontBytes = (font: CatalogFont) => (font.source.kind === 'google' ? font.source.files.reduce((sum, f) => sum + f.bytes, 0) : 0);
/** The CSS family name a font is loaded under in the page. */
/** The picker's picture of a font's name in that font (public/fonts/preview, made by scripts/font-previews.py). */
export const fontPreviewUrl = (font: CatalogFont) => (font.source.kind === 'google' ? `/fonts/preview/${font.id}.svg` : null);
export const fontFamilyName = (font: CatalogFont) => (font.source.kind === 'builtin' ? font.source.family : `naru ${font.name.en}`);
