'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHelper } = require('../plugin/com.naru.deck.sdPlugin/bin/helper');
const { createFront, desktopCommand } = require('../plugin/com.naru.deck.sdPlugin/bin/front');

test('helper: alive only with a recent heartbeat; a request file in, one word out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-helper-'));
  try {
    const helper = createHelper({ dir, timeoutMs: 1000, pollMs: 10 });
    assert.equal(helper.available(), false, 'no heartbeat yet');
    fs.writeFileSync(path.join(dir, 'alive'), new Date(Date.now() - 60_000).toISOString());
    assert.equal(helper.available(), false, 'a stale heartbeat');
    fs.writeFileSync(path.join(dir, 'alive'), new Date().toISOString());
    assert.equal(helper.available(), true);
    // A fake helper: answers the first whole request it sees.
    const seen = [];
    const timer = setInterval(() => {
      for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.req'))) {
        seen.push(fs.readFileSync(path.join(dir, name), 'utf8'));
        fs.writeFileSync(path.join(dir, name.replace(/\.req$/, '.res')), 'front');
        fs.unlinkSync(path.join(dir, name));
      }
    }, 5);
    assert.equal(await helper.ask('front\t업무프로그램\t'), 'front');
    clearInterval(timer);
    assert.deepEqual(seen, ['front\t업무프로그램\t']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['alive'], 'nothing left behind');
    assert.equal(await createHelper({ dir, timeoutMs: 60, pollMs: 10 }).ask('desktop'), null, 'no answer in time');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['alive'], 'an unanswered request is taken back');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('front: with the helper, switching and Win+D go to it; a missing window still starts the program here', async () => {
  const asked = [];
  const answers = { front: 'front', desktop: 'desktop', none: 'none' };
  let next = 'front';
  const helper = { available: () => true, ask: async (line) => { asked.push(line); return answers[next]; } };
  const runs = [];
  const run = (c, a) => { runs.push(a); const e = new EventEmitter(); setTimeout(() => e.emit('close', 0), 1); return e; };
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const press = createFront({ platform: 'win32', run, helper });
  press({ path: 'C:\\k\\KakaoTalk.exe', window: '카카오톡' });
  await tick();
  assert.deepEqual(asked, ['front\tC:\\k\\KakaoTalk.exe\t카카오톡']);
  assert.equal(runs.length, 0, 'the helper brought it forward');
  next = 'none';
  press({ path: 'C:\\k\\KakaoTalk.exe' });
  await tick();
  assert.equal(runs.length, 1, 'no window: front.ps1 starts it with normal rights');
  press({}, { onlyFront: true, target: '업무프로그램' });
  await tick();
  assert.equal(runs.length, 1, 'a window key never starts anything');
  next = 'desktop';
  createFront({ platform: 'win32', run, helper, commandOf: desktopCommand })({});
  await tick();
  assert.equal(asked.at(-1), 'desktop');
  assert.equal(runs.length, 1);
  // Helper not running: the old way.
  createFront({ platform: 'win32', run, helper: { available: () => false } })({ path: 'C:\\e\\msedge.exe' });
  await tick();
  assert.equal(runs.length, 2);
});
