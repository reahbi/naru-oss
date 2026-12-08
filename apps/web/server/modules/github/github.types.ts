/**
 * Shared types for the GitHub account connection, repository browsing,
 * project creation with Git, local Git discovery, and remote linking module.
 *
 * Spec: docs/specs/git-project-add.md
 */

export type GithubAuthSource = 'gh' | 'token' | 'none';

export type GithubAccount = {
  login: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
};

export type GitIdentity = {
  name: string | null;
  email: string | null;
};

export type GithubStatus = {
  ghInstalled: boolean;
  gitInstalled: boolean;
  connected: boolean;
  authSource: GithubAuthSource;
  account: GithubAccount | null;
  gitIdentity: GitIdentity;
  defaultWorkspaceDir: string;
  savedTokenCount: number;
  installHint: string;
};

export type DeviceLoginStartResult =
  | {
      supported: true;
      loginId: string;
      method: 'gh' | 'oauth_device';
      userCode: string;
      verificationUri: string;
      expiresIn: number;
    }
  | {
      supported: false;
      reason: 'gh_not_installed';
      installHint: string;
    };

export type DeviceLoginState = 'pending' | 'completed' | 'failed' | 'cancelled' | 'expired';

export type DeviceLoginStatusResult = {
  status: DeviceLoginState;
  userCode: string;
  verificationUri: string;
  account: GithubAccount | null;
  error: string | null;
};

export type GithubRepoItem = {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  cloneUrl: string;
  htmlUrl: string;
  defaultBranch: string;
  updatedAt: string;
  localProject: { projectId: string; path: string } | null;
  localFolder: string | null;
};

export type GithubReposResponse = {
  connected: boolean;
  authSource: GithubAuthSource;
  defaultWorkspaceDir: string;
  repos: GithubRepoItem[];
};

export type LocalGitRepoItem = {
  path: string;
  name: string;
  remoteUrl: string | null;
  remoteName: string | null;
  branch: string | null;
};

export type LocalGitReposResponse = {
  defaultWorkspaceDir: string;
  repos: LocalGitRepoItem[];
};

export type CreateProjectWithGitInput = {
  parentPath?: string;
  name: string;
  gitInit?: boolean;
  createRemote?: boolean;
  visibility?: 'private' | 'public';
  description?: string;
  initialCommit?: boolean;
};

export type CreateProjectWithGitResult = {
  success: true;
  project: Record<string, unknown>;
  git: {
    initialized: boolean;
    remoteUrl: string | null;
    htmlUrl: string | null;
    pushed: boolean;
  };
  warnings: string[];
};

export type LinkProjectRemoteInput = {
  projectId: string;
  mode: 'create' | 'existing';
  repoName?: string;
  visibility?: 'private' | 'public';
  description?: string;
  remoteUrl?: string;
  push?: boolean;
  overwrite?: boolean;
};

export type LinkProjectRemoteResult = {
  success: true;
  initialized: boolean;
  remoteUrl: string;
  htmlUrl: string | null;
  pushed: boolean;
  warnings: string[];
};
