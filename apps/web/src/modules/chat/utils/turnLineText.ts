import type { TFunction } from 'i18next';

import {
  countParts,
  durationParts,
  formatClock,
  getToolFacts,
  type TurnInfo,
} from '@/modules/chat/utils/turnLine';

/** The words of a turn line, without its mark (✓ ● ■), which the row draws as an icon. */
export function turnLineText(turn: TurnInfo, t: TFunction, now: number): string {
  if (turn.state === 'running') {
    const clock = formatClock(turn.startedAt === null ? 0 : now - turn.startedAt);
    if (!turn.lastTool) return clock;
    const facts = getToolFacts(turn.lastTool);
    const doing = t(`turnLine.now.${facts.kind}`, { defaultValue: NOW_DEFAULTS[facts.kind] });
    return facts.detail ? `${clock} · ${doing} (${facts.detail})` : `${clock} · ${doing}`;
  }

  const elapsed = turn.startedAt !== null && turn.endedAt !== null ? turn.endedAt - turn.startedAt : null;
  if (turn.state === 'stopped') {
    const stopped = t('turnLine.stopped', { defaultValue: 'Stopped' });
    return elapsed === null ? stopped : `${stopped} · ${formatClock(elapsed)}`;
  }

  const pieces: string[] = [];
  if (elapsed !== null) {
    const { key, h, m, s } = durationParts(elapsed);
    pieces.push(t(`turnLine.duration.${key}`, { h, m, s, defaultValue: DURATION_DEFAULTS[key] }));
  }
  for (const { key, count } of countParts(turn.counts)) {
    pieces.push(t(`turnLine.count.${key}`, { count, defaultValue: COUNT_DEFAULTS[key] }));
  }
  return pieces.join(' · ');
}

const NOW_DEFAULTS: Record<string, string> = {
  read: 'Reading',
  edit: 'Editing',
  write: 'Creating',
  bash: 'Running a command',
  search: 'Searching',
  web: 'Searching the web',
  agent: 'Helper at work',
  question: 'Asking',
  todo: 'Updating the to-do list',
  message: 'Messaging another conversation',
  page: 'Making a page',
  other: 'Working',
};

const DURATION_DEFAULTS: Record<string, string> = {
  seconds: '{{s}}s',
  minutes: '{{m}}m {{s}}s',
  hours: '{{h}}h {{m}}m',
};

const COUNT_DEFAULTS: Record<string, string> = {
  commits: '{{count}} commits',
  edited: '{{count}} files edited',
  created: '{{count}} files created',
  commands: '{{count}} commands',
  searches: '{{count}} searches',
  reads: '{{count}} files read',
  web: '{{count}} web lookups',
  agents: '{{count}} helpers',
  messages: '{{count}} messages to other chats',
  pages: '{{count}} pages',
  tools: '{{count}} tool calls',
};
