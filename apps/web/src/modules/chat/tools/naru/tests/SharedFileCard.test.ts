import { describe, expect, it } from 'vitest';

import { formatBytes, parseSharedFile, sharedFileError } from '../SharedFileCard';

const file = { sent: true, name: 'a.png', asset: 'id-a.png', size: 2259, mimeType: 'image/png', caption: null };

describe('parseSharedFile', () => {
  it('reads plain JSON text, content blocks, and blocks serialized to a string', () => {
    expect(parseSharedFile({ content: JSON.stringify(file) })).toEqual(file);
    expect(parseSharedFile({ content: [{ type: 'text', text: JSON.stringify(file) }] })).toEqual(file);
    expect(parseSharedFile({ content: JSON.stringify([{ type: 'text', text: JSON.stringify(file) }]) })).toEqual(file);
  });
  it('is null for errors and other text', () => {
    expect(parseSharedFile({ content: 'No such file: x' })).toBeNull();
    expect(parseSharedFile(null)).toBeNull();
    expect(sharedFileError({ content: JSON.stringify([{ type: 'text', text: 'Too large' }]) })).toBe('Too large');
  });
  it('formats sizes', () => {
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(2259)).toBe('2.2 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('Codex send_file envelopes', () => {
  const block = (text: string) => ({ type: 'text', text });
  const envelope = { content: [block(JSON.stringify(file))], structuredContent: null, _meta: null };

  it('reads the serialized live MCP result and the same envelope in history', () => {
    for (const content of [JSON.stringify(envelope), envelope, [block(JSON.stringify(envelope))], file]) {
      expect(parseSharedFile({ content, isError: false })).toEqual(file);
    }
    expect(parseSharedFile({ content: JSON.stringify({ content: [], structuredContent: file }) })).toEqual(file);
  });

  it('extracts only the human error and respects explicit failures', () => {
    const failure = { ...envelope, isError: true, content: [block('File not found')] };
    const result = { content: JSON.stringify(failure) };
    expect(parseSharedFile(result)).toBeNull();
    expect(sharedFileError(result)).toBe('File not found');
    expect(parseSharedFile({ content: JSON.stringify(file), isError: true })).toBeNull();
    expect(parseSharedFile({ content: JSON.stringify({ ...envelope, isError: true }) })).toBeNull();
    expect(sharedFileError({ content: JSON.stringify({ error: { message: 'Permission denied' } }) })).toBe('Permission denied');
  });

  it('does not treat incomplete metadata or unrelated JSON as a downloadable file', () => {
    for (const value of [{ sent: true, asset: 'id' }, { ...file, size: -1 }, { ...file, mimeType: null }, { ...file, asset: '' }, { something: file }]) {
      const result = { content: JSON.stringify(value) };
      expect(parseSharedFile(result)).toBeNull();
      expect(sharedFileError(result)).toBe('');
    }
    const cycle: { content?: unknown } = {};
    cycle.content = cycle;
    expect(parseSharedFile(cycle)).toBeNull();
  });
});
