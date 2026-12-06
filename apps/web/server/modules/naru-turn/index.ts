// naru (docs/specs/naru-turn.md): the turn skeleton.
// naruTurns: used by provider-runtime.service (wraps every conversation run, marks aborts).
export { createNaruTurnRunner, naruTurns } from './naru-turn.service.js';
export type { NaruTurnRunInput, NaruTurnRunnerDependencies } from './naru-turn.service.js';
// nextQuotaResetMs: also used by the Gemini runtime's tests through its re-export.
export { createLimitResumeFeature, nextQuotaResetMs } from './features/limit-resume.feature.js';
export { createInflightFeature } from './features/inflight.feature.js';
export { createSettledFeature } from './features/settled.feature.js';
export { createTurnText } from './turn-text.js';
export type { TurnContext, TurnFeature, TurnState } from './naru-turn.types.js';
