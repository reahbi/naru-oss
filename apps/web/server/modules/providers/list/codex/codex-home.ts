import os from 'node:os';
import path from 'node:path';

/**
 * naru (codex-parity G29): the folder Codex keeps its own files in.
 *
 * Codex reads `$CODEX_HOME` and only falls back to `~/.codex` when it is not
 * set, so config.toml, auth.json, models_cache.json, sessions/, skills/ and the
 * global AGENTS.md all live there. Resolved at call time, never cached in a
 * module constant, so a changed environment (or a test) is seen at once.
 */
export function codexHome(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const configured = env.CODEX_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(home, '.codex');
}

/** A path inside the Codex home folder, e.g. `codexHomePath('config.toml')`. */
export function codexHomePath(...segments: string[]): string {
  return path.join(codexHome(), ...segments);
}
