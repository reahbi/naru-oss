import { describe, expect, it } from 'vitest';

import { madeNoVoice, parseSpeechId, parseSpeechMeta } from '../VoiceReplyCard';

const queued = { content: [{ type: 'text', text: JSON.stringify({ queued: true, speechId: 'e6fe7441-2579-4ae4-916c-4f226cad9601' }) }] };
const waiting = { content: [{ type: 'text', text: JSON.stringify({ queued: true, speechId: 'e6fe7441-2579-4ae4-916c-4f226cad9601', waitingForBackgroundWork: true }) }] };
// The real result when the tool was not offered on that turn (session e420d37e, 2026-11-26).
const notOffered = { content: '<tool_use_error>Error: No such tool available: mcp__naru__speak. Its MCP server \'naru\' is connected but does not offer this tool here. Continue without it.</tool_use_error>', isError: true };
const notVoice = { content: [{ type: 'text', text: JSON.stringify({ queued: false, reason: 'not a voice turn' }) }] };

describe('voice reply card', () => {
  it('reads the speechId of a queued voice', () => {
    expect(parseSpeechId(queued)).toBe('e6fe7441-2579-4ae4-916c-4f226cad9601');
    expect(parseSpeechMeta(queued)).toEqual({ speechId: 'e6fe7441-2579-4ae4-916c-4f226cad9601', waitingForBackgroundWork: false });
    expect(madeNoVoice(queued)).toBe(false);
  });

  it('reads waitingForBackgroundWork when the voice is deferred for agents/workflows', () => {
    expect(parseSpeechMeta(waiting)).toEqual({ speechId: 'e6fe7441-2579-4ae4-916c-4f226cad9601', waitingForBackgroundWork: true });
  });

  it('is still preparing while the result has not come back', () => {
    expect(madeNoVoice(undefined)).toBe(false);
    expect(madeNoVoice(null)).toBe(false);
  });

  it('shows no card when the call made no voice', () => {
    expect(madeNoVoice(notOffered)).toBe(true);
    expect(madeNoVoice(notVoice)).toBe(true);
  });
});
