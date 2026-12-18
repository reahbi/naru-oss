/**
 * naru (ai-cli-install, docs/specs/ai-cli-install.md): the one place that knows
 * how to install and update each AI CLI on this computer. The first screen and
 * Settings run these commands in the in-app terminal, so a person who has never
 * opened a terminal can install an AI by pressing one button.
 *
 * Every command uses the vendor's official per-user installer: no Homebrew, no
 * winget, no administrator password on the usual path. When an installer does
 * ask for one, the person types it into the terminal themselves; naru only
 * reads the output to say so (CliSetupGuide on the client).
 *
 * Codex is not here: naru carries its own Codex (codex-parity G24), so it only
 * ever needs a sign-in, and it is updated with naru.
 */
import { ensureUserCliDirsOnPath } from '@/shared/user-cli-dirs.js';
import { providerAuthService } from '@/modules/providers/services/provider-auth.service.js';
import type { LLMProvider } from '@/shared/types.js';

export type CliSetupProvider = 'claude' | 'gemini';

/** Printed between installing and signing in; the client's guide watches for it. */
export const CLI_SETUP_SIGN_IN_MARKER = '== naru: installed. Starting sign-in ==';
/** Printed when the installer ran but the CLI is still nowhere to be found. */
export const CLI_SETUP_NOT_FOUND_MARKER = '== naru: not found after install ==';

type Installer = {
  name: string;
  binary: string;
  posixScript: string;
  windowsScript: string;
  /** The folder the Windows installer puts the binary in, as a PowerShell expression. */
  windowsBinDir: string;
  signIn: string;
  update: string;
};

const INSTALLERS: Record<CliSetupProvider, Installer> = {
  claude: {
    name: 'Claude Code',
    binary: 'claude',
    posixScript: 'https://claude.ai/install.sh',
    windowsScript: 'https://claude.ai/install.ps1',
    windowsBinDir: "$env:USERPROFILE + '\\.local\\bin'",
    // The same command the sign-in window runs (ProviderLoginModal).
    signIn: 'claude --dangerously-skip-permissions /login',
    update: 'claude update',
  },
  gemini: {
    name: 'Antigravity CLI',
    binary: 'agy',
    posixScript: 'https://antigravity.google/cli/install.sh',
    windowsScript: 'https://antigravity.google/cli/install.ps1',
    windowsBinDir: "$env:LOCALAPPDATA + '\\agy\\bin'",
    signIn: 'agy',
    update: 'agy update',
  },
};

export function isCliSetupProvider(provider: string): provider is CliSetupProvider {
  return provider === 'claude' || provider === 'gemini';
}

/**
 * The install command: download and run the official installer, make its folder
 * visible to this shell, check the CLI is really there, then sign in in the same
 * window. POSIX runs under `bash -c`, Windows under `powershell.exe -Command`
 * (shell-websocket.service). The Windows command holds no double quotes, which
 * the pty's command-line quoting would have to escape.
 */
export function buildInstallCommand(provider: CliSetupProvider, platform: NodeJS.Platform): string {
  const tool = INSTALLERS[provider];
  if (platform === 'win32') {
    return [
      `Write-Host '== naru: installing ${tool.name} =='`,
      // Saved to a file and run from it, not `irm | iex`: download-and-run in
      // memory is the antivirus behaviour pattern that blocked a naru computer
      // (docs/MACHINES.md). A child PowerShell, so an `exit` in the vendor script
      // cannot end this window before the sign-in.
      `$naruSetup = Join-Path $env:TEMP 'naru-${tool.binary}-install.ps1'`,
      `Invoke-WebRequest -UseBasicParsing -Uri ${tool.windowsScript} -OutFile $naruSetup`,
      `if (Test-Path $naruSetup) { powershell.exe -NoProfile -ExecutionPolicy Bypass -File $naruSetup; Remove-Item $naruSetup -ErrorAction SilentlyContinue }`,
      `$env:Path = ${tool.windowsBinDir} + ';' + $env:Path`,
      `if (-not (Get-Command ${tool.binary} -ErrorAction SilentlyContinue)) { Write-Host '${CLI_SETUP_NOT_FOUND_MARKER}'; exit 1 }`,
      `Write-Host ''`,
      `Write-Host '${CLI_SETUP_SIGN_IN_MARKER}'`,
      tool.signIn,
    ].join('; ');
  }
  return [
    `echo '== naru: installing ${tool.name} =='`,
    'set -o pipefail',
    `curl -fsSL ${tool.posixScript} | bash || exit 1`,
    'export PATH="$HOME/.local/bin:$PATH"',
    `command -v ${tool.binary} >/dev/null || { echo '${CLI_SETUP_NOT_FOUND_MARKER}'; exit 1; }`,
    'echo',
    `echo '${CLI_SETUP_SIGN_IN_MARKER}'`,
    tool.signIn,
  ].join('; ');
}

/** The update command: the CLI's own `update`, from the installer's folder when PATH lacks it. */
export function buildUpdateCommand(provider: CliSetupProvider, platform: NodeJS.Platform): string {
  const tool = INSTALLERS[provider];
  if (platform === 'win32') {
    return `$env:Path = $env:Path + ';' + ${tool.windowsBinDir}; ${tool.update}`;
  }
  return `export PATH="$PATH:$HOME/.local/bin"; ${tool.update}`;
}

export type CliSetupPlan = {
  provider: LLMProvider;
  platform: NodeJS.Platform;
  installed: boolean;
  /** Null when naru cannot install this AI (Codex comes with naru; Cursor and OpenCode are not offered). */
  installCommand: string | null;
  /** Null when the AI is not installed or naru does not update it. */
  updateCommand: string | null;
};

export const cliSetupService = {
  async getPlan(provider: LLMProvider, platform: NodeJS.Platform = process.platform): Promise<CliSetupPlan> {
    ensureUserCliDirsOnPath();
    const installed = await providerAuthService.isProviderInstalled(provider);
    const supported = isCliSetupProvider(provider);
    return {
      provider,
      platform,
      installed,
      installCommand: supported ? buildInstallCommand(provider, platform) : null,
      updateCommand: supported && installed ? buildUpdateCommand(provider, platform) : null,
    };
  },
};
