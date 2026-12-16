// naru (M10, docs/specs/flow.md): the work log and the flow view's API.
// ingestTranscriptSafely: called by the sessions watcher when a Claude transcript changes.
// startWorkLog / stopWorkLog: the server entrypoint (backfill, retention).
export {
  backfillWorkLog,
  ingestTranscript,
  ingestTranscriptSafely,
  pruneWorkLog,
  recordTurnStop,
  setTurnStopListener,
  setWorkLogListener,
  startWorkLog,
  stopWorkLog,
} from './work-log.service.js';
export { createTurnParser, endsAsking, firstSentence, parseTurns } from './work-log.parse.js';
export type { ParsedTurn, TurnOutcome, TurnWaiting } from './work-log.parse.js';
// M11 (docs/specs/everyday-flow.md §5.8): which addresses become result chips.
export { DEFAULT_PREVIEW_DOMAINS, LINKS_MAX, keepPreviewLinks, normalizeDomain, normalizeDomainList, previewLinksIn } from './preview-links.js';
// createFlowRouter: mounted at /api/flow by the server entrypoint.
export { createFlowRouter, dayRange, sessionStatus } from './flow.routes.js';
export type { BoardSnapshot, FlowStatus, FlowWaiting } from './flow.routes.js';
// M11 (docs/specs/everyday-flow.md §5.2): the `flow` field on every session-list row.
export { buildSessionFlow, readSessionFlows, scheduleWhen, setSessionFlowBoard, withSessionFlows } from './session-flow.js';
export type { SessionFlow, SessionFlowLineKind } from './session-flow.js';
// The summarizer (step 2): created by the server entrypoint with the model call.
export { createSummarizer, decideTitle, isHandBack, nextTopics, readSummarizerSettings, writeSummarizerSettings } from './summarizer.service.js';
export type { Summarizer, SummarizerSettings } from './summarizer.service.js';
export { buildGeminiSummarySystem, createSummaryModel, extractJsonFromModelText, FLOW_SUMMARY_GEMINI_MODEL, SUMMARY_MODEL } from './summarizer.model.js';
export type { GeminiSummaryRunner, SummaryModel, SummaryModelOptions, SummaryRoute } from './summarizer.model.js';
export { buildSummaryInput, parseSummaryOutput, summarySystemPrompt } from './summarizer.prompt.js';
// Day digests (step 4): project and computer days, and the 04:00 close.
export { closeDay, createDayDigests, parseComputerDigest, parseProjectDigest, parseTopics, scopeKey } from './day-digest.service.js';
export type { ComputerDigest, DayDigests, DigestScope, OverallDigest, ProjectDigest, RemoteComputerDay, TopicRow, TopicsDigest } from './day-digest.service.js';
// M11 (docs/specs/everyday-flow.md §5.9): the morning briefing — made on the hub at the set time, from what the flow wrote.
export { createMorningBriefing, readBriefingSettings, writeBriefingSettings, briefingAssetName } from './briefing.service.js';
export type { BriefingComputer, BriefingEvent, MorningBriefing } from './briefing.service.js';
export { composeBriefing, forEar, isBriefingDue, normalizeBriefingSettings } from './briefing.compose.js';
export type { BriefingInput, BriefingSettings } from './briefing.compose.js';
export { createBriefingRouter, presentBriefing } from './briefing.routes.js';
