// naru-kit (docs/specs/naru-cli-zero-mcp.md): naru's tools and instructions, one source for every AI.
// buildNaruKit: used by the Claude runtime and the turn skeleton (Codex · Gemini).
export { buildNaruKit, CORE_PLUGIN_DIR, CORE_SKILL_FILE } from './naru-kit.tools.js';
export type { NaruKit, NaruKitContext, NaruTool } from './naru-kit.tools.js';
// naru-gateway: 1-gateway MCP dispatcher (`naru_tool` + conditional `naru_confirm`).
export {
  buildNaruGateways,
  CANONICAL_ACTION_MAP,
  NARU_CONFIRM_TOOL,
  NARU_CONFIRM_TOOL_NAME,
  NARU_GATEWAY_TOOL,
  NARU_GATEWAY_TOOL_NAME,
} from './naru-gateway.js';
export type { GatewayDeps, NaruGatewayBundle } from './naru-gateway.js';
// naruKitBridge / createNaruKitRouter: the naru-mcp bridge's server side (tokens, approvals, /api/naru-mcp).
export { createKitBridge, naruKitBridge } from './naru-kit.bridge.js';
export { createNaruKitRouter, isLocalBridgeRequest } from './naru-kit.routes.js';
