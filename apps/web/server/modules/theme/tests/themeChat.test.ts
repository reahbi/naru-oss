import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readBoardChat, sendBoardMessage, setThemeChatDepsForTest, shownBoardText } from '../theme.chat.js';
import { createDraft, readDraft, saveDraft, updateDraftInfo } from '../theme.drafts.js';

// naru (docs/specs/theming.md §3.4, 2026-12-01): the board's chat — Gemini gets the skill as
// a skill in its working folder (agy reads `.agents/skills`), not pasted into the message.

test('a Gemini board chat starts with the skill in the draft folder and a short first message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-chat-'));
  const sent: { sessionId: string; content: string }[] = [];
  const created: { cwd: string; provider: string }[] = [];
  setThemeChatDepsForTest({
    createSession: (cwd, _title, provider) => { created.push({ cwd, provider }); return 'session-1'; },
    schedule: ({ sessionId, content }) => { sent.push({ sessionId, content }); },
    isRunning: () => false,
    history: async () => [],
  });
  try {
    const draft = await createDraft({ concept: '비 오는 밤' }, {}, dir);
    saveDraft({ ...readDraft(draft.id, dir), provider: 'gemini', model: 'gemini-4-neon' }, { dir });
    await sendBoardMessage(draft.id, 1, { kind: 'first' }, dir);
    const folder = path.join(dir, '.drafts', draft.id);
    assert.equal(created[0].cwd, folder);
    assert.equal(created[0].provider, 'gemini');
    const skill = path.join(folder, '.agents', 'skills', 'naru-theme');
    assert.match(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), /^---\nname: naru-theme/);
    assert.ok(fs.existsSync(path.join(skill, 'references', 'images.md')));
    assert.match(sent[0].content, /\.agents\/skills\/naru-theme\/SKILL\.md/);
    assert.ok(sent[0].content.length < 1500, `the first message stays short (${sent[0].content.length})`);
    assert.match(sent[0].content, /\[처음 채우기\]$/);

    // The next message: no preface again, and the copy is refreshed.
    fs.writeFileSync(path.join(skill, 'SKILL.md'), 'old');
    await sendBoardMessage(draft.id, 1, { kind: 'more', slot: 'icon' }, dir);
    assert.equal(sent[1].content, '[다른 안 더: 앱 아이콘]');
    assert.match(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), /name: naru-theme/);
  } finally {
    setThemeChatDepsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Claude board chat gets no skill folder (the runtime loads the plugin)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-chat-'));
  const sent: string[] = [];
  setThemeChatDepsForTest({ createSession: () => 'session-2', schedule: ({ content }) => { sent.push(content); }, isRunning: () => false, history: async () => [] });
  try {
    const draft = await createDraft({ concept: '비 오는 밤' }, {}, dir);
    await sendBoardMessage(draft.id, 1, { kind: 'first' }, dir);
    assert.equal(sent[0], '[처음 채우기]');
    assert.ok(!fs.existsSync(path.join(dir, '.drafts', draft.id, '.agents')));
  } finally {
    setThemeChatDepsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the side panel hides what the board sent on its own: the AI preface and [처음 채우기]', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-chat-'));
  const sent: string[] = [];
  setThemeChatDepsForTest({
    createSession: () => 'session-3',
    schedule: ({ content }) => { sent.push(content); },
    isRunning: () => false,
    history: async () => sent.map((text) => ({ role: 'user' as const, kind: 'text', text, at: '' })),
  });
  try {
    const draft = await createDraft({ concept: '비 오는 밤' }, {}, dir);
    saveDraft({ ...readDraft(draft.id, dir), provider: 'gemini' }, { dir });
    await sendBoardMessage(draft.id, 1, { kind: 'first' }, dir);
    assert.match(sent[0], /You are the naru theme board/);
    assert.deepEqual((await readBoardChat(draft.id, dir)).messages, []);
    // Another AI takes over: its preface is hidden, the button's words stay.
    saveDraft({ ...readDraft(draft.id, dir), provider: 'claude' }, { dir });
    saveDraft({ ...readDraft(draft.id, dir), provider: 'gemini', chatProvider: 'claude' }, { dir });
    await sendBoardMessage(draft.id, 1, { kind: 'more', slot: 'icon' }, dir);
    assert.match(sent[1], /만드는 AI가 바뀌었어요/);
    assert.deepEqual((await readBoardChat(draft.id, dir)).messages.map((m) => m.text), ['[다른 안 더: 앱 아이콘]']);
    assert.equal(shownBoardText('파란색으로 바꿔 줘'), '파란색으로 바꿔 줘');
  } finally {
    setThemeChatDepsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// codex-parity G9: Codex makes themes too — its own chat in the draft folder, with the skill
// copied there like Gemini's (Codex reads `.agents/skills` in its working folder) and the model
// picked on the board riding along; an unknown name is Claude.
test('a Codex board chat starts a Codex session with the skill in the folder and the picked model', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-chat-'));
  const sent: { content: string; options: Record<string, unknown> }[] = [];
  const created: string[] = [];
  setThemeChatDepsForTest({
    createSession: (_cwd, _title, provider) => { created.push(provider); return `session-${created.length}`; },
    schedule: ({ content, options }) => { sent.push({ content, options }); },
    isRunning: () => false,
    history: async () => [],
  });
  try {
    const draft = await createDraft({ concept: '비 오는 밤', provider: 'codex', model: 'gpt-6.1-sol' }, {}, dir);
    assert.equal(readDraft(draft.id, dir).provider, 'codex');
    await sendBoardMessage(draft.id, 1, { kind: 'first' }, dir);
    assert.deepEqual(created, ['codex']);
    assert.equal(readDraft(draft.id, dir).chatProvider, 'codex');
    assert.deepEqual(sent[0].options, { model: 'gpt-6.1-sol' });
    assert.match(sent[0].content, /You are the naru theme board/);
    assert.ok(fs.existsSync(path.join(dir, '.drafts', draft.id, '.agents', 'skills', 'naru-theme', 'SKILL.md')));
    assert.equal((await readBoardChat(draft.id, dir)).messages.length, 0);

    // Switching Codex → Gemini starts Gemini's own chat, which reads the board first.
    updateDraftInfo(draft.id, { provider: 'gemini', model: 'gemini-4-neon' }, dir);
    await sendBoardMessage(draft.id, 1, { kind: 'more', slot: 'icon' }, dir);
    assert.deepEqual(created, ['codex', 'gemini']);
    assert.match(sent[1].content, /만드는 AI가 바뀌었어요/);

    updateDraftInfo(draft.id, { provider: 'cursor' }, dir);
    assert.equal(readDraft(draft.id, dir).provider, 'claude');
  } finally {
    setThemeChatDepsForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
