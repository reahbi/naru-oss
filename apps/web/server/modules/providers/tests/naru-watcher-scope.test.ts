import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  createRegisteredClaudeFolderFilter,
  createWatcherIgnoredMatcher,
} from '@/modules/providers/services/sessions-watcher.service.js';
import { encodeClaudeProjectFolder } from '@/modules/providers/index.js';

// naru (M3, multi-machine §4): the Claude watcher follows registered projects only.
const root = path.join('/home', 'me', '.claude', 'projects');

test('Claude folder names encode every non-alphanumeric character as -', () => {
  assert.equal(encodeClaudeProjectFolder('/Users/me/Documents/my.repo'), '-Users-me-Documents-my-repo');
  assert.equal(encodeClaudeProjectFolder('C:\\Users\\me\\naru-scratch'), 'C--Users-me-naru-scratch');
});

test('only allowed top-level folders are watched; the root itself always is', () => {
  const allowed = new Set([encodeClaudeProjectFolder('/Users/me/work')]);
  const ignored = createWatcherIgnoredMatcher(root, (name) => allowed.has(name));
  assert.equal(ignored(root), false, 'root');
  assert.equal(ignored(path.join(root, '-Users-me-work')), false, 'registered folder');
  assert.equal(ignored(path.join(root, '-Users-me-work', 'a.jsonl')), false, 'its transcripts');
  assert.equal(ignored(path.join(root, '-private-tmp-test')), true, 'unregistered folder');
  assert.equal(ignored(path.join(root, '-private-tmp-test', 'b.jsonl')), true, 'its transcripts');
  assert.equal(ignored(path.join(root, '-Users-me-work', 'subagents', 'x.jsonl')), true, 'stock ignore rules still apply');
});

test('without a filter everything under the root is watched (stock)', () => {
  const ignored = createWatcherIgnoredMatcher(root);
  assert.equal(ignored(path.join(root, '-private-tmp-test', 'b.jsonl')), false);
});

// naru: a session that `cd`s below its project root — a git worktree under
// `.claude/worktrees/`, or any subdirectory — has its transcript moved by the
// CLI into a folder named after that deeper path. Leaving it unwatched made
// the conversation go quiet mid-turn.
test('folders below a registered project are watched too', () => {
  const allows = createRegisteredClaudeFolderFilter([encodeClaudeProjectFolder('/Users/me/work')]);
  assert.equal(allows('-Users-me-work'), true, 'the project itself');
  assert.equal(allows(encodeClaudeProjectFolder('/Users/me/work/.claude/worktrees/polish')), true, 'a worktree inside it');
  assert.equal(allows(encodeClaudeProjectFolder('/Users/me/work/apps/web')), true, 'a subdirectory');
  assert.equal(allows('-Users-me-workshop'), false, 'a sibling whose name merely starts the same');
  assert.equal(allows('-Users-me-other'), false, 'an unrelated project');
});

test('the ignore matcher follows the registered-folder filter into worktrees', () => {
  const allows = createRegisteredClaudeFolderFilter([encodeClaudeProjectFolder('/Users/me/work')]);
  const ignored = createWatcherIgnoredMatcher(root, allows);
  const worktreeFolder = encodeClaudeProjectFolder('/Users/me/work/.claude/worktrees/polish');
  assert.equal(ignored(path.join(root, worktreeFolder, 'a.jsonl')), false);
  assert.equal(ignored(path.join(root, '-Users-me-workshop', 'a.jsonl')), true);
});
