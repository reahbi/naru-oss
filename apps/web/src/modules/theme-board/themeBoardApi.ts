import { authenticatedFetch } from '@/shared/api';

/** naru (theming §3, P3): the board's calls to /api/theme/drafts (the hub's drafts, passed through elsewhere). */

export type SlotName = 'concept' | 'landscape' | 'chat' | 'character' | 'runner' | 'icon' | 'words';
export const SLOT_ORDER: SlotName[] = ['concept', 'landscape', 'chat', 'character', 'runner', 'icon', 'words'];

export type DraftOption = { id: string; name: string; line?: string; value: Record<string, unknown>; source: 'server' | 'ai' | 'user' };
export type DraftSlot = { options: DraftOption[]; picked: string | null; pinned: boolean };
export type Draft = {
  id: string;
  name: { ko: string; en: string };
  packId: string;
  basedOn: string | null;
  /** photoForPictures: may the photo go to the picture service as a reference (absent = yes). */
  materials: { concept: string; photo: string | null; photoForPictures?: boolean };
  model: string | null;
  provider?: MakerProvider;
  slots: Record<SlotName, DraftSlot>;
  notes: string[];
  chatSessionId: string | null;
  fonts?: { body?: string; heading?: string; brush?: string };
  from?: string | null;
  /** The theme in use when this one was started (its pieces came in as "쓰던 테마의 …"). */
  startedFrom?: { id: string; name: { ko: string; en: string } } | null;
  updatedAt: string;
};
export type AssetNote = { id: string; file: string; small?: string; kind: string; width: number; height: number; source: string; check?: unknown };
export type ConceptChip = { background: string; foreground: string; primary: string; accent: string; readable: boolean; scenes: Record<string, string> };
export type ColorVariant = { index: number; name: string; line: string; chip: ConceptChip };
/** theme-pictures §4-D/F + journey upgrade: per-slot active jobs, retryable failures, and picture service. */
export type PictureJob = { id: number; slot?: SlotName; name?: string; startedAt: number };
export type PictureFailure = { id: string; slot?: SlotName; name: string; why: string; at: string; canRetry: boolean };
export type BoardPictures = { running: number; jobs?: PictureJob[]; failed?: PictureFailure[]; service?: { service: string | null; label: string | null } };
export type DraftView = { draft: Draft; assets: Record<string, AssetNote>; concepts: Record<string, ConceptChip>; variants?: ColorVariant[]; basedOnName?: { ko: string; en: string } | null; pictures?: BoardPictures };
export type ChatLine = { role: 'user' | 'assistant'; kind: string; text: string; at: string };
export type BoardChat = { sessionId: string | null; running: boolean; messages: ChatLine[] };
export type PreviewDeviceId = 'mirabox-n4pro' | 'elgato-mk2' | 'elgato-mini' | 'elgato-neo' | 'elgato-xl';
export type PreviewState = 'idle' | 'banner' | 'detail';
export type DeckPreview = {
  theme: { id: string; sumuk: boolean };
  device?: PreviewDeviceId;
  cols?: number;
  rows?: number;
  summaryMode?: string;
  deckConnected?: boolean;
  generationAvailable?: boolean;
  hasCustomStrip?: boolean;
  hasCustomTiles?: boolean;
  keys: string[];
  home?: string;
  strip: string[];
  infobar?: string | null;
  usageKeyIndex?: number;
  usagePages: number;
};
export type DraftSummary = { id: string; name: { ko: string; en: string }; packId: string; basedOn: string | null; basedOnName?: { ko: string; en: string } | null; from?: string | null; filledSlots?: number; totalSlots?: number; photoFile?: string | null; updatedAt: string };

async function call<T>(path: string, init?: Parameters<typeof authenticatedFetch>[1]): Promise<T> {
  const response = await authenticatedFetch(`/api/theme${path}`, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || `HTTP ${response.status}`);
  return body as T;
}
const post = <T>(path: string, body: unknown = {}) => call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const boardApi = {
  list: () => call<{ drafts: DraftSummary[] }>('/drafts'),
  create: (input: { concept?: string; photo?: string | null; photoName?: string; basedOn?: string; startFrom?: string | null; model?: string | null; provider?: string | null; ai?: boolean }) => post<DraftView>('/drafts', input),
  get: (id: string) => call<DraftView>(`/drafts/${id}`),
  patch: (id: string, input: { name?: { ko?: string; en?: string }; concept?: string; model?: string | null; provider?: string | null; fonts?: Record<string, string>; photoForPictures?: boolean }) =>
    call<DraftView>(`/drafts/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
  pick: (id: string, slot: SlotName, option: string) => post<DraftView>(`/drafts/${id}/pick`, { slot, option }),
  pin: (id: string, slot: SlotName, pinned: boolean) => post<DraftView>(`/drafts/${id}/pin`, { slot, pinned }),
  variant: (id: string, index: number) => post<DraftView>(`/drafts/${id}/variant`, { index }),
  undo: (id: string) => post<DraftView>(`/drafts/${id}/undo`),
  photo: (id: string, photo: string | null) => post<DraftView>(`/drafts/${id}/photo`, { photo }),
  refill: (id: string) => post<DraftView>(`/drafts/${id}/refill`),
  first: (id: string) => post<DraftView>(`/drafts/${id}/first`),
  more: (id: string, slot: SlotName) => post<DraftView>(`/drafts/${id}/more`, { slot }),
  ask: (id: string, slot: SlotName, text: string) => post<DraftView>(`/drafts/${id}/ask`, { slot, text }),
  chat: (id: string, text: string) => post<DraftView>(`/drafts/${id}/chat`, { text }),
  readChat: (id: string) => call<BoardChat>(`/drafts/${id}/chat`),
  /** The deck as this draft would dress it across supported devices & states (deck-universal §5.3). */
  readDeck: (id: string, night: boolean, page: number, device: PreviewDeviceId = 'mirabox-n4pro', state: PreviewState = 'idle') =>
    call<DeckPreview>(`/drafts/${id}/deck?night=${night ? 1 : 0}&page=${page}&device=${encodeURIComponent(device)}&state=${encodeURIComponent(state)}`),
  /** Optional button-triggered deck artwork generation or reset back to 0-cost auto derivation. */
  generateDeckArt: (id: string, kind: 'strip' | 'tiles' | 'reset') => post<DraftView>(`/drafts/${id}/deck-art`, { kind }),
  apply: (id: string) => post<{ id: string }>(`/drafts/${id}/apply`),
  retryPicture: (id: string, failureId: string) => post<DraftView>(`/drafts/${id}/retry-picture`, { failureId }),
  remove: (id: string) => call<{ deleted: boolean }>(`/drafts/${id}`, { method: 'DELETE' }),
  deletePack: (packId: string) => call<{ deleted: boolean; switchedTo: string | null }>(`/packs/${encodeURIComponent(packId)}`, { method: 'DELETE' }),
  /** Editing a slot by hand (no AI): the user's own value, picture or seal goes on and pins the slot. */
  own: (id: string, slot: SlotName, name: string, value: unknown) => post<DraftView>(`/drafts/${id}/own`, { slot, name, value }),
  upload: (id: string, slot: SlotName, photo: string) => post<DraftView>(`/drafts/${id}/upload`, { slot, photo }),
  seal: (id: string, text: string) => post<DraftView>(`/drafts/${id}/seal`, { text }),
  generation: () => call<{ available: boolean; service: string | null; model?: string; why?: string }>('/generation'),
};

/** The AIs that can run a board chat, as `provider|model` choices (theming §3.6): Claude, Gemini through agy, and Codex (codex-parity G9). */
export type MakerProvider = 'claude' | 'gemini' | 'codex';
export type MakerChoice = { value: string; label: string; provider: MakerProvider; model: string };
export const MAKER_PROVIDERS: readonly { id: MakerProvider; label: string }[] = [{ id: 'claude', label: 'Claude' }, { id: 'gemini', label: 'Gemini' }, { id: 'codex', label: 'Codex' }];
/** Each AI's models; the default is Claude's, or the first set-up AI's own default when Claude offers none. */
export async function loadMakerChoices(): Promise<{ choices: MakerChoice[]; defaultValue: string }> {
  const choices: MakerChoice[] = [];
  const defaults: Partial<Record<MakerProvider, string>> = {};
  for (const provider of MAKER_PROVIDERS) {
    try {
      const response = await authenticatedFetch(`/api/providers/${provider.id}/models`);
      const body = (await response.json()) as { data?: { models?: { OPTIONS?: { value: string; label: string }[]; DEFAULT?: string } } };
      const catalog = body.data?.models;
      for (const option of catalog?.OPTIONS ?? []) choices.push({ value: `${provider.id}|${option.value}`, label: `${provider.label} · ${option.label}`, provider: provider.id, model: option.value });
      if (catalog?.DEFAULT && catalog.OPTIONS?.length) defaults[provider.id] = `${provider.id}|${catalog.DEFAULT}`;
    } catch {
      // A provider that is not set up offers nothing.
    }
  }
  const defaultValue = defaults.claude ?? MAKER_PROVIDERS.map((provider) => defaults[provider.id]).find(Boolean) ?? '';
  return { choices, defaultValue };
}
export const splitMaker = (value: string): { provider: MakerProvider | null; model: string | null } => {
  const [provider, ...rest] = value.split('|');
  return value ? { provider: provider === 'gemini' || provider === 'codex' ? provider : 'claude', model: rest.join('|') || null } : { provider: null, model: null };
};

/** A picture of the draft, fetched with the login header and shown as an object URL. */
export async function assetUrl(draftId: string, file: string): Promise<string | null> {
  try {
    const response = await authenticatedFetch(`/api/theme/drafts/${draftId}/assets/${file}`);
    if (!response.ok) return null;
    return URL.createObjectURL(await response.blob());
  } catch {
    return null;
  }
}

/** A photo file as base64 for the board (the server decodes, turns HEIC into JPEG on a Mac hub, strips metadata). */
export const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]*;base64,/, ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/**
 * Whether the board's AI is still working (theme-pictures §4-F): its turn is running, or a
 * message was sent and nothing has come back yet. The board's own first message is not shown,
 * so a started chat with no lines counts too. `emptySince` is when that empty state was first
 * seen; both "sent, no answer" cases stop counting after two minutes, so a run that died never
 * keeps [이대로 바꾸기] shut for good.
 */
export const AI_WAIT_LIMIT_MS = 2 * 60_000;
export function boardAiWorking(chat: BoardChat | null | undefined, now: number, emptySince: number | null): boolean {
  if (!chat) return false;
  if (chat.running) return true;
  const last = chat.messages[chat.messages.length - 1];
  if (last?.role === 'user') {
    const at = Date.parse(last.at);
    return Number.isFinite(at) ? now - at < AI_WAIT_LIMIT_MS : false;
  }
  if (chat.sessionId && !chat.messages.length) return emptySince != null && now - emptySince < AI_WAIT_LIMIT_MS;
  return false;
}
