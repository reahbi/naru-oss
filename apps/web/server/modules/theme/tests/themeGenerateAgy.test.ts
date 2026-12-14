import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import { AGY_PICTURE_SYSTEM, agyPictureText, findAgyPictures, generateWithAgy, pictureFromReply, pictureToolAllowed } from '../theme.generate.agy.js';

// docs/specs/theme-pictures.md §4-A (2026-12-10): one agy run per picture, the file read back from its folder.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-test-'));
const jpeg = () => sharp({ create: { width: 48, height: 27, channels: 3, background: '#a0c4ff' } }).jpeg().toBuffer();

test('findAgyPictures: the conversation folder and its helpers, newest first, nothing older than the run', async () => {
  const brain = tmp();
  fs.mkdirSync(path.join(brain, 'conv-111111', '.system_generated', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(brain, 'conv-111111', '.system_generated', 'subagents', 'help-222222.json'), '{}');
  fs.mkdirSync(path.join(brain, 'help-222222'));
  fs.mkdirSync(path.join(brain, 'other-333333'));
  const old = path.join(brain, 'conv-111111', 'old_1.jpg');
  fs.writeFileSync(old, 'x');
  fs.utimesSync(old, new Date(1_000_000), new Date(1_000_000));
  const since = Date.now();
  fs.writeFileSync(path.join(brain, 'help-222222', 'cat_2.jpg'), 'x');
  fs.writeFileSync(path.join(brain, 'other-333333', 'not_mine.jpg'), 'x');
  fs.writeFileSync(path.join(brain, 'conv-111111', 'notes.md'), 'x');
  const found = findAgyPictures(brain, 'conv-111111', since);
  assert.deepEqual(found.map((file) => path.basename(file)), ['cat_2.jpg']);
  assert.deepEqual(findAgyPictures(brain, '../escape', since), [], 'a strange id reads nothing');
});

test('pictureFromReply: only a path inside agy\'s folders or the run folder', () => {
  const brain = tmp();
  const inside = path.join(brain, 'conv-1', 'a.png');
  fs.mkdirSync(path.dirname(inside));
  fs.writeFileSync(inside, 'x');
  assert.equal(pictureFromReply(`Saved: ${inside}`, [brain]), inside);
  assert.equal(pictureFromReply('Saved: /etc/hosts.png', [brain]), null);
  assert.equal(pictureFromReply(`Saved: ${inside}`, [brain], Date.now() + 60_000), null, 'nothing older than the run');
});

test('pictureToolAllowed: the image helper and reading the reference; not a browser, shell or another helper', () => {
  assert.ok(pictureToolAllowed({ name: 'invoke_subagent', args: { TypeName: 'image-generator', Role: 'Image Generator' } }));
  assert.ok(pictureToolAllowed({ name: 'generate_image' }));
  assert.ok(pictureToolAllowed({ name: 'view_file' }));
  assert.ok(!pictureToolAllowed({ name: 'invoke_subagent', args: { TypeName: 'browser', Role: 'Browser agent' } }));
  assert.ok(!pictureToolAllowed({ name: 'run_command' }));
  assert.ok(!pictureToolAllowed({ name: 'browser_navigate' }));
  assert.ok(!pictureToolAllowed({ title: 'Run aside repl' }));
});

test('agyPictureText and instructions: references by path, the shape in words, pictures only', () => {
  const text = agyPictureText({ prompt: 'A cat. no text', aspectRatio: '16:9', references: [] }, ['/tmp/r/reference-1.png']);
  assert.match(text, /^Reference picture: \/tmp\/r\/reference-1\.png\nRedraw from the reference/);
  assert.match(text, /Picture: A cat\. no text\nShape: wide 16:9 landscape format\./);
  assert.match(AGY_PICTURE_SYSTEM, /Never open a browser, never run shell commands, never use skills, Google Flow/);
});

test('generateWithAgy: a run in a temporary folder, permissions refused, the picture back as PNG, the folder removed', async () => {
  const brain = tmp();
  let room = '';
  let refused: string | null = 'not asked';
  const start = async (options: Parameters<NonNullable<Parameters<typeof generateWithAgy>[1]>['start'] & {}>[0]) => {
    room = options.cwd;
    assert.equal(options.systemAppend, AGY_PICTURE_SYSTEM);
    assert.deepEqual(options.mcpServers, []);
    const text = String(options.prompt[0].text);
    assert.match(text, /reference-1\.png/);
    assert.ok(fs.existsSync(path.join(room, 'reference-1.png')), 'the reference is copied into the run folder');
    refused = await options.onPermission({ toolCall: { title: 'run_command' }, options: [{ optionId: 'allow', kind: 'allow_once' }] });
    fs.mkdirSync(path.join(brain, 'sess-abcdef'), { recursive: true });
    fs.writeFileSync(path.join(brain, 'sess-abcdef', 'cat_1.jpg'), await jpeg());
    options.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
    return { sessionId: 'sess-abcdef', done: Promise.resolve({ stopReason: 'end_turn', usage: null }), steer: async () => false, cancel: async () => undefined, close: () => undefined };
  };
  const picture = await generateWithAgy({ prompt: 'A cat', aspectRatio: '1:1', references: [await jpeg()] }, { cliPath: '/fake/agy', start, brainDir: brain });
  assert.equal((await sharp(picture).metadata()).format, 'png');
  assert.equal(refused, null, 'every permission request is refused');
  assert.ok(!fs.existsSync(room), 'the run folder is removed');

  const empty = async () => ({ sessionId: 'sess-nothing', done: Promise.resolve({ stopReason: 'end_turn', usage: null }), steer: async () => false, cancel: async () => undefined, close: () => undefined });
  await assert.rejects(generateWithAgy({ prompt: 'A cat', aspectRatio: null, references: [] }, { cliPath: '/fake/agy', start: empty, brainDir: brain }), /did not return a picture/);
  await assert.rejects(generateWithAgy({ prompt: 'A cat', aspectRatio: null, references: [] }, { cliPath: null, start: empty, brainDir: brain }), /not installed/);

  // A run that reaches for another tool (e.g. a skill sending it to Google Flow in a browser) is stopped.
  let strayCancelled = false;
  const stray = async (options: { onUpdate: (u: Record<string, unknown>) => void }) => {
    setTimeout(() => options.onUpdate({ sessionUpdate: 'tool_call', name: 'invoke_subagent', args: { TypeName: 'browser' } }), 5);
    return { sessionId: 'sess-stray0', done: new Promise<never>(() => undefined), steer: async () => false, cancel: async () => { strayCancelled = true; }, close: () => undefined };
  };
  await assert.rejects(generateWithAgy({ prompt: 'A cat', aspectRatio: null, references: [] }, { cliPath: '/fake/agy', start: stray as never, brainDir: brain }), /tried to use invoke_subagent/);
  assert.ok(strayCancelled);

  let cancelled = false;
  const slow = async () => ({ sessionId: 'sess-slow00', done: new Promise<never>(() => undefined), steer: async () => false, cancel: async () => { cancelled = true; }, close: () => undefined });
  await assert.rejects(generateWithAgy({ prompt: 'A cat', aspectRatio: null, references: [] }, { cliPath: '/fake/agy', start: slow as never, brainDir: brain, timeoutMs: 30 }), /longer than four minutes/);
  assert.ok(cancelled, 'a run past the limit is cancelled');
});
