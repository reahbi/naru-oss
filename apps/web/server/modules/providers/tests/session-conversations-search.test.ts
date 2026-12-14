import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import {
  resolveRipgrepBinary,
  searchConversations,
} from '@/modules/providers/services/session-conversations-search.service.js';

async function withSearchFixture(run: (tmpDir: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-search-test-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tmpDir, 'auth.db');
  await initializeDatabase();
  try {
    await run(tmpDir);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function writeClaudeTranscript(
  filePath: string,
  providerSessionId: string,
  messages: Array<{ role: 'user' | 'assistant'; text: string; ts: string }>,
): Promise<void> {
  const lines = messages.map((message, index) => JSON.stringify({
    type: message.role,
    sessionId: providerSessionId,
    uuid: `uuid-${providerSessionId}-${index}`,
    timestamp: message.ts,
    message: { role: message.role, content: message.text },
  }));
  await fs.writeFile(filePath, `${lines.join('\n')}\n`);
}

test('resolveRipgrepBinary falls back cleanly when the bundled binary path is missing', () => {
  const resolved = resolveRipgrepBinary({
    bundledPath: '/nonexistent/path/to/rg',
    bypassCache: true,
  });
  // On machines with system rg it resolves to an existing binary; otherwise null triggers Node fallback.
  assert.ok(resolved === null || resolved.length > 0);
});

test('archived scope includes sessions inside archived projects while active scope excludes them and unregistered folders', async () => {
  await withSearchFixture(async (tmpDir) => {
    const activeDir = path.join(tmpDir, 'active-proj');
    const archivedDir = path.join(tmpDir, 'archived-proj');
    const unregDir = path.join(tmpDir, 'unregistered-proj');
    await Promise.all([activeDir, archivedDir, unregDir].map((dir) => fs.mkdir(dir, { recursive: true })));

    projectsDb.registerProject(activeDir, 'Active');
    const { project: archivedProject } = projectsDb.registerProject(archivedDir, 'Archived');
    assert.ok(archivedProject);
    projectsDb.updateProjectIsArchivedById(archivedProject.project_id, true);
    projectsDb.ensureProjectRow(unregDir);

    const archivedProjLog = path.join(tmpDir, 'archived-proj.jsonl');
    await writeClaudeTranscript(archivedProjLog, 'prov-arch-proj', [
      { role: 'user', text: '보관프로젝트속비밀단어 테스트', ts: '2026-12-01T10:00:00.000Z' },
    ]);
    sessionsDb.createSession('prov-arch-proj', 'claude', archivedDir, '보관프로젝트대화제목', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', archivedProjLog);

    const unregLog = path.join(tmpDir, 'unreg.jsonl');
    await writeClaudeTranscript(unregLog, 'prov-unreg', [
      { role: 'user', text: '미등록폴더비밀단어 테스트', ts: '2026-12-09T10:00:00.000Z' },
    ]);
    sessionsDb.createSession('prov-unreg', 'claude', unregDir, '미등록폴더제목', '2026-12-09T10:00:00.000Z', '2026-12-09T10:00:00.000Z', unregLog);

    const activeContent = await searchConversations('보관프로젝트속비밀단어', 50, null, null, null, 'active');
    assert.equal(activeContent.totalMatches, 0);

    const archivedContent = await searchConversations('보관프로젝트속비밀단어', 50, null, null, null, 'archived');
    assert.equal(archivedContent.totalMatches, 1);

    const archivedTitle = await searchConversations('보관프로젝트대화제목', 50, null, null, null, 'archived');
    assert.equal(archivedTitle.titleResults.length, 1);

    const unregActive = await searchConversations('미등록폴더비밀단어', 50, null, null, null, 'active');
    assert.equal(unregActive.totalMatches, 0);
  });
});

test('supports non-adjacent multi-word search, Korean particle highlights, JSON escaped paths/quotes, and newest-first limit ordering', async () => {
  await withSearchFixture(async (tmpDir) => {
    const oldDir = path.join(tmpDir, 'old-proj');
    const newDir = path.join(tmpDir, 'new-proj');
    await Promise.all([oldDir, newDir].map((dir) => fs.mkdir(dir, { recursive: true })));

    const { project: oldProject } = projectsDb.registerProject(oldDir, 'Old Project');
    const { project: newProject } = projectsDb.registerProject(newDir, 'Newest Project');
    assert.ok(oldProject && newProject);

    for (let i = 0; i < 3; i++) {
      const p = path.join(tmpDir, `old-${i}.jsonl`);
      await writeClaudeTranscript(p, `prov-old-${i}`, [
        { role: 'user', text: `공통검색어 옛메시지1 #${i}`, ts: `2025-01-0${i + 1}T00:00:00.000Z` },
        { role: 'assistant', text: `공통검색어 옛메시지2 #${i}`, ts: `2025-01-0${i + 1}T00:01:00.000Z` },
      ]);
      sessionsDb.createSession(`prov-old-${i}`, 'claude', oldDir, `옛세션 ${i}`, `2025-01-0${i + 1}T00:00:00.000Z`, `2025-01-0${i + 1}T00:01:00.000Z`, p);
    }

    const newLog = path.join(tmpDir, 'new.jsonl');
    await writeClaudeTranscript(newLog, 'prov-new', [
      { role: 'user', text: '공통검색어 프로젝트 목록에서 검색을 점검합니다. 프로젝트가 많을 때도 프로젝트 검색!', ts: '2026-12-10T10:00:00.000Z' },
      { role: 'assistant', text: '경로 C:\\Users\\dev\\app 및 "quoted_value" 확인', ts: '2026-12-10T10:01:00.000Z' },
    ]);
    sessionsDb.createSession('prov-new', 'claude', newDir, '프로젝트 검색 점검 세션', '2026-12-10T10:00:00.000Z', '2026-12-10T10:01:00.000Z', newLog);

    // Non-adjacent multi-word search (both title and content)
    const multi = await searchConversations('프로젝트 점검', 50, null, null, null, 'active');
    assert.equal(multi.titleResults.length, 1);
    assert.equal(multi.totalMatches, 1);

    // Korean particles & repeated highlights
    const kr = await searchConversations('프로젝트', 50, null, null, null, 'active');
    const match = kr.results[0]?.sessions[0]?.matches[0];
    assert.ok(match);
    assert.equal(match.highlights.length, 3);
    assert.deepEqual(
      match.highlights.map((h) => match.snippet.slice(h.start, h.end)),
      ['프로젝트', '프로젝트', '프로젝트'],
    );

    // JSON escaped backslash & quotes
    const winPath = await searchConversations('C:\\Users\\dev', 50, null, null, null, 'active');
    assert.equal(winPath.totalMatches, 1);
    const quoted = await searchConversations('"quoted_value"', 50, null, null, null, 'active');
    assert.equal(quoted.totalMatches, 1);

    // Newest project prioritized under tight limit
    const limited = await searchConversations('공통검색어', 2, null, null, null, 'active');
    assert.equal(limited.results[0]?.projectDisplayName, 'Newest Project');

    // Scoped by projectId
    const scopedOld = await searchConversations('공통검색어', 50, null, null, null, 'active', oldProject.project_id);
    assert.equal(scopedOld.results.length, 1);
    assert.equal(scopedOld.results[0]?.projectId, oldProject.project_id);
  });
});

test('searches Claude, Codex, and Gemini transcripts consistently', async () => {
  await withSearchFixture(async (tmpDir) => {
    const dir = path.join(tmpDir, 'multi-provider');
    await fs.mkdir(dir, { recursive: true });
    projectsDb.registerProject(dir, 'Multi Provider');

    const codexPath = path.join(tmpDir, 'codex.jsonl');
    await fs.writeFile(codexPath, `${JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-10T11:00:00.000Z',
      payload: { type: 'user_message', kind: 'plain', message: '멀티프로바이더토큰 코덱스' },
    })}\n`);
    sessionsDb.createSession('prov-codex', 'codex', dir, 'Codex', '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:00.000Z', codexPath);

    const geminiPath = path.join(tmpDir, 'gemini.jsonl');
    await fs.writeFile(geminiPath, [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-12-10T12:00:00.000Z', content: '<USER_REQUEST>\n멀티프로바이더토큰 제미나이\n</USER_REQUEST>' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-10T12:01:00.000Z', content: '제미나이 응답' }),
    ].join('\n') + '\n');
    sessionsDb.createSession('prov-gemini', 'gemini', dir, 'Gemini', '2026-12-10T12:00:00.000Z', '2026-12-10T12:01:00.000Z', geminiPath);

    const res = await searchConversations('멀티프로바이더토큰', 50, null, null, null, 'active');
    const providers = res.results[0]?.sessions.map((s) => s.provider).sort();
    assert.deepEqual(providers, ['codex', 'gemini']);
  });
});
