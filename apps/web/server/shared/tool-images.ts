/**
 * Pictures an agent looked at during a tool call — a `Read` of a screenshot,
 * an MCP tool that returns a capture — kept out of the transcript and served
 * one at a time.
 *
 * A provider records such a result as base64 `image` blocks inside the
 * `tool_result`. Shipped as is, every screenshot costs the transcript tens of
 * kilobytes, and the 40 000-character cap (`message-unification.ts`) cuts the
 * data mid-way, so the client receives a broken picture it can never draw.
 * Instead the transcript keeps the block without its data plus a small
 * descriptor (`toolImages`), and a client that wants the picture asks for it
 * by tool call id and position (`GET …/sessions/:id/tool-images/:toolId/:index`).
 *
 * 2026-11-13: added so naru-android can show what the agent saw, behind a
 * phone setting (the user: "there will be too many pictures").
 */

export type ToolImageRef = {
  /** Position among the result's image blocks, the `:index` of the image route. */
  index: number;
  mediaType: string;
  /** Decoded size, from the base64 length. */
  bytes: number;
  width?: number;
  height?: number;
};

type AnyRecord = Record<string, unknown>;

const asRecord = (value: unknown): AnyRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : null;

const decodedBytes = (base64: string): number => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
};

/** The base64 image block's data and type, or null when the block is anything else. */
function readImageBlock(block: unknown): { mediaType: string; data: string } | null {
  const record = asRecord(block);
  if (record?.type !== 'image') return null;
  const source = asRecord(record.source);
  if (source?.type !== 'base64' || typeof source.data !== 'string' || !source.data) return null;
  const mediaType = typeof source.media_type === 'string' && source.media_type ? source.media_type : 'image/png';
  return { mediaType, data: source.data };
}

/** Raw `tool_result` content as the provider wrote it — an array of blocks, or the JSON of one. */
function readBlocks(content: unknown): unknown[] | null {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string' && content.startsWith('[')) {
    try {
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Display size Claude Code records for a `Read` of one image (`toolUseResult.file.dimensions`). */
function readDimensions(toolUseResult: unknown): { width?: number; height?: number } {
  const file = asRecord(asRecord(toolUseResult)?.file);
  const dims = asRecord(file?.dimensions);
  const width = Number(dims?.displayWidth ?? dims?.originalWidth);
  const height = Number(dims?.displayHeight ?? dims?.originalHeight);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : {};
}

/**
 * Takes the pictures out of one tool result.
 *
 * `content` comes back as the same JSON string the transcript always carried,
 * minus each image's data (the block keeps its type and gains `omitted`, the
 * byte count), so a renderer that parses the blocks still parses them.
 * `toolUseResult` loses `file.base64` of an image `Read` and keeps the rest.
 * A result with no picture comes back untouched and `images` is empty.
 */
export function splitToolResultImages(
  content: unknown,
  toolUseResult?: unknown,
): { content: unknown; toolUseResult: unknown; images: ToolImageRef[] } {
  const blocks = readBlocks(content);
  const images: ToolImageRef[] = [];
  let stripped: unknown = content;

  if (blocks) {
    let changed = false;
    const next = blocks.map((block) => {
      const image = readImageBlock(block);
      if (!image) return block;
      changed = true;
      const bytes = decodedBytes(image.data);
      images.push({ index: images.length, mediaType: image.mediaType, bytes });
      const record = asRecord(block) as AnyRecord;
      return {
        ...record,
        source: { type: 'base64', media_type: image.mediaType, omitted: bytes },
      };
    });
    if (changed) stripped = typeof content === 'string' ? JSON.stringify(next) : next;
  }

  let strippedUseResult = toolUseResult;
  const useRecord = asRecord(toolUseResult);
  const file = asRecord(useRecord?.file);
  if (useRecord?.type === 'image' && file && typeof file.base64 === 'string') {
    const { base64: _omitted, ...rest } = file;
    strippedUseResult = { ...useRecord, file: rest };
  }

  if (images.length === 1) {
    Object.assign(images[0], readDimensions(toolUseResult));
  }

  return { content: stripped, toolUseResult: strippedUseResult, images };
}

/** The `index`-th picture of a raw tool result, decoded, or null when there is none. */
export function readToolResultImage(content: unknown, index: number): { mediaType: string; data: Buffer } | null {
  const blocks = readBlocks(content);
  if (!blocks) return null;
  let seen = 0;
  for (const block of blocks) {
    const image = readImageBlock(block);
    if (!image) continue;
    if (seen === index) return { mediaType: image.mediaType, data: Buffer.from(image.data, 'base64') };
    seen += 1;
  }
  return null;
}
