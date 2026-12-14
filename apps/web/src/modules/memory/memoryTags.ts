// naru (docs/specs/memory.md §4.2): an answer that used a memory ends with one line
// `[기억: name, name]`. The chat shows it as a chip and takes the line out of the text.
const TAG_LINE = /(?:^|\n)[ \t]*\[기억:\s*([a-z0-9][a-z0-9-]*(?:\s*,\s*[a-z0-9][a-z0-9-]*)*)\s*\][ \t]*$/;
const TAG_INLINE = /[ \t]*\[기억:\s*([a-z0-9][a-z0-9-]*(?:\s*,\s*[a-z0-9][a-z0-9-]*)*)\s*\][ \t]*$/;

export function splitMemoryTag(text: string): { text: string; names: string[] } {
  const trimmed = text.replace(/\s+$/, '');
  const match = TAG_LINE.exec(trimmed) ?? TAG_INLINE.exec(trimmed);
  if (!match) return { text, names: [] };
  const names = [...new Set(match[1].split(',').map((name) => name.trim()).filter(Boolean))];
  return { text: trimmed.slice(0, match.index).replace(/\s+$/, ''), names };
}
