import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider, Project, SlashCommand } from '@/shared/types';

type ProviderSkill = {
  name: string;
  description?: string;
  command: string;
  scope: string;
  sourcePath?: string;
  pluginName?: string;
  pluginId?: string;
};

type ProviderSkillsResponse = {
  success?: boolean;
  data?: {
    skills?: ProviderSkill[];
  };
};

type UseProjectSlashCommandsOptions = {
  // False while the consumer is not showing the list: the fetch is skipped
  // (and the previous list kept) until it becomes true again.
  enabled?: boolean;
};

type UseProjectSlashCommandsResult = {
  commands: SlashCommand[];
  isLoading: boolean;
  error: boolean;
};

const dedupeProviderSkills = (skills: ProviderSkill[]): ProviderSkill[] => {
  const seenCommands = new Set<string>();

  return skills.filter((skill) => {
    // Multiple physical Claude plugin folders can expose the same invocation.
    // The slash menu should show each executable command only once.
    const key = skill.command;
    if (seenCommands.has(key)) {
      return false;
    }

    seenCommands.add(key);
    return true;
  });
};

const mapSkillToSlashCommand = (skill: ProviderSkill): SlashCommand => ({
  name: skill.command,
  description: skill.description,
  namespace: 'skill',
  path: skill.sourcePath,
  type: 'skill',
  metadata: {
    type: skill.scope,
    scope: skill.scope,
    sourcePath: skill.sourcePath,
    pluginName: skill.pluginName,
    pluginId: skill.pluginId,
    skillName: skill.name,
  },
});

type NativeCommand = { name: string; description?: string; argumentHint?: string };

const mapNativeCommand = (command: NativeCommand): SlashCommand => ({
  name: command.name,
  description: command.argumentHint ? `${command.description ?? ''} ${command.argumentHint}`.trim() : command.description,
  namespace: 'native',
  type: 'skill',
  metadata: { type: 'native' },
});

/**
 * Used by the chat module (composer `/` menu) and the quick-settings-panel
 * module (Commands tab) to load the slash commands — built-in, provider skills
 * and custom — available to a project. Both surfaces must offer the same list,
 * so the fetch and mapping live here; ordering and filtering stay with the
 * consumer. Returns the list in built-in → the AI's own → skills → custom order. A consumer
 * that only shows the list sometimes passes `enabled: false` meanwhile so
 * project switches do not cost a second round-trip; re-enabling refetches.
 */
export function useProjectSlashCommands(
  selectedProject: Project | null,
  provider: LLMProvider,
  { enabled = true }: UseProjectSlashCommandsOptions = {},
): UseProjectSlashCommandsResult {
  // The fetched list, kept in state because it arrives asynchronously after
  // the project or provider changes and every consumer derives its view from it.
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  // Distinguishes "no commands yet" from "no commands at all" so a list can
  // show a loading state instead of an empty one while the request is in flight.
  const [isLoading, setIsLoading] = useState(false);
  // Set when the request failed so a list can explain the emptiness; cleared
  // on the next successful fetch.
  const [error, setError] = useState(false);

  // naru (startup-speed S6): keyed by the folder, not the project object. The
  // object is replaced when the sidebar list lands (and on every refresh), and
  // each replacement re-sent all three requests — skills alone 100–230 ms.
  const projectPath = selectedProject ? (selectedProject.fullPath || selectedProject.path || '') : null;

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    let cancelled = false;

    const fetchCommands = async () => {
      if (projectPath === null) {
        setCommands([]);
        setIsLoading(false);
        setError(false);
        return;
      }

      setIsLoading(true);
      setError(false);

      try {
        const workspacePath = projectPath;
        const response = await api.commands.list(workspacePath);

        if (!response.ok) {
          throw new Error('Failed to fetch commands');
        }

        const data = await response.json();
        // naru (native-commands.md): the AI's own commands, asked for alongside.
        // Reading Claude's list can take seconds the first time, so the menu shows
        // the rest first and adds these when they come; a failure just leaves them out.
        const nativeLoading = Promise.resolve()
          .then(() => api.providers.nativeCommands(provider, { workspacePath }))
          .then(async (nativeResponse) => (nativeResponse?.ok
            ? ((await nativeResponse.json()) as { data?: { commands?: NativeCommand[] } })?.data?.commands || []
            : []))
          .catch(() => [] as NativeCommand[]);
        const skillsResponse = await api.providers.skills(provider, { workspacePath });
        const skillsData = skillsResponse.ok
          ? ((await skillsResponse.json()) as ProviderSkillsResponse)
          : null;
        const skillCommands = dedupeProviderSkills(skillsData?.data?.skills || [])
          .map(mapSkillToSlashCommand);
        const builtInCommands: SlashCommand[] = ((data.builtIn || []) as SlashCommand[]).map((command) => ({
          ...command,
          type: 'built-in',
        }));
        const otherCommands: SlashCommand[] = [
          ...skillCommands,
          ...((data.custom || []) as SlashCommand[]).map((command) => ({
            ...command,
            type: 'custom',
          })),
        ];

        if (!cancelled) {
          setCommands([...builtInCommands, ...otherCommands]);
          setIsLoading(false);
        }

        // They behave like skills (put in the composer, sent as the message for the
        // AI to handle), sit right after naru's own, and a name already listed is
        // not listed twice.
        const listed = new Set([...builtInCommands, ...otherCommands].map((command) => command.name));
        const nativeCommands = (await nativeLoading)
          .filter((command) => command?.name && !listed.has(command.name))
          .map(mapNativeCommand);
        if (!cancelled && nativeCommands.length > 0) {
          setCommands([...builtInCommands, ...nativeCommands, ...otherCommands]);
        }
      } catch (fetchError) {
        console.error('Error fetching slash commands:', fetchError);
        if (!cancelled) {
          setCommands([]);
          setError(true);
          setIsLoading(false);
        }
      }
    };

    fetchCommands();
    return () => {
      cancelled = true;
    };
  }, [enabled, projectPath, provider]);

  return { commands, isLoading, error };
}
