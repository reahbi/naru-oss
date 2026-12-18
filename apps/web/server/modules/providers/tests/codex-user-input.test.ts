import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCodexMcpFormResponse,
  buildCodexUserInputResponse,
  parseCodexMcpElicitation,
  parseCodexUserInput,
} from '@/modules/providers/list/codex/codex-user-input.js';

const request = {
  threadId: 't', turnId: 'u', itemId: 'i', isBlocking: true,
  questions: [
    { id: 'lib', header: 'Library', question: 'Which styling library?', options: [{ label: 'Tailwind', description: 'utility classes' }, { label: 'Emotion', description: '' }] },
    { id: 'key', header: 'Key', question: 'Your API key?', options: null, isSecret: true },
    { id: '', question: 'no id' },
  ],
};

test("Codex's questions become the choice card, secret ones marked", () => {
  const parsed = parseCodexUserInput(request)!;
  assert.deepEqual(parsed.ids, ['lib', 'key']);
  assert.deepEqual(parsed.toolInput.questions[0], {
    question: 'Which styling library?', header: 'Library',
    options: [{ label: 'Tailwind', description: 'utility classes' }, { label: 'Emotion' }],
  });
  assert.equal(parsed.toolInput.questions[1].secret, true);
  assert.equal(parseCodexUserInput({ questions: [] }), null);
});

test('answers go back by question id; a secret is not shown back; refused = no answers', () => {
  const parsed = parseCodexUserInput(request)!;
  const { response, shown } = buildCodexUserInputResponse(parsed, {
    allow: true,
    updatedInput: { answers: { 'Which styling library?': 'Tailwind', 'Your API key?': 'sk-123' } },
  });
  assert.deepEqual(response, { answers: { lib: { answers: ['Tailwind'] }, key: { answers: ['sk-123'] } } });
  assert.deepEqual(shown, { 'Which styling library?': 'Tailwind' });
  assert.deepEqual(buildCodexUserInputResponse(parsed, { allow: false }).response, { answers: {} });
  assert.deepEqual(buildCodexUserInputResponse(parsed, null).response, { answers: {} });
});

test('an MCP form becomes the card and its answer the accepted content', () => {
  const parsed = parseCodexMcpElicitation({
    serverName: 'srv', mode: 'form', message: 'Pick a color',
    requestedSchema: { type: 'object', properties: { color: { type: 'string', title: 'Color?', enum: ['red', 'blue'] } } },
  });
  assert.equal(parsed?.kind, 'form');
  if (parsed?.kind !== 'form') return;
  assert.equal(parsed.form.toolInput.questions[0].question, 'Color?');
  const { response } = buildCodexMcpFormResponse(parsed.form, { allow: true, updatedInput: { answers: { 'Color?': 'blue' } } });
  assert.deepEqual(response, { action: 'accept', content: { color: 'blue' } });
  assert.equal(buildCodexMcpFormResponse(parsed.form, { allow: false }).response.action, 'decline');
});

test('a sign-in page is a url request; other kinds are not handled', () => {
  assert.deepEqual(parseCodexMcpElicitation({ serverName: 'srv', mode: 'url', message: 'Sign in', url: 'https://example.com/login', elicitationId: 'e' }), {
    kind: 'url', url: 'https://example.com/login', message: 'Sign in', serverName: 'srv',
  });
  assert.equal(parseCodexMcpElicitation({ serverName: 'srv', mode: 'url', url: 'javascript:alert(1)' }), null);
  assert.equal(parseCodexMcpElicitation({ serverName: 'srv', mode: 'openai/userVerification', challenge: 'x' }), null);
});
