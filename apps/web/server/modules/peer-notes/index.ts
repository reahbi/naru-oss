// naru (docs/specs/claude-tools.md §2): SendMessage between naru conversations, resting ones included.
export {
  createPeerNoteHooks,
  PEER_NOTE_INSTRUCTIONS,
  rememberPeerIdentity,
} from './peer-notes.service.js';
// naru-kit (provider-parity step 3): the same notes and hand-offs as tools, for Codex and Gemini.
export { createPeerTools, PEER_TOOL_INSTRUCTIONS } from './peer-notes.tools.js';
