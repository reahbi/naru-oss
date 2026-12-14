export {
  initializeCrossSubagents,
  listSubagentRuns,
  onParentRemoved,
  parentsWithActiveSubagents,
  subagentWorkByParent,
  watchSubagentRuns,
  REPORT_MARK,
  stopSubagentRun,
  deleteSubagentBranch,
} from './cross-subagent.service.js';
export type { CrossSubagentDeps, SubagentNotice, SubagentWork } from './cross-subagent.service.js';
export {
  createSubagentTools,
  SUBAGENT_INSTRUCTIONS_CLAUDE,
  SUBAGENT_INSTRUCTIONS_OTHER,
  SUBAGENT_TOOL_NAMES,
} from './cross-subagent.tools.js';
