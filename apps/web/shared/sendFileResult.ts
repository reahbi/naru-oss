/** The file metadata shared by send_file, transcript readers and the download card. */
export type SharedFile = { sent: true; name: string; asset: string; size: number; mimeType: string; caption: string | null };

type FileResult = { file: SharedFile | null; error: string };
const invalid: FileResult = { file: null, error: '' };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Claude/Gemini can return JSON text or MCP blocks. Codex also serializes the
 * entire MCP envelope inside toolResult.content. Follow only these known
 * wrappers, never arbitrary embedded JSON or metadata in a failed result.
 */
export function decodeSendFileResult(input: unknown): FileResult {
  let value = input;
  let failed = false;
  for (let depth = 0; depth < 10; depth += 1) {
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text || !['{', '[', '"'].includes(text[0])) return { file: null, error: text };
      try {
        value = JSON.parse(text);
      } catch {
        return invalid;
      }
      continue;
    }
    if (Array.isArray(value)) {
      value = value.map((block) => {
        const text = record(block)?.text;
        return typeof text === 'string' ? text : '';
      }).join('');
      continue;
    }
    const result = record(value);
    if (!result) return invalid;
    failed ||= result.isError === true || result.is_error === true || Boolean(result.error);
    if (result.sent === true) {
      const { name, asset, size, mimeType, caption } = result;
      if (failed || typeof name !== 'string' || !name || typeof asset !== 'string' || !asset.trim()
        || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0
        || typeof mimeType !== 'string' || !mimeType) return invalid;
      return {
        file: { sent: true, name, asset, size, mimeType, caption: typeof caption === 'string' ? caption : null },
        error: '',
      };
    }
    const structured = record(result.structuredContent);
    if (!failed && structured?.sent === true) {
      value = structured;
    } else {
      value = result.error ?? result.content ?? result.message;
    }
  }
  return invalid;
}
