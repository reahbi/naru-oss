import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';
import { sessionFlowLine } from '@/modules/sidebar/utils/sessionFlowLine';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.2): one muted line under each
 * session title — "where has it got to" — from the server's `flow` field.
 * "정할 것" is orange; a schedule reads "예약 · 내일 08:00"; a row from a
 * computer on older code (no field) draws no line.
 */

vi.mock('@/modules/sidebar/SessionOptions', () => ({ default: () => null }));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');

/** Interpolates like i18next with the en defaults, so the assertions read the English line. */
const t = ((key: string, options?: Record<string, unknown>) => {
  const template = String(options?.defaultValue ?? key);
  return template.replace(/{{(\w+)}}/g, (_match, name: string) => String(options?.[name] ?? ''));
}) as unknown as SidebarProjectListProps['t'];
const NOW = new Date(2026, 10, 4, 10, 0);
const noop = () => {};
const PROJECT = { projectId: 'project-1', name: 'project-1', displayName: 'project one', fullPath: '/tmp/project-1', sessions: [] } as unknown as Project;

const renderRow = (flow: unknown) => render(
  React.createElement(SidebarSessionItem, {
    project: PROJECT,
    session: { id: 's1', summary: 'session one', lastActivity: '2026-11-01T09:00:00.000Z', __provider: 'claude', ...(flow ? { flow } : {}) } as unknown as SessionWithProvider,
    selectedSession: null,
    isProcessing: false,
    hasBackgroundWork: false,
    needsAttention: false,
    currentTime: NOW,
    isEditing: false,
    renameDraft: '',
    onRenameDraftChange: noop,
    onStartEditingSession: noop,
    onCancelEditingSession: noop,
    onSaveEditingSession: noop,
    onProjectSelect: noop,
    onSessionSelect: noop,
    onDeleteSession: noop,
    onArchiveSession: noop,
    isSelecting: false,
    isChecked: false,
    onToggleSessionSelected: noop,
    t,
  }),
);

test('the line is drawn under the title, muted, wraps to two lines and shows all of it on hover; 정할 것 is orange', () => {
  const status = renderRow({ status: 'idle', waiting: null, line: '로그인 수정 끝', lineKind: 'status', lineText: '로그인 수정 끝', scheduledAt: null, at: null });
  const line = status.container.querySelector('[data-naru="session-flow-line"]');
  assert.ok(line);
  assert.equal(line.textContent, '로그인 수정 끝');
  assert.ok(line.className.includes('line-clamp-2') && line.className.includes('text-[12.5px]') && line.className.includes('text-muted-foreground'));
  assert.ok(!line.className.includes('truncate'), 'not cut to one line any more');
  assert.equal(line.getAttribute('title'), '로그인 수정 끝', 'the whole line on hover');
  status.unmount();

  const decide = renderRow({ status: 'idle', waiting: 'confirm', line: '정할 것: main 배포할지', lineKind: 'decide', lineText: 'main 배포할지', scheduledAt: null, at: null });
  const decideLine = decide.container.querySelector('[data-naru="session-flow-line"]');
  assert.equal(decideLine?.textContent, 'To decide: main 배포할지');
  assert.ok(decideLine?.className.includes('text-orange-600'));
  decide.unmount();

  const old = renderRow(null);
  assert.equal(old.container.querySelector('[data-naru="session-flow-line"]'), null, 'an old computer sends no field: no line');
});

test('each kind reads in the screen language; a schedule shows only its time', () => {
  const tomorrow = new Date(2026, 10, 5, 8, 0).toISOString();
  assert.deepEqual(sessionFlowLine({ lineKind: 'scheduled', lineText: '내일 08:00 · README', scheduledAt: tomorrow }, NOW, t), { text: 'Scheduled · Tomorrow 08:00', tone: 'muted' });
  assert.equal(sessionFlowLine({ lineKind: 'scheduled', scheduledAt: tomorrow, repeat: { kind: 'daily', time: '08:00' } }, NOW, t)?.text, 'Scheduled · Daily 08:00');
  assert.equal(sessionFlowLine({ lineKind: 'scheduled', scheduledAt: tomorrow, repeat: { kind: 'weekdays', time: '08:00' } }, NOW, t)?.text, 'Scheduled · Weekdays 08:00');
  assert.equal(sessionFlowLine({ lineKind: 'scheduled', scheduledAt: new Date(2026, 10, 4, 22, 0).toISOString() }, NOW, t)?.text, 'Scheduled · 22:00');
  assert.equal(sessionFlowLine({ lineKind: 'running', lineText: '테스트 고쳐줘' }, NOW, t)?.text, 'Working: 테스트 고쳐줘');
  assert.equal(sessionFlowLine({ lineKind: 'running', lineText: null }, NOW, t)?.text, 'Working');
  assert.deepEqual(sessionFlowLine({ lineKind: 'mine', lineText: '어느 브랜치에 올릴까요?' }, NOW, t), { text: '어느 브랜치에 올릴까요?', tone: 'mine' });
  assert.equal(sessionFlowLine({ lineKind: 'preview', lineText: '' }, NOW, t), null);
  assert.equal(sessionFlowLine({ lineKind: 'later' as never, line: '새 종류 줄' }, NOW, t)?.text, '새 종류 줄', 'a newer kind falls back to the Korean line');
  assert.equal(sessionFlowLine(null, NOW, t), null);
});
