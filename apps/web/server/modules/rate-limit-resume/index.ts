// Used by the Claude runtime (detect the limit stop, schedule "이어서") and the
// scheduled-message dispatcher (skip naru's own schedules on a busy session). naru, MILESTONES M2.
export {
  RECOVERY_MARKER,
  RESUME_CONTENT,
  resumeContentFor,
  MAX_CONSECUTIVE_RESUMES,
  buildResumeOptions,
  classifyLimitWindow,
  decideResume,
  isPlanLimitStop,
  isServerCreatedSchedule,
  isWeeklyResumeSchedule,
  readRejectedLimitWindow,
  readRejectedResetMs,
  readResumeAttempt,
} from './rate-limit-resume.service.js';
export type { LimitWindow, ResumeDecision } from './rate-limit-resume.service.js';
// naru (2026-11-29): Settings > About — resume after the weekly limit too (off by default).
export { readResumeAfterWeekly, writeResumeAfterWeekly } from './limit-resume-settings.js';
export { createLimitResumeRouter } from './limit-resume.routes.js';
// recoverInterruptedTurns: called by the server entrypoint at startup (turns cut off by a server stop).
export { recoverInterruptedTurns } from './turn-recovery.service.js';
// naru (M12): background work a server stop cut off — recorded while running, turned into notices at startup.
export {
  collectInterruptedWork,
  dismissInterruptedWork,
  freezeOutstandingWork,
  listInterruptedWork,
  resetInterruptedWorkForTest,
  saveOutstandingWork,
} from './interrupted-work.service.js';
export type { InterruptedNotice, InterruptedTask } from './interrupted-work.service.js';
