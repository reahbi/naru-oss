import { Ghost } from 'lucide-react';

import { LLMProviderLogo, PillBar, Pill } from '@/shared/ui';
import type { AgentContextByProvider, AgentProvider } from '@/shared/types';

type AgentSelectorSectionProps = {
  agents: AgentProvider[];
  selectedAgent: AgentProvider;
  onSelectAgent: (agent: AgentProvider) => void;
  agentContextById: AgentContextByProvider;
  /** naru: the model gateway's tab, shown after the AIs when this computer has one. */
  gateway?: { name: string; connected: boolean; selected: boolean; onSelect: () => void } | null;
};

const AGENT_NAMES: Record<AgentProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

/** Rendered by AgentsSettingsTab to pick which agent provider the tab is configuring. */
export default function AgentSelectorSection({
  agents,
  selectedAgent,
  onSelectAgent,
  agentContextById,
  gateway,
}: AgentSelectorSectionProps) {
  return (
    <div className="flex-shrink-0 border-b border-border px-3 py-2 md:px-4 md:py-3">
      <PillBar className="w-full md:w-auto">
        {agents.map((agent) => {
          const dotColor =
            agent === 'claude' ? 'bg-blue-500' :
            agent === 'cursor' ? 'bg-purple-500' :
            agent === 'gemini' ? 'bg-sky-500' :
            agent === 'codex' ? 'bg-emerald-500' :
            agent === 'opencode' ? 'bg-zinc-500' : 'bg-foreground/60';

          return (
            <Pill
              key={agent}
              isActive={!gateway?.selected && selectedAgent === agent}
              onClick={() => onSelectAgent(agent)}
              className="min-w-0 flex-1 justify-center md:flex-initial"
            >
              <LLMProviderLogo provider={agent} className="h-4 w-4 flex-shrink-0" />
              <span className="truncate">{AGENT_NAMES[agent]}</span>
              {agentContextById[agent].authStatus.authenticated && (
                <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${dotColor}`} />
              )}
            </Pill>
          );
        })}
        {gateway && (
          <Pill
            isActive={gateway.selected}
            onClick={gateway.onSelect}
            className="min-w-0 flex-1 justify-center md:flex-initial"
            data-naru="agents-gateway-pill"
          >
            <Ghost className="h-4 w-4 flex-shrink-0 text-violet-600 dark:text-violet-400" />
            <span className="truncate">{gateway.name}</span>
            {gateway.connected && <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-violet-500" />}
          </Pill>
        )}
      </PillBar>
    </div>
  );
}
