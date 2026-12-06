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
