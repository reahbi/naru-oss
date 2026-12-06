/**
 * naru (docs/specs/theming.md §4.2, §7 — P2): public-domain pictures, searched by
 * the server so every model gets the same results (`theme_asset find`).
 *
 * Two sources for the first cut, public domain only:
 *   - Art Institute of Chicago API (is_public_domain; IIIF image). It wants an
 *     `AIC-User-Agent` header; without one the API and the IIIF server answer with a
 *     bot challenge (measured 2026-11-30).
 *   - The Met Collection API. `/v1/search` was retired on 2026-10-01; `/v1.1/search`
 *     pages with offset/limit and ignores a public-domain filter, so each object is
 *     read and kept only when `isPublicDomain` is true.
 * Things whose title or classification says text, lettering, a logo or a portrait
 * are left out. The picture is downloaded into the pack; an outside address is
 * never shown on a screen (§7).
 */
import type { PictureSlot } from './theme.images.js';

export type FoundPicture = {
  id: string;
  title: string;
  by: string;
  source: 'aic' | 'met';
  license: 'public domain';
  /** The museum's page for the work. */
  url: string;
  /** The full picture to download. */
  imageUrl: string;
  /** A smaller copy (≤ ~843 px), for a quick look or when the full one is too large. */
  previewUrl?: string;
  width?: number;
  height?: number;
};

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const AIC_SEARCH = 'https://api.artic.edu/api/v1/artworks/search';
const AIC_IIIF = 'https://www.artic.edu/iiif/2';
const MET_SEARCH = 'https://collectionapi.metmuseum.org/public/collection/v1.1/search';
const MET_OBJECT = 'https://collectionapi.metmuseum.org/public/collection/v1/objects';
const HEADERS = { 'AIC-User-Agent': 'naru-theme (personal app)', 'User-Agent': 'naru-theme/1.0', Accept: 'application/json' };
/** Hosts a found picture may be downloaded from (a result passed back by a model cannot point elsewhere). */
const IMAGE_HOSTS = new Set(['www.artic.edu', 'images.metmuseum.org']);
export const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** Titles or kinds whose main subject is lettering, a logo or a person's face (§4.2). */
const UNWANTED = /\b(portrait|self-portrait|bust of|head of|calligraph\w*|inscri\w*|text|lettering|letters?|alphabet|manuscript|books?|page|title page|frontispiece|document|deed|certificate|poster|advertis\w*|trade card|label|logo|emblem|insignia|coat of arms|armorial|monogram|signature|coins?|medals?|banknote|stamp|map|sutra|poem|scroll of writing)\b/i;

const unwanted = (...fields: (string | undefined | null)[]) => fields.some((field) => field && UNWANTED.test(field));

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const response = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('json')) throw new Error(`${new URL(url).host} did not answer with JSON (a bot check?)`);
  return response.json();
}

type AicItem = {
  id: number; title?: string; artist_title?: string | null; artist_display?: string | null; image_id?: string | null;
  is_public_domain?: boolean; classification_title?: string | null; thumbnail?: { width?: number; height?: number } | null;
  subject_titles?: string[] | null;
};

async function searchAic(query: string, want: number, fetchImpl: FetchLike): Promise<FoundPicture[]> {
  const params = new URLSearchParams({
    q: query,
    'query[term][is_public_domain]': 'true',
    fields: 'id,title,artist_title,artist_display,image_id,is_public_domain,classification_title,thumbnail,subject_titles',
    limit: String(Math.min(40, want * 3)),
  });
  const body = await getJson(fetchImpl, `${AIC_SEARCH}?${params}`) as { data?: AicItem[] };
  const out: FoundPicture[] = [];
  for (const item of body.data ?? []) {
    if (item.is_public_domain !== true || !item.image_id || !/^[0-9a-f-]{20,64}$/i.test(item.image_id)) continue;
    if (unwanted(item.title, item.classification_title, ...(item.subject_titles ?? []))) continue;
    out.push({
      id: `aic:${item.id}`,
      title: item.title ?? 'Untitled',
      by: item.artist_title ?? item.artist_display?.split('\n')[0] ?? 'Unknown',
      source: 'aic',
      license: 'public domain',
      url: `https://www.artic.edu/artworks/${item.id}`,
      imageUrl: `${AIC_IIIF}/${item.image_id}/full/1686,/0/default.jpg`,
      previewUrl: `${AIC_IIIF}/${item.image_id}/full/843,/0/default.jpg`,
      width: item.thumbnail?.width,
      height: item.thumbnail?.height,
    });
  }
  return out;
}

type MetObject = {
  objectID: number; isPublicDomain?: boolean; primaryImage?: string; primaryImageSmall?: string; title?: string;
  artistDisplayName?: string; objectURL?: string; classification?: string; objectName?: string; tags?: { term?: string }[] | null;
};

async function searchMet(query: string, want: number, fetchImpl: FetchLike): Promise<FoundPicture[]> {
  const params = new URLSearchParams({ q: query, hasImages: 'true', limit: String(Math.min(40, want * 4)), offset: '0' });
  const body = await getJson(fetchImpl, `${MET_SEARCH}?${params}`) as { objectIDs?: number[] | null };
  const ids = (body.objectIDs ?? []).filter((id) => Number.isInteger(id));
  const out: FoundPicture[] = [];
  // Read the objects a few at a time, stopping once there are enough.
  for (let at = 0; at < ids.length && out.length < want; at += 6) {
    const batch = await Promise.all(ids.slice(at, at + 6).map((id) => getJson(fetchImpl, `${MET_OBJECT}/${id}`).catch(() => null) as Promise<MetObject | null>));
    for (const item of batch) {
      if (!item || item.isPublicDomain !== true || !item.primaryImage) continue;
      if (unwanted(item.title, item.classification, item.objectName, ...(item.tags ?? []).map((tag) => tag.term))) continue;
      out.push({
        id: `met:${item.objectID}`,
        title: item.title || 'Untitled',
        by: item.artistDisplayName || 'Unknown',
        source: 'met',
        license: 'public domain',
        url: item.objectURL || `https://www.metmuseum.org/art/collection/search/${item.objectID}`,
        imageUrl: item.primaryImage,
        previewUrl: item.primaryImageSmall || undefined,
      });
    }
  }
  return out;
}

/**
 * Public-domain pictures for `query` from the Art Institute of Chicago and The Met,
 * alternating sources. For the first-screen slot, wide pictures (where the size is
 * known) come first. One source failing is fine; both failing throws.
 */
export async function find(query: string, options: { slot?: PictureSlot; limit?: number; fetchImpl?: FetchLike } = {}): Promise<FoundPicture[]> {
  const words = (query ?? '').trim().slice(0, 200);
  if (!words) throw new Error('say what to look for');
  const limit = Math.max(1, Math.min(24, options.limit ?? 6));
  const fetchImpl = options.fetchImpl ?? fetch;
  const settled = await Promise.allSettled([searchAic(words, limit, fetchImpl), searchMet(words, limit, fetchImpl)]);
  const lists = settled.map((result) => (result.status === 'fulfilled' ? result.value : []));
  if (settled.every((result) => result.status === 'rejected')) {
    const reasons = settled.map((result) => (result.status === 'rejected' ? (result.reason instanceof Error ? result.reason.message : String(result.reason)) : ''));
    throw new Error(`picture search failed: ${reasons.join('; ')}`);
  }
  if (options.slot === 'landscape') {
    const wideFirst = (list: FoundPicture[]) => [...list].sort((a, b) => Number(isTall(a)) - Number(isTall(b)));
    for (let i = 0; i < lists.length; i++) lists[i] = wideFirst(lists[i]);
  }
  const merged: FoundPicture[] = [];
  const seen = new Set<string>();
  for (let i = 0; merged.length < limit && lists.some((list) => i < list.length); i++) {
    for (const list of lists) {
      const item = list[i];
      if (item && !seen.has(item.id) && merged.length < limit) { seen.add(item.id); merged.push(item); }
    }
  }
  return merged;
}

const isTall = (item: FoundPicture) => Boolean(item.width && item.height && item.width / item.height < 1.3);

async function fetchImage(url: string, fetchImpl: FetchLike): Promise<Buffer> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('not a picture address');
  }
  if (parsed.protocol !== 'https:' || !IMAGE_HOSTS.has(parsed.host)) throw new Error(`pictures are downloaded only from the museums (${[...IMAGE_HOSTS].join(', ')})`);
  const response = await fetchImpl(parsed.toString(), { headers: { ...HEADERS, Accept: 'image/*' }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${parsed.host} answered ${response.status}`);
  const type = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!type.startsWith('image/') || type.includes('svg')) throw new Error(`not a picture (${type || 'no type'})`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > DOWNLOAD_MAX_BYTES) throw new TooLarge();
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > DOWNLOAD_MAX_BYTES) throw new TooLarge();
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

class TooLarge extends Error {
  constructor() {
    super('the picture is larger than 25 MB');
  }
}

/** Downloads a found picture (25 MB cap, images only); falls back to the smaller copy when the full one is too large. */
export async function download(result: Pick<FoundPicture, 'imageUrl' | 'previewUrl'>, fetchImpl: FetchLike = fetch): Promise<Buffer> {
  try {
    return await fetchImage(result.imageUrl, fetchImpl);
  } catch (error) {
    if (error instanceof TooLarge && result.previewUrl) return fetchImage(result.previewUrl, fetchImpl);
    throw error;
  }
}
