// naru (codex-parity G29 · G20): Codex's files follow $CODEX_HOME; the skill list comes from Codex itself.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { codexHome, codexHomePath } from '@/modules/providers/list/codex/codex-home.js';
import {
  CodexProviderModels,
  codexConfigPath,
  codexModelsCachePath,
} from '@/modules/providers/list/codex/codex-models.provider.js';
import {
  CodexSkillsProvider,
  codexSkillsFromAppServer,
  setCodexSkillsListerForTests,
} from '@/modules/providers/list/codex/codex-skills.provider.js';

/** Runs `body` with CODEX_HOME set to `value` (or unset), restoring it afterwards. */
async function withCodexHomeEnv<T>(value: string | undefined, body: () => Promise<T> | T): Promise<T> {
  const saved = process.env.CODEX_HOME;
  if (value === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = value;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved;
  }
}

test('codexHome: CODEX_HOME when set, otherwise ~/.codex', () => {
  const home = path.join(os.tmpdir(), 'naru-home');
  assert.equal(codexHome({}, home), path.join(home, '.codex'));
  assert.equal(codexHome({ CODEX_HOME: '' }, home), path.join(home, '.codex'));
  assert.equal(codexHome({ CODEX_HOME: '   ' }, home), path.join(home, '.codex'));
  const custom = path.join(os.tmpdir(), 'custom-codex');
  assert.equal(codexHome({ CODEX_HOME: custom }, home), custom);
  assert.equal(codexHome({ CODEX_HOME: `${custom}${path.sep}` }, home), custom);
});

test('codexHomePath and the model files are resolved per call, not at import', async () => {
  const custom = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-codex-home-'));
  try {
    await withCodexHomeEnv(custom, () => {
      assert.equal(codexHomePath('auth.json'), path.join(custom, 'auth.json'));
      assert.equal(codexConfigPath(), path.join(custom, 'config.toml'));
      assert.equal(codexModelsCachePath(), path.join(custom, 'models_cache.json'));
    });
    await withCodexHomeEnv(undefined, () => {
      assert.equal(codexModelsCachePath(), path.join(os.homedir(), '.codex', 'models_cache.json'));
    });
  } finally {
    await fs.rm(custom, { recursive: true, force: true });
  }
});

test('the model list reads models_cache.json and config.toml from CODEX_HOME', async () => {
  const custom = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-codex-home-'));
  try {
    await fs.writeFile(path.join(custom, 'models_cache.json'), JSON.stringify({
      models: [
        { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }], default_reasoning_level: 'medium' },
        { slug: 'only-in-codex-home', display_name: 'Only-In-Codex-Home', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }] },
      ],
    }));
    await fs.writeFile(path.join(custom, 'config.toml'), 'model = "only-in-codex-home"\n');

    await withCodexHomeEnv(custom, async () => {
      const models = new CodexProviderModels();
      const supported = await models.getSupportedModels();
      assert.deepEqual(supported.OPTIONS.map((option) => option.value).sort(), ['gpt-6-luna', 'only-in-codex-home']);
      const active = await models.getCurrentActiveModel();
      assert.equal(active.model, 'only-in-codex-home');
    });
  } finally {
    await fs.rm(custom, { recursive: true, force: true });
  }
});

/** The shape `skills/list` answered with on the bundled Codex 0.178 (trimmed). */
const FAKE_SKILLS_LIST = {
  data: [{
    cwd: '/work/project',
    errors: [],
    skills: [
      { name: 'agent-reach', description: 'Reads platform content.', path: '/home/u/.agents/skills/agent-reach/SKILL.md', scope: 'user', enabled: true, pluginId: null },
      { name: 'documents:documents', description: 'Makes documents.', path: '/home/u/.codex/plugins/cache/openai-primary-runtime/documents/1/skills/documents/SKILL.md', scope: 'user', enabled: true, pluginId: 'documents@openai-primary-runtime' },
      { name: 'imagegen', description: 'Generates images.', path: '/home/u/.codex/skills/.system/imagegen/SKILL.md', scope: 'system', enabled: true, pluginId: null },
      { name: 'repo-skill', description: 'From the repo.', path: '/work/project/.agents/skills/repo-skill/SKILL.md', scope: 'repo', enabled: true },
      { name: 'agent-reach', description: 'A second copy under another root.', path: '/home/u/.codex/skills/agent-reach/SKILL.md', scope: 'user', enabled: true, pluginId: null },
      { name: '', description: 'nameless', path: '/x', scope: 'user', enabled: true },
    ],
  }],
};

test('codexSkillsFromAppServer maps Codex skills, plugin skills included, once per name', () => {
  const skills = codexSkillsFromAppServer(FAKE_SKILLS_LIST);
  assert.ok(skills);
  assert.deepEqual(skills.map((skill) => skill.name), ['agent-reach', 'documents:documents', 'imagegen', 'repo-skill']);
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  assert.deepEqual(byName.get('agent-reach'), {
    provider: 'codex',
    name: 'agent-reach',
    description: 'Reads platform content.',
    command: '$agent-reach',
    scope: 'user',
    sourcePath: '/home/u/.agents/skills/agent-reach/SKILL.md',
  });
  assert.deepEqual(byName.get('documents:documents'), {
    provider: 'codex',
    name: 'documents:documents',
    description: 'Makes documents.',
    command: '$documents:documents',
    scope: 'plugin',
    sourcePath: '/home/u/.codex/plugins/cache/openai-primary-runtime/documents/1/skills/documents/SKILL.md',
    pluginId: 'documents@openai-primary-runtime',
    pluginName: 'documents',
  });
  assert.equal(byName.get('imagegen')?.scope, 'system');
  assert.equal(byName.get('repo-skill')?.scope, 'repo');

  assert.equal(codexSkillsFromAppServer(null), null);
  assert.equal(codexSkillsFromAppServer({}), null);
  assert.deepEqual(codexSkillsFromAppServer({ data: [] }), []);
});

test('the Codex skill list asks Codex for the workspace and uses its answer', async () => {
  const asked: string[] = [];
  const restore = setCodexSkillsListerForTests(async (workspacePath) => {
    asked.push(workspacePath);
    return FAKE_SKILLS_LIST;
  });
  try {
    const workspacePath = path.join(os.tmpdir(), 'naru-some-project');
    const skills = await new CodexSkillsProvider().listSkills({ workspacePath });
    assert.deepEqual(asked, [workspacePath]);
    assert.equal(skills.length, 4);
    assert.ok(skills.some((skill) => skill.name === 'documents:documents' && skill.scope === 'plugin'));
  } finally {
    restore();
  }
});

test('when Codex cannot answer, the skill list scans the folders, CODEX_HOME included', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-codex-skills-'));
  const custom = path.join(root, 'custom-codex-home');
  const workspacePath = path.join(root, 'project');
  const writeSkill = async (dir: string, name: string) => {
    await fs.mkdir(path.join(dir, name), { recursive: true });
    await fs.writeFile(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n`);
  };
  await fs.mkdir(workspacePath, { recursive: true });
  await writeSkill(path.join(custom, 'skills'), 'from-codex-home');
  await writeSkill(path.join(custom, 'skills', '.system'), 'from-codex-home-system');
  await writeSkill(path.join(workspacePath, '.agents', 'skills'), 'from-workspace');

  const restore = setCodexSkillsListerForTests(async () => {
    throw new Error('"skills/list" timed out');
  });
  try {
    await withCodexHomeEnv(custom, async () => {
      const skills = await new CodexSkillsProvider().listSkills({ workspacePath });
      const byName = new Map(skills.map((skill) => [skill.name, skill]));
      assert.equal(byName.get('from-codex-home')?.scope, 'user');
      assert.equal(byName.get('from-codex-home-system')?.scope, 'system');
      assert.equal(byName.get('from-workspace')?.scope, 'repo');
      assert.equal(byName.get('from-workspace')?.command, '$from-workspace');
    });
  } finally {
    restore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
