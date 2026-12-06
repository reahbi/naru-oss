import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import { revealSessionInSidebar } from '@/modules/sidebar/utils/revealSession';

/**
 * naru: a key or the wheel moved to another session — the sidebar shows where.
 * jsdom lays nothing out, so the list is 400px tall by decree and every row
 * says where it is.
 */
type Scrolled = Array<{ what: string; block: string }>;
let scrolled: Scrolled = [];
let list: HTMLElement;

const place = (element: HTMLElement, top: number, height: number) => {
  element.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 280, width: 280, x: 0, y: top, toJSON: () => ({}) });
};

function addProject(projectId: string, top: number, sessions: Array<{ id: string; top: number }>) {
  const project = document.createElement('div');
  project.dataset.naruProjectRow = projectId;
  place(project, top, 44 + sessions.length * 50);
  project.scrollIntoView = (options) => scrolled.push({ what: `project:${projectId}`, block: (options as ScrollIntoViewOptions).block ?? '' });
  for (const session of sessions) addSession(project, session.id, session.top);
  list.appendChild(project);
  return project;
}

function addSession(project: HTMLElement, id: string, top: number) {
  const row = document.createElement('a');
  row.setAttribute('href', `/session/${id}`);
  place(row, top, 50);
  row.scrollIntoView = (options) => scrolled.push({ what: `session:${id}`, block: (options as ScrollIntoViewOptions).block ?? '' });
  project.appendChild(row);
}

beforeEach(() => {
  vi.useFakeTimers();
  scrolled = [];
  list = document.createElement('div');
  list.style.overflowY = 'auto';
  Object.defineProperty(list, 'scrollHeight', { value: 2000 });
  Object.defineProperty(list, 'clientHeight', { value: 400 });
  place(list, 100, 400); // the list shows y 100–500
  document.body.appendChild(list);
});

afterEach(() => {
  vi.useRealTimers();
  list.remove();
});

test('a row already in full view is left where it is', () => {
  addProject('p', 100, [{ id: 'seen', top: 200 }]);
  revealSessionInSidebar('seen', 'p');
  vi.runAllTimers();
  assert.deepEqual(scrolled, []);
});

test('a row below the fold, above it, or under the sticky project name is brought to the middle', () => {
  addProject('p', 100, [{ id: 'below', top: 480 }, { id: 'above', top: 20 }, { id: 'under-header', top: 120 }]);
  for (const id of ['below', 'above', 'under-header']) {
    scrolled = [];
    revealSessionInSidebar(id, 'p');
    vi.runAllTimers();
    assert.deepEqual(scrolled[0], { what: `session:${id}`, block: 'center' }, id);
  }
});

test('the row of a project that opens a moment later is waited for', () => {
  const project = addProject('p', 900, []);
  revealSessionInSidebar('late', 'p');
  vi.advanceTimersByTime(120);
  assert.deepEqual(scrolled, []);
  addSession(project, 'late', 950);
  vi.advanceTimersByTime(60);
  assert.deepEqual(scrolled, [{ what: 'session:late', block: 'center' }]);
});

test('a folded project has no row to show: its own line comes into view instead, still folded', () => {
  addProject('closed', 900, []);
  revealSessionInSidebar('hidden', 'closed');
  vi.runAllTimers();
  assert.deepEqual(scrolled, [{ what: 'project:closed', block: 'start' }]);
});

test('nothing on screen for it at all (folded section, sidebar hidden): nothing happens', () => {
  revealSessionInSidebar('nowhere', 'gone');
  vi.runAllTimers();
  assert.deepEqual(scrolled, []);
});

test('a fast wheel only chases the last session', () => {
  addProject('p', 100, [{ id: 'first', top: 700 }, { id: 'second', top: 900 }]);
  revealSessionInSidebar('first', 'p');
  revealSessionInSidebar('second', 'p');
  vi.runAllTimers();
  assert.deepEqual(scrolled.map((entry) => entry.what), ['session:second', 'session:second']);
});

test('it looks once more after the list has settled (a row leaving "Finished" shifts everything up)', () => {
  const project = addProject('p', 100, [{ id: 'moved', top: 200 }]);
  revealSessionInSidebar('moved', 'p');
  vi.advanceTimersByTime(10);
  assert.deepEqual(scrolled, []);
  place(project.querySelector('a') as HTMLElement, 60, 50);
  vi.runAllTimers();
  assert.deepEqual(scrolled, [{ what: 'session:moved', block: 'center' }]);
});
