// naru-kit (docs/specs/provider-parity.md §3.2 · §3.3): naru's tools and instructions, one source for every AI.
// buildNaruKit: used by the Claude runtime and the turn skeleton (Codex · Gemini).
export { buildNaruKit } from './naru-kit.tools.js';
export type { NaruKit, NaruKitContext, NaruTool } from './naru-kit.tools.js';
// naruKitBridge / createNaruKitRouter: the naru-mcp bridge's server side (tokens, approvals, /api/naru-mcp).
export { createKitBridge, naruKitBridge } from './naru-kit.bridge.js';
export { createNaruKitRouter, isLocalBridgeRequest } from './naru-kit.routes.js';
