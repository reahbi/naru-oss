import { lazyView } from '@/shared/lazyView';
// naru (M10, docs/specs/flow.md §8): the flow tab — map, strip and detail panel.
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const FlowView = lazyView(() => import('@/modules/flow/FlowView'));
export { flowApi } from '@/modules/flow/api';
export type { Briefing, BriefingSettings, SummarizerSettings } from '@/modules/flow/api';
export type { FlowTurn } from '@/modules/flow/api';
// M11 (everyday-flow §5.7): flow ↔ chat — a turn row opens the chat at the turn, a turn line opens the flow at it.
export { flowDayOf, flowFocusSlot, turnJumpSlot, useFlowFocusRequest, useTurnJumpRequest } from '@/modules/flow/turnTravel';
export type { FlowFocus, TurnJump } from '@/modules/flow/turnTravel';
export { useChatFlowTurns } from '@/modules/flow/useFlowData';
// 2026-11-10: the flow tab's icon (a stream parting three ways).
export { FlowRiverIcon } from '@/modules/flow/FlowRiverIcon';
