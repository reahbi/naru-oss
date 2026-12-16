import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { agyQuotaResetMs, agyQuotaWarningIn, geminiRuntime } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';

/**
 * naru (2026-12-11): how agy over ACP stops at the quota, as seen in all ten stops
 * in its own logs since the ACP switch — the warning streamed as the answer's last
 * text, then a normal `end_turn`.
 */
const WARNING = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h25m3s.';

test('agy\'s quota warning is told apart from an answer that only talks about quotas', () => {
  assert.equal(agyQuotaWarningIn(`분석을 다시 시작했습니다.\n\n${WARNING}`), WARNING);
  assert.equal(agyQuotaWarningIn(`분석을 다시 시작했습니다. ${WARNING}`), WARNING);
  assert.equal(agyQuotaWarningIn('⚠️ Out of AI credits. Resets in 2h.'), '⚠️ Out of AI credits. Resets in 2h.');
  // Talking about quotas is not a stop.
  assert.equal(agyQuotaWarningIn('agy는 한도에 걸리면 "Individual quota reached"라고 말합니다.'), null);
  // A ⚠ earlier in the answer, followed by more text, is not agy's closing line.
  assert.equal(agyQuotaWarningIn(`⚠ 주의: quota 관련 코드입니다.\n\n${'설명 '.repeat(100)}`), null);
  assert.equal(agyQuotaWarningIn('⚠ 이 파일은 지우면 안 됩니다.'), null);
  assert.equal(agyQuotaWarningIn('정리했습니다.\n\n⚠ quota 설정을 확인하세요.'), null);
  assert.equal(agyQuotaWarningIn('⚠ RESOURCE_EXHAUSTED (code 429): Individual quota reached.'), '⚠ RESOURCE_EXHAUSTED (code 429): Individual quota reached.');
});

test('the reset agy names becomes an exact time', () => {
  const now = Date.parse('2026-12-11T08:09:55.000Z');
  assert.equal(agyQuotaResetMs(WARNING, now), now + ((4 * 60 + 25) * 60 + 3) * 1000);
  assert.equal(agyQuotaResetMs('Resets in 27m28s.', now), now + (27 * 60 + 28) * 1000);
  assert.equal(agyQuotaResetMs('Resets in 116h6m35s.', now), now + ((116 * 60 + 6) * 60 + 35) * 1000);
  assert.equal(agyQuotaResetMs('no time here', now), null);
});

/** A stand-in `agy acp` that hits the quota on its first run and answers on the next. */
function writeFakeAgy(dir: string): string {
  const script = path.join(dir, 'agy');
  const log = path.join(dir, 'prompts.jsonl');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] !== 'acp') process.exit(1);
const countFile = ${JSON.stringify(path.join(dir, 'runs'))};
const runIndex = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
fs.writeFileSync(countFile, String(runIndex));
const say = (line) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...line }) + '\\n');
const chunk = (text) => say({ method: 'session/update', params: { sessionId: 'conv-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
let buffer = '';
process.stdin.on('data', (data) => {
  buffer += data;
  let at;
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.method === 'initialize') say({ id: message.id, result: { protocolVersion: 1 } });
    else if (message.method === 'session/new') say({ id: message.id, result: { sessionId: 'conv-1' } });
    else if (message.method === 'session/prompt') {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ run: runIndex, method: message.method, text: message.params.prompt[0].text }) + '\\n');
      if (runIndex === 1) {
        chunk('미토스 분석을 다시 시작했습니다.');
        chunk(${JSON.stringify(`\n\n${WARNING}`)});
      } else {
        chunk('종합 계획서를 다 썼습니다.');
      }
      say({ id: message.id, result: { stopReason: 'end_turn' } });
    } else if (message.id !== undefined) {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ run: runIndex, method: message.method, sessionId: message.params && message.params.sessionId }) + '\\n');
      say({ id: message.id, result: {} });
    }
  }
});
`);
  fs.chmodSync(script, 0o755);
  return script;
}

function readLog(dir: string) {
  return fs.readFileSync(path.join(dir, 'prompts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

test('a quota stop that agy ends as a normal turn moves to the next account and carries on with "이어서"', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-quota-'));
  const previous = process.env.AGY_PATH;
  process.env.AGY_PATH = writeFakeAgy(dir);
  const sent: any[] = [];
  const rotations: any[] = [];
  const settled: any[] = [];
  try {
    await geminiRuntime.run('보안 계획을 검증해 줘', { projectPath: dir, cwd: dir, model: 'gemini-4-neon' }, { send: (m: any) => sent.push(m) }, {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => 'gemini-4-neon',
      tryRotateOnLimit: async (input: any) => {
        rotations.push(input);
        return { rotated: true, fromAlias: 'work_1', toAlias: 'work_2', toAccountId: 'acc-2031' };
      },
      turn: { settled: (info: any) => settled.push(info) },
    } as any);

    // The limit was seen, with agy's own reset time.
    assert.equal(rotations.length, 1);
    assert.ok(Math.abs(rotations[0].resetsAtMs - (Date.now() + ((4 * 60 + 25) * 60 + 3) * 1000)) < 10_000);

    // The second run resumes the same conversation and only asks it to carry on.
    const prompts = readLog(dir).filter((line) => line.method === 'session/prompt');
    assert.deepEqual(prompts.map((line) => line.run), [1, 2]);
    assert.match(prompts[0].text, /보안 계획을 검증해 줘/);
    assert.ok(['이어서', 'Continue'].includes(prompts[1].text), prompts[1].text);
    const resumed = readLog(dir).find((line) => line.run === 2 && line.method === 'session/resume');
    assert.equal(resumed?.sessionId, 'conv-1');

    // The user sees the switch, the answer goes on in a new bubble, and the turn ends well.
    assert.ok(sent.some((m) => m.kind === 'status' && /work_1 계정이 한도에 닿아 work_2 계정으로 바꿔서 이어 가요|The work_1 account reached its limit\. Continuing on the work_2 account\./.test(m.text)));
    const deltas = sent.filter((m) => m.kind === 'stream_delta');
    assert.notEqual(deltas[0].id, deltas.at(-1).id);
    assert.ok(!sent.some((m) => m.kind === 'error'));
    assert.equal(sent.at(-1).kind, 'complete');
    assert.equal(sent.at(-1).exitCode, 0);
    assert.equal(settled.length, 0);
  } finally {
    if (previous === undefined) delete process.env.AGY_PATH; else process.env.AGY_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with no account left, the quota stop is reported as a limit with agy\'s reset time so naru resumes then', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-quota-'));
  const previous = process.env.AGY_PATH;
  process.env.AGY_PATH = writeFakeAgy(dir);
  const sent: any[] = [];
  const settled: any[] = [];
  try {
    await assert.rejects(geminiRuntime.run('보안 계획을 검증해 줘', { projectPath: dir, cwd: dir, model: 'gemini-4-neon' }, { send: (m: any) => sent.push(m) }, {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => 'gemini-4-neon',
      tryRotateOnLimit: async () => ({ rotated: false, soonestReset: null }),
      turn: { settled: (info: any) => settled.push(info) },
    } as any), /Individual quota reached/);

    assert.equal(readLog(dir).filter((line) => line.method === 'session/prompt').length, 1);
    assert.equal(settled.length, 1);
    assert.equal(settled[0].limit.stopped, true);
    assert.ok(Math.abs(settled[0].limit.resetsAtMs - (Date.now() + ((4 * 60 + 25) * 60 + 3) * 1000)) < 10_000);
    assert.equal(sent.at(-1).kind, 'complete');
    assert.equal(sent.at(-1).exitCode, 1);
  } finally {
    if (previous === undefined) delete process.env.AGY_PATH; else process.env.AGY_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
