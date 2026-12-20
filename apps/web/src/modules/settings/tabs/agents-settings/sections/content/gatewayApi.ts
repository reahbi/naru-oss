import { authenticatedFetch } from '@/shared/api';

/** naru: what the model gateway's settings tab reads from /api/claude-gateway. */

export type GatewayAccount = {
  id: string;
  email: string | null;
  plan: string | null;
  used: number | null;
  limit: number | null;
  resetsAt: number | null;
  state: 'ok' | 'signedOut' | 'off' | 'resting';
  detail: string | null;
};

export type GatewayStatus = {
  available: boolean;
  name?: string;
  reachable?: boolean;
  version?: string | null;
  accounts?: GatewayAccount[];
  accountsError?: string | null;
  models?: Array<{ value: string; label: string; description: string | null }>;
  methods?: string[];
  activeLogin?: LoginFlow | null;
};

export type LoginProfile = {
  arn: string;
  profileName: string;
};

export type LoginFlow = {
  flowId: string;
  method: string;
  status?: string;
  userCode: string | null;
  verificationUri: string | null;
  verificationUriComplete: string | null;
  profiles?: LoginProfile[];
};

export async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

export async function fetchGatewayStatus(): Promise<GatewayStatus> {
  return readJson<GatewayStatus>(await authenticatedFetch('/api/claude-gateway/status'));
}

