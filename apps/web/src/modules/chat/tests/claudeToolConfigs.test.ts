import assert from 'node:assert/strict';

import { beforeEach, test } from 'vitest';

import i18n from '@/modules/i18n/config';
import { artifactOutcome, getToolConfig, sendMessageOutcome } from '@/modules/chat/tools/configs/toolConfigs';

beforeEach(async () => {
  await i18n.changeLanguage('ko');
});

// naru (docs/specs/claude-tools.md §4): readable rows for SendMessage, ListAgents and Artifact.

test('a SendMessage result reads as what happened to the message', () => {
  assert.deepEqual(sendMessageOutcome({ content: 'PreToolUse:SendMessage hook error: Done, not an error: naru:bbbb2222 "빌드" (x) is resting (no Claude process), so naru kept your message as a note.' }).title, '쉬는 대화라 쪽지로 남김');
  assert.equal(sendMessageOutcome({ content: 'Done, not an error: naru handed this to naru:bbbb2222; it starts on it now.' }).title, '일을 맡김');
  assert.equal(sendMessageOutcome({ content: 'Done, not an error: naru started a new conversation naru:cccc on this task.' }).title, '새 대화를 열어 맡김');
  assert.equal(sendMessageOutcome({ content: 'Not sent: too many' }).title, '보내지 않음');
  assert.equal(sendMessageOutcome({ content: [{ type: 'text', text: '{"success":true,"message":"“ping” → peer-1"}' }] }).title, '보냄');
  assert.equal(sendMessageOutcome({ content: '{"success":false,"message":"No agent named \'x\' is reachable."}', isError: true }).title, '못 보냄');
});

test('an Artifact result gives the page link and version', () => {
  const out = artifactOutcome({ content: 'Updated the Artifact at https://claude.ai/artifact/2Ux4pWThSaeKGGTFaf9VT8 (Version 2, version id 1795) with /tmp/x.html' });
  assert.equal(out.title, '고쳐 올림 · 2판');
  assert.equal(out.url, 'https://claude.ai/artifact/2Ux4pWThSaeKGGTFaf9VT8');
  assert.equal(artifactOutcome({ content: 'Published the Artifact at https://claude.ai/code/artifact/abc-1 (Version 1, x)' }).title, '올림 · 1판');
});

test('the rows say who it went to and which page (ko and en)', async () => {
  const send = getToolConfig('SendMessage').input;
  assert.equal(send.getValue?.({ to: 'naru-android-5a [2afa9a]', summary: '머지 가능' }), 'naru-android-5a');
  assert.equal(send.getSecondary?.({ to: 'x', summary: '머지 가능' }), '머지 가능');
  const page = getToolConfig('Artifact').input;
  assert.equal(page.getValue?.({ file_path: '/tmp/a/report.html' }), 'report.html');
  assert.equal(page.getValue?.({ action: 'quickstart', intent: 'other' }), '종류 고르기');
  assert.equal(getToolConfig('ListAgents').input.label, '대화 목록');

  await i18n.changeLanguage('en');
  assert.equal(sendMessageOutcome({ content: 'Done, not an error: naru handed this to naru:bbbb2222; it starts on it now.' }).title, 'Handed over');
  assert.equal(artifactOutcome({ content: 'Published the Artifact at https://claude.ai/code/artifact/abc-1 (Version 1, x)' }).title, 'Published · v1');
  assert.equal(getToolConfig('ListAgents').input.label, 'Chat list');
});
