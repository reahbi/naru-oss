import os from 'node:os';
import path from 'node:path';

import { withCodexAppServer } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type {
  ProviderSkill,
  ProviderSkillListOptions,
  ProviderSkillScope,
  ProviderSkillSource,
} from '@/shared/types.js';
import {
  addUniqueProviderSkillSource,
  findTopmostGitRoot,
} from '@/shared/utils.js';

/** How long Codex may take to answer `skills/list` before the folder scan is used instead. */
const CODEX_SKILLS_LIST_TIMEOUT_MS = 8_000;

/**
 * Asks Codex for the skills it would load in `workspacePath` and returns the raw
 * `skills/list` result (`{ data: [{ cwd, skills, errors }] }`).
 */
export type CodexSkillsLister = (workspacePath: string) => Promise<unknown>;

const askCodexForSkills: CodexSkillsLister = (workspacePath) => withCodexAppServer(
  process.env,
  (call) => call('skills/list', { cwds: [workspacePath] }),
  { timeoutMs: CODEX_SKILLS_LIST_TIMEOUT_MS },
);

let codexSkillsLister: CodexSkillsLister = askCodexForSkills;

/** Test seam: replaces how Codex is asked for its skills. Returns a function that restores the real one. */
export function setCodexSkillsListerForTests(lister: CodexSkillsLister): () => void {
  codexSkillsLister = lister;
  return () => {
    codexSkillsLister = askCodexForSkills;
  };
}

const CODEX_SKILL_SCOPES = new Set<ProviderSkillScope>(['user', 'repo', 'system', 'admin']);

const dedupeByName = (skills: ProviderSkill[]): ProviderSkill[] => {
  const seen = new Set<string>();
  return skills.filter((skill) => {
    if (seen.has(skill.name)) return false;
    seen.add(skill.name);
    return true;
  });
};

/**
 * naru (codex-parity G20): turns Codex's own `skills/list` answer into naru's
 * skill records. Codex knows skills a folder scan cannot see, such as the ones
 * its plugins bring (`documents:documents`, from `documents@openai-primary-runtime`).
 * Returns null when the answer is not the expected shape, so the caller falls
 * back to the folder scan.
 */
export function codexSkillsFromAppServer(result: unknown): ProviderSkill[] | null {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(data)) return null;

  const skills: ProviderSkill[] = [];
  for (const entry of data) {
    const list = (entry as { skills?: unknown } | null)?.skills;
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const skill = raw as Record<string, unknown> | null;
      const name = typeof skill?.name === 'string' ? skill.name.trim() : '';
      if (!skill || !name) continue;
      const pluginId = typeof skill.pluginId === 'string' && skill.pluginId ? skill.pluginId : undefined;
      const codexScope = skill.scope as ProviderSkillScope;
      skills.push({
        provider: 'codex',
        name,
        description: typeof skill.description === 'string' ? skill.description : '',
        command: `$${name}`,
        scope: pluginId ? 'plugin' : (CODEX_SKILL_SCOPES.has(codexScope) ? codexScope : 'user'),
        sourcePath: typeof skill.path === 'string' ? skill.path : '',
        ...(pluginId ? { pluginId, pluginName: pluginId.split('@')[0] } : {}),
      });
    }
  }
  return dedupeByName(skills);
}

export class CodexSkillsProvider extends SkillsProvider {
  constructor() {
    super('codex');
  }

  /**
   * naru (codex-parity G20): Codex's own list first; the folder scan below only
   * when Codex cannot answer (not installed, slow, or an unexpected reply).
   */
  async listSkills(options?: ProviderSkillListOptions): Promise<ProviderSkill[]> {
    const workspacePath = path.resolve(options?.workspacePath ?? process.cwd());
    try {
      const fromCodex = codexSkillsFromAppServer(await codexSkillsLister(workspacePath));
      if (fromCodex) return fromCodex;
    } catch {
      // Fall through to the folder scan.
    }
    return dedupeByName(await super.listSkills({ ...options, workspacePath }));
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const sources: ProviderSkillSource[] = [];
    const seenRootDirs = new Set<string>();
    const repoRoot = await findTopmostGitRoot(workspacePath);

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'repo',
      rootDir: path.join(workspacePath, '.agents', 'skills'),
      commandPrefix: '$',
    });

    if (repoRoot) {
      // Codex checks repository skills at the launch folder, one folder above it,
      // and the topmost git root; these can collapse to the same directory.
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'repo',
        rootDir: path.join(path.dirname(workspacePath), '.agents', 'skills'),
        commandPrefix: '$',
      });
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'repo',
        rootDir: path.join(repoRoot, '.agents', 'skills'),
        commandPrefix: '$',
      });
    }

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: '$',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(codexHome(), 'skills'),
      commandPrefix: '$',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'admin',
      rootDir: path.join('/etc', 'codex', 'skills'),
      commandPrefix: '$',
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'system',
      rootDir: path.join(codexHome(), 'skills', '.system'),
      commandPrefix: '$',
    });

    return sources;
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: '$',
    };
  }
}
