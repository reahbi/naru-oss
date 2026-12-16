import type { ProviderModelOption } from '@/shared/types.js';

/**
 * Model gateway hook — not set up in this repository.
 *
 * The Claude runtime can send a turn through an Anthropic-compatible gateway
 * instead of the Claude login: the gateway's models are listed in the Claude
 * model picker under a prefix of their own, and a run on one of them gets the
 * gateway's address and token in its environment. This file is where such a
 * gateway is described. Here it describes none, so every caller takes the
 * ordinary Claude path.
 */
export type ClaudeGatewayConfig = {
  baseUrl: string;
  authToken: string;
};

/** The summary route's stored value for "through the gateway". Never offered while there is no gateway. */
export const GATEWAY_ROUTE = 'gateway' as const;

/** Shown when a gateway model is picked on a computer without a gateway. */
export const GATEWAY_NOT_CONFIGURED = 'No model gateway is set up on this computer. Pick a Claude model.';

/** The gateway's address and token, or null when none is set up. */
export function readClaudeGatewayConfig(_env: NodeJS.ProcessEnv = process.env): ClaudeGatewayConfig | null {
  return null;
}

/** What a settings screen needs to offer the gateway, or null when this computer has none. */
export function describeClaudeGateway(_env: NodeJS.ProcessEnv = process.env): { name: string; route: string } | null {
  return null;
}

/** True for a catalog value that routes through the gateway. */
export function isGatewayModel(_model: string | null | undefined): boolean {
  return false;
}

/** The model id the gateway knows, without the routing prefix. */
export function toUpstreamGatewayModel(model: string): string {
  return model;
}

/** Run environment for a turn that goes through the gateway. */
export function buildClaudeGatewayEnv(
  hostEnv: NodeJS.ProcessEnv,
  _config: ClaudeGatewayConfig,
  _model?: string | null,
): NodeJS.ProcessEnv {
  return { ...hostEnv };
}

/** The context window a gateway session lives under, or undefined for an ordinary Claude session. */
export function gatewayContextWindow(
  _model: string | null | undefined,
  _env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  return undefined;
}

/** The gateway's models as catalog entries; empty when there is no gateway. */
export async function readGatewayModelOptions(): Promise<ProviderModelOption[]> {
  return [];
}

/** Clears the cached model listing. */
export function resetGatewayModelCache(): void {}
