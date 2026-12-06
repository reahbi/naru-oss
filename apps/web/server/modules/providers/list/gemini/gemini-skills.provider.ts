import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';

/**
 * Skill sources the Antigravity CLI (`agy`) actually reads.
 *
 * naru (2026-11-22, specs/gemini-agy.md A-4/C-7): the first port looked in
 * `~/.gemini/antigravity-cli/skills` and `~/.gemini/skills`, neither of which
 * exists, so the list was empty and a skill created here was written where agy
 * never looks. agy's own documentation names `~/.gemini/config/skills/<name>/`
 * for the user's skills and `<workspace>/.agents/skills/<name>/` for a
 * project's, loaded from every ancestor directory of the workspace (which is
 * why `~/.agents/skills` is read too for projects under the home folder).
 * Its 16 built-in skills — the `/` commands agy already answers — live under
 * `builtin/skills` and are listed read-only.
 */
export class GeminiSkillsProvider extends SkillsProvider {
  constructor() {
    super('gemini');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const home = os.homedir();
    return [
      {
        scope: 'user',
        rootDir: path.join(home, '.gemini', 'config', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(home, '.agents', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'project',
        rootDir: path.join(workspacePath, '.agents', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'system',
        rootDir: path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'),
        commandPrefix: '/',
      },
    ];
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.gemini', 'config', 'skills'),
      commandPrefix: '/',
    };
  }
}
