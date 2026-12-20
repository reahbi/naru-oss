import { useCallback, useEffect, useMemo, useState } from 'react';

import type { AgentCategory, AgentContextByProvider, AgentProvider, AgentSettingsProject, ClaudePermissionsState, CodexPermissionMode, CursorPermissionsState, ProviderAuthStatus } from '@/shared/types';
import AgentCategoryContentSection from '@/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection';
import AgentCategoryTabsSection from '@/modules/settings/tabs/agents-settings/sections/AgentCategoryTabsSection';
import AgentSelectorSection from '@/modules/settings/tabs/agents-settings/sections/AgentSelectorSection';
import MemorySettingRow from '@/modules/memory/MemorySettingRow';
import DefaultModelSection from '@/modules/settings/tabs/naru/DefaultModelSection';
import ClaudeGatewayContent from '@/modules/settings/tabs/agents-settings/sections/content/ClaudeGatewayContent';
import { fetchGatewayStatus, type GatewayStatus } from '@/modules/settings/tabs/agents-settings/sections/content/gatewayApi';

type ProviderAuthStatusByProvider = Record<AgentProvider, ProviderAuthStatus>;

type AgentsSettingsTabProps = {
  providerAuthStatus: ProviderAuthStatusByProvider;
  onProviderLogin: (provider: AgentProvider) => void;
  onProviderSetup?: (provider: AgentProvider, mode: 'install' | 'update') => void;
  claudePermissions: ClaudePermissionsState;
  onClaudePermissionsChange: (value: ClaudePermissionsState) => void;
  cursorPermissions: CursorPermissionsState;
  onCursorPermissionsChange: (value: CursorPermissionsState) => void;
  codexPermissionMode: CodexPermissionMode;
  onCodexPermissionModeChange: (value: CodexPermissionMode) => void;
  projects: AgentSettingsProject[];
};

/** Rendered by Settings for the "agents" tab, hosting per-provider account, permission, MCP and skill settings. */
export default function AgentsSettingsTab({
  providerAuthStatus,
  onProviderLogin,
  onProviderSetup,
  claudePermissions,
  onClaudePermissionsChange,
  cursorPermissions,
  onCursorPermissionsChange,
  codexPermissionMode,
  onCodexPermissionModeChange,
  projects,
}: AgentsSettingsTabProps) {
  const [selectedAgent, setSelectedAgent] = useState<AgentProvider>('claude');
  const [selectedCategory, setSelectedCategory] = useState<AgentCategory>('account');
  // naru: the model gateway gets a tab of its own after the AIs, only on a computer that has one.
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatus | null>(null);
  const [gatewaySelected, setGatewaySelected] = useState(false);
  const reloadGateway = useCallback(async () => {
    try {
      setGatewayStatus(await fetchGatewayStatus());
    } catch {
      setGatewayStatus((prev) => prev);
    }
  }, []);
  useEffect(() => {
    void reloadGateway();
  }, [reloadGateway]);
  const gatewayTab = gatewayStatus?.available && gatewayStatus.name
    ? {
      name: gatewayStatus.name,
      connected: Boolean(gatewayStatus.reachable && gatewayStatus.accounts?.some((account) => account.state === 'ok')),
      selected: gatewaySelected,
      onSelect: () => setGatewaySelected(true),
    }
    : null;
  const showGateway = Boolean(gatewayTab && gatewaySelected && gatewayStatus);
  const visibleCategories = useMemo<AgentCategory[]>(() => (
    selectedAgent === 'opencode'
      ? ['account', 'permissions', 'mcp']
      // naru (codex-parity G15): "skip permission prompts" on the Claude tab is
      // shared by Claude, Codex and Gemini; Codex's own mode picker was saved
      // where no send read it, so neither AI has a permissions page.
      : selectedAgent === 'gemini' || selectedAgent === 'codex'
        ? ['account', 'mcp', 'skills']
        : ['account', 'permissions', 'mcp', 'skills']
  ), [selectedAgent]);

  const visibleAgents = useMemo<AgentProvider[]>(() => {
    return ['claude', 'cursor', 'codex', 'opencode', 'gemini'];
  }, []);

  const agentContextById = useMemo<AgentContextByProvider>(() => ({
    claude: {
      authStatus: providerAuthStatus.claude,
      onLogin: () => onProviderLogin('claude'),
      onSetup: onProviderSetup ? (mode) => onProviderSetup('claude', mode) : undefined,
    },
    cursor: {
      authStatus: providerAuthStatus.cursor,
      onLogin: () => onProviderLogin('cursor'),
    },
    codex: {
      authStatus: providerAuthStatus.codex,
      onLogin: () => onProviderLogin('codex'),
    },
    opencode: {
      authStatus: providerAuthStatus.opencode,
      onLogin: () => onProviderLogin('opencode'),
    },
    gemini: {
      authStatus: providerAuthStatus.gemini,
      onLogin: () => onProviderLogin('gemini'),
      onSetup: onProviderSetup ? (mode) => onProviderSetup('gemini', mode) : undefined,
    },
  }), [
    onProviderLogin,
    onProviderSetup,
    providerAuthStatus.claude,
    providerAuthStatus.codex,
    providerAuthStatus.cursor,
    providerAuthStatus.gemini,
    providerAuthStatus.opencode,
  ]);

  useEffect(() => {
    if (!visibleCategories.includes(selectedCategory)) {
      setSelectedCategory(visibleCategories[0] ?? 'account');
    }
  }, [selectedCategory, visibleCategories]);

  return (
    <div className="-mx-4 -mb-4 -mt-2 flex min-w-0 flex-col md:-mx-6 md:-mb-6 md:-mt-2">
      {/* naru (2026-12-14): the AI new chats start on, with its model and effort, first of all and
          outside the AI tabs, so picking another AI's tab below never changes what this shows. */}
      <div className="mx-4 mb-3 mt-2 md:mx-6" data-naru="new-chat-defaults">
        <DefaultModelSection mode="newChat" />
      </div>
      {/* naru (docs/specs/memory.md §4.6): one switch for every AI, above the per-AI settings. */}
      <MemorySettingRow />
      {/* naru: the picker and the category tabs stay in view while a long list (skills, permissions) scrolls under them. */}
      <div className="sticky top-0 z-10 bg-background" data-naru="agents-settings-header">
        <AgentSelectorSection
          agents={visibleAgents}
          selectedAgent={selectedAgent}
          onSelectAgent={(agent) => {
            setGatewaySelected(false);
            setSelectedAgent(agent);
          }}
          agentContextById={agentContextById}
          gateway={gatewayTab}
        />
        {!showGateway && <AgentCategoryTabsSection
          categories={visibleCategories}
          selectedAgent={selectedAgent}
          selectedCategory={selectedCategory}
          onSelectCategory={setSelectedCategory}
        />}
      </div>

      {showGateway && gatewayStatus ? (
        <div className="min-w-0 overflow-x-hidden p-3 md:p-4">
          <ClaudeGatewayContent status={gatewayStatus} onChanged={reloadGateway} />
        </div>
      ) : <AgentCategoryContentSection
        selectedAgent={selectedAgent}
        selectedCategory={selectedCategory}
        agentContextById={agentContextById}
        claudePermissions={claudePermissions}
        onClaudePermissionsChange={onClaudePermissionsChange}
        cursorPermissions={cursorPermissions}
        onCursorPermissionsChange={onCursorPermissionsChange}
        codexPermissionMode={codexPermissionMode}
        onCodexPermissionModeChange={onCodexPermissionModeChange}
        projects={projects}
      />}
    </div>
  );
}
