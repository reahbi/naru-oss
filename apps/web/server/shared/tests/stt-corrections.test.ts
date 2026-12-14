import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { applySttCorrections, parseUserCorrections } from '@/shared/stt-corrections.js';

const none = { userRules: [] };

test('commit and: adds the dropped push', () => {
  assert.equal(applySttCorrections('commit and 해줘', none), 'commit and push 해줘');
  assert.equal(applySttCorrections('Commit and.', none), 'Commit and push.');
  assert.equal(applySttCorrections('이 상황으로 컴밋 앤 해줘', none), '이 상황으로 커밋 앤 푸시 해줘');
  assert.equal(applySttCorrections('커밋 앤드', none), '커밋 앤드 푸시');
});

test('commit and push already whole: left alone', () => {
  for (const text of ['commit and push 해줘', '커밋 앤 푸시해줘', '커밋 앤드 푸쉬', '커밋푸쉬 업데이트실어줘', '커밋 엔진 설정']) {
    assert.equal(applySttCorrections(text, none), text.replace('컴밋', '커밋'));
  }
  assert.equal(applySttCorrections('commit android', none), 'commit android');
});

test('generic spelling fixes', () => {
  assert.equal(applySttCorrections('이 상황으로 컴밋 앤 푸시해줘.', none), '이 상황으로 커밋 앤 푸시해줘.');
  assert.equal(applySttCorrections('잠간도 먹지 않고', none), '잠깐도 먹지 않고');
});

test('user list: whole words, any spacing, particles kept', () => {
  const userRules = parseUserCorrections(JSON.stringify([
    { heard: ['나로 안드로이드'], said: '나루 안드로이드' },
    { heard: ['보라 시시', '보라시트'], said: '보라 시트' },
    { heard: '아크미', said: 'ACME' },
    { heard: 'sdarp', said: 'S$&' },
  ]));
  const fix = (text: string) => applySttCorrections(text, { userRules });
  assert.equal(fix('어 지금 나로 안드로이드 보낼 게 있어.'), '어 지금 나루 안드로이드 보낼 게 있어.');
  assert.equal(fix('나로안드로이드로 보내'), '나루 안드로이드로 보내');
  assert.equal(fix('어 그냥 보라 시시야.'), '어 그냥 보라 시트야.');
  assert.equal(fix('그 보라시트의 브랜치'), '그 보라 시트의 브랜치');
  assert.equal(fix('아크미 프로젝트에서'), 'ACME 프로젝트에서');
  assert.equal(fix('SDARP'), 'S$&');
  assert.equal(fix('sdarpx'), 'sdarpx');
});

test('bad or missing user file: built-in rules still apply', () => {
  assert.deepEqual(parseUserCorrections('not json'), []);
  assert.deepEqual(parseUserCorrections('{"heard":"a"}'), []);
  const missing = path.join(os.tmpdir(), `naru-stt-missing-${process.pid}.json`);
  assert.equal(applySttCorrections('컴밋', { file: missing }), '커밋');
});

test('user file is re-read after it changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-stt-'));
  const file = path.join(dir, 'stt-corrections.json');
  fs.writeFileSync(file, JSON.stringify([{ heard: '아크미', said: 'ACME' }]));
  assert.equal(applySttCorrections('아크미', { file }), 'ACME');
  fs.writeFileSync(file, JSON.stringify([{ heard: '아크미', said: '애크미' }]));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(applySttCorrections('아크미', { file }), '애크미');
  fs.rmSync(dir, { recursive: true, force: true });
});
