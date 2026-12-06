import { cn } from '@/shared/utils';
import { useBoardCard } from '@/modules/kanban/boardStore';
import { COLUMN_ICONS, COLUMN_LABELS, LIVE_STATES } from '@/modules/kanban/cardStates';

/** naru: the sidebar's small state mark — only while the session is running or waiting on something live. */
export default function SessionCardMark({ sessionId }: { sessionId: string }) {
  const card = useBoardCard(sessionId);
  if (!card || !LIVE_STATES.has(card.state)) return null;
  const { icon: Icon, tone } = COLUMN_ICONS[card.state];
  return <Icon className={cn('h-3 w-3 shrink-0', tone)} data-naru="session-card-mark" aria-label={COLUMN_LABELS[card.state]} />;
}
