import path from 'node:path';

import ignore from 'ignore';

import type {
  FileTreeDirectoryEntry,
  FileTreeDirectoryPage,
  FileTreeNode,
  FileTreeSearchEntry,
  FileTreeSearchResult,
  FileTreeServiceDependencies,
  FileTreeServices,
  FileTreeUploadedFile,
} from '@/shared/types.js';
import {
  AppError,
  FORBIDDEN_WORKSPACE_PATHS,
  normalizeProjectPath,
  resolvePathUnderRoots,
} from '@/shared/utils.js';

const HARD_EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules', '.git', '.svn', '.hg',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox',
]);

const IGNORED_DIRECTORY_NAMES = new Set([
  ...HARD_EXCLUDED_DIRECTORY_NAMES,
  'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
  'venv', '.venv',
  'target', 'vendor',
  '.gradle', '.idea', 'coverage', '.nyc_output',
]);

const COMMON_WORKSPACE_DIRECTORY_NAMES = [
  'Desktop',
  'Documents',
  'Projects',
  'Development',
  'Dev',
  'Code',
  'workspace',
];

// File Tree consumes this guard when recursively listing a project so a very
// broad workspace (for example, a user's home directory) cannot exhaust the
// server heap before the browser has a chance to switch to a narrower project.
const MAXIMUM_FILE_TREE_ENTRIES = 10_000;

// Lazy single-directory pagination limits so even a folder with hundreds of
// thousands of generated/media files stays responsive without failing the tree.
const DEFAULT_DIRECTORY_PAGE_LIMIT = 500;
const MAXIMUM_DIRECTORY_PAGE_LIMIT = 2_000;
const MAXIMUM_DIRECTORY_SCAN_ENTRIES = 20_000;

// Server-side BFS search budgets so large workspaces return matches quickly
// without allowing one massive media/cache folder to starve sibling folders.
const DEFAULT_SEARCH_LIMIT = 100;
const MAXIMUM_SEARCH_LIMIT = 500;
const MAXIMUM_SEARCH_DEPTH = 12;
const MAXIMUM_SEARCH_VISITED_ENTRIES = 50_000;
const MAXIMUM_SEARCH_DIRECTORY_ENTRIES = 5_000;

type FileTreeEntryFilter = (entryPath: string, isDirectory: boolean) => boolean;

type GitignoreLayer = {
  baseDir: string;
  matcher: ReturnType<typeof ignore>;
};

function includeEntryByHardExclusions(entryPath: string, isDirectory: boolean): boolean {
  return !isDirectory || !HARD_EXCLUDED_DIRECTORY_NAMES.has(path.basename(entryPath));
}

function includeEntryByFallbackDirectoryNames(entryPath: string, isDirectory: boolean): boolean {
  return includeEntryByHardExclusions(entryPath, isDirectory)
    && (!isDirectory || !IGNORED_DIRECTORY_NAMES.has(path.basename(entryPath)));
}

function createFileTreeError(message: string, statusCode: number, code: string): AppError {
  return new AppError(message, { statusCode, code });
}

function readErrorCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : null;
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function permissionBitsToRwx(permissionBits: number): string {
  const read = permissionBits & 4 ? 'r' : '-';
  const write = permissionBits & 2 ? 'w' : '-';
  const execute = permissionBits & 1 ? 'x' : '-';
  return read + write + execute;
}

function validateFilename(name: string): void {
  if (!name.trim()) {
    throw createFileTreeError('Filename cannot be empty', 400, 'INVALID_FILENAME');
  }

  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) {
    throw createFileTreeError('Filename contains invalid characters', 400, 'INVALID_FILENAME');
  }

  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) {
    throw createFileTreeError('Filename is a reserved name', 400, 'INVALID_FILENAME');
  }

  if (/^\.+$/.test(name)) {
    throw createFileTreeError('Filename cannot be only dots', 400, 'INVALID_FILENAME');
  }
}

function resolvePathInsideProject(projectRoot: string, targetPath: string): string {
  const resolvedPath = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(projectRoot, targetPath);
  const normalizedProjectRoot = path.resolve(projectRoot) + path.sep;

  if (!resolvedPath.startsWith(normalizedProjectRoot)) {
    throw createFileTreeError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
  }

  return resolvedPath;
}

function resolveDirectoryInsideProjectOrRoot(projectRoot: string, targetPath?: string | null): string {
  const resolvedProjectRoot = path.resolve(projectRoot);
  if (!targetPath || targetPath === '.' || targetPath === './' || targetPath === '.\\') {
    return resolvedProjectRoot;
  }

  const resolvedPath = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(resolvedProjectRoot, targetPath);

  if (resolvedPath === resolvedProjectRoot) {
    return resolvedProjectRoot;
  }

  const normalizedProjectRoot = resolvedProjectRoot + path.sep;
  if (!resolvedPath.startsWith(normalizedProjectRoot)) {
    throw createFileTreeError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
  }

  return resolvedPath;
}

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  const integer = Math.floor(value);
  return Math.max(min, Math.min(max, integer));
}

function toPosixRelativePath(baseDir: string, entryPath: string): string {
  return path.relative(baseDir, entryPath).split(path.sep).join('/');
}

function createGitignoreChainFilter(layers: GitignoreLayer[]): FileTreeEntryFilter {
  if (layers.length === 0) {
    return includeEntryByFallbackDirectoryNames;
  }

  return (entryPath, isDirectory) => {
    if (!includeEntryByHardExclusions(entryPath, isDirectory)) return false;

    let ignored = false;
    for (const layer of layers) {
      const relativePath = toPosixRelativePath(layer.baseDir, entryPath);
      if (!relativePath || relativePath === '.' || relativePath.startsWith('../')) {
        continue;
      }
      const matchPath = isDirectory ? `${relativePath}/` : relativePath;
      const result = layer.matcher.test(matchPath);
      if (result.ignored) {
        ignored = true;
      } else if (result.unignored) {
        ignored = false;
      }
    }
    return !ignored;
  };
}

function sortTreeNodes<T extends { type: 'file' | 'directory'; name: string }>(items: T[]): T[] {
  return items.sort((left, right) => {
    if (left.type !== right.type) {
      return left.type === 'directory' ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
}

function scoreSearchMatch(
  nameLower: string,
  relativeLower: string,
  queryLower: string,
  tokens: string[],
): number | null {
  if (!queryLower) {
    return 0;
  }

  if (tokens.length > 1) {
    if (!tokens.every((token) => relativeLower.includes(token))) {
      return null;
    }
    return tokens.every((token) => nameLower.includes(token)) ? 2 : 4;
  }

  if (nameLower === queryLower || relativeLower === queryLower) {
    return 0;
  }
  if (nameLower.startsWith(queryLower)) {
    return 1;
  }
  if (nameLower.includes(queryLower)) {
    return 2;
  }
  if (relativeLower.endsWith(`/${queryLower}`)) {
    return 3;
  }
  if (relativeLower.includes(queryLower)) {
    return 4;
  }
  return null;
}

function expandWorkspacePath(workspaceRoot: string, inputPath: string): string {
  if (inputPath === '~') {
    return workspaceRoot;
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(workspaceRoot, inputPath.slice(2));
  }
  return inputPath;
}

function createConcurrencyLimiter(maximumConcurrency: number) {
  let activeOperations = 0;
  const pendingOperations: Array<() => void> = [];

  async function acquire(): Promise<void> {
    if (activeOperations < maximumConcurrency) {
      activeOperations += 1;
      return;
    }

    await new Promise<void>((resolve) => {
      pendingOperations.push(resolve);
    });
  }

  function release(): void {
    const nextOperation = pendingOperations.shift();
    if (nextOperation) {
      nextOperation();
      return;
    }

    activeOperations = Math.max(0, activeOperations - 1);
  }

  return { acquire, release };
}

function mapFileSystemError(
  error: unknown,
  messages: Partial<Record<string, { message: string; statusCode: number }>>,
): never {
  const errorCode = readErrorCode(error);
  const mappedError = errorCode ? messages[errorCode] : undefined;
  if (mappedError) {
    throw createFileTreeError(mappedError.message, mappedError.statusCode, errorCode ?? 'FILE_TREE_ERROR');
  }

  throw error;
}

/**
 * Creates File Tree workflows for the module composition root and route tests.
 * Every filesystem, project, workspace, environment, and logging dependency is
 * required explicitly so this service has no machine-wide production defaults.
 */
export function createFileTreeService(dependencies: FileTreeServiceDependencies): FileTreeServices {
  const fileSystem = dependencies.fileSystem;
  const concurrencyLimit = Number.isFinite(dependencies.fileSystemConcurrency)
    && dependencies.fileSystemConcurrency > 0
    ? Math.floor(dependencies.fileSystemConcurrency)
    : 1;
  const { acquire, release } = createConcurrencyLimiter(concurrencyLimit);

  async function resolveProjectRoot(projectId: string): Promise<string> {
    const projectRoot = await dependencies.projects.getProjectPathById(projectId);
    if (!projectRoot) {
      throw createFileTreeError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }
    return projectRoot;
  }

  async function readGitignoreLayer(directoryPath: string): Promise<GitignoreLayer | null> {
    try {
      const content = await fileSystem.readTextFile(path.join(directoryPath, '.gitignore'));
      return {
        baseDir: directoryPath,
        matcher: ignore().add(content),
      };
    } catch (error) {
      const errorCode = readErrorCode(error);
      if (errorCode !== 'ENOENT' && errorCode !== 'EACCES' && errorCode !== 'EPERM' && errorCode !== 'EISDIR') {
        dependencies.logger.error(`Error reading .gitignore in "${directoryPath}"`, error);
      }
      return null;
    }
  }

  async function buildGitignoreLayersForDirectory(
    projectRoot: string,
    targetDirectory: string,
  ): Promise<GitignoreLayer[]> {
    const resolvedRoot = path.resolve(projectRoot);
    const resolvedTarget = path.resolve(targetDirectory);
    const directoriesToCheck: string[] = [resolvedRoot];

    if (resolvedTarget !== resolvedRoot) {
      const relative = path.relative(resolvedRoot, resolvedTarget);
      let cursor = resolvedRoot;
      for (const segment of relative.split(path.sep).filter(Boolean)) {
        cursor = path.join(cursor, segment);
        directoriesToCheck.push(cursor);
      }
    }

    const layers: GitignoreLayer[] = [];
    for (const directory of directoriesToCheck) {
      const layer = await readGitignoreLayer(directory);
      if (layer) {
        layers.push(layer);
      }
    }
    return layers;
  }

  async function populateNodeMetadata(itemPath: string, name: string, isDirectory: boolean): Promise<FileTreeNode> {
    const item: FileTreeNode = {
      name,
      path: itemPath,
      type: isDirectory ? 'directory' : 'file',
      size: 0,
      modified: null,
      permissions: '000',
      permissionsRwx: '---------',
    };

    try {
      await acquire();
      try {
        const stats = await fileSystem.lstat(itemPath);
        const ownerPermissions = (stats.mode >> 6) & 7;
        const groupPermissions = (stats.mode >> 3) & 7;
        const otherPermissions = stats.mode & 7;

        item.size = stats.size;
        item.modified = stats.mtime.toISOString();
        item.permissions = `${ownerPermissions}${groupPermissions}${otherPermissions}`;
        item.permissionsRwx = permissionBitsToRwx(ownerPermissions)
          + permissionBitsToRwx(groupPermissions)
          + permissionBitsToRwx(otherPermissions);
        if (stats.isSymbolicLink()) {
          item.isSymlink = true;
        }
      } finally {
        release();
      }
    } catch {
      // Metadata failures should not hide an otherwise readable tree entry.
    }

    return item;
  }

  /**
   * Streams one directory and keeps only the entries the tree will show.
   *
   * Entries are filtered and charged against the shared budget one at a time,
   * so a pathologically large directory stops the walk at the cap instead of
   * being read into memory in full first.
   */
  async function collectVisibleEntries(
    directoryPath: string,
    includeEntry: FileTreeEntryFilter,
    remainingEntries: { value: number },
    respectNestedGitignore = false,
    parentLayers: GitignoreLayer[] = [],
  ): Promise<{ visibleEntries: FileTreeDirectoryEntry[]; activeLayers: GitignoreLayer[] }> {
    const visibleEntries: FileTreeDirectoryEntry[] = [];
    let sawNestedGitignore = false;

    await acquire();
    try {
      for await (const entry of fileSystem.openDirectory(directoryPath)) {
        const isDirectory = entry.isDirectory();
        if (respectNestedGitignore && !isDirectory && entry.name === '.gitignore') {
          sawNestedGitignore = true;
        }
        if (!includeEntry(path.join(directoryPath, entry.name), isDirectory)) {
          continue;
        }

        // Charged after visibility filtering so ignored entries never consume
        // the budget. Every recursive branch shares one counter, so the cap
        // applies to the whole tree rather than per directory.
        if (remainingEntries.value <= 0) {
          throw createFileTreeError(
            `Project file tree exceeds the ${MAXIMUM_FILE_TREE_ENTRIES.toLocaleString()} entry limit. Choose a narrower project directory or add ignore rules.`,
            413,
            'FILE_TREE_TOO_LARGE',
          );
        }
        remainingEntries.value -= 1;
        visibleEntries.push(entry);
      }
    } catch (error) {
      // The entry cap is a caller-visible outcome, not an unreadable directory.
      if (error instanceof AppError) {
        throw error;
      }
      const errorCode = readErrorCode(error);
      if (errorCode !== 'EACCES' && errorCode !== 'EPERM') {
        dependencies.logger.error(`Error reading directory "${directoryPath}"`, error);
      }
      return { visibleEntries: [], activeLayers: parentLayers };
    } finally {
      release();
    }

    if (respectNestedGitignore && sawNestedGitignore) {
      const nestedLayer = await readGitignoreLayer(directoryPath);
      if (nestedLayer) {
        const activeLayers = [...parentLayers, nestedLayer];
        const nestedFilter = createGitignoreChainFilter(activeLayers);
        const filteredEntries = visibleEntries.filter((entry) =>
          nestedFilter(path.join(directoryPath, entry.name), entry.isDirectory()),
        );
        // Refund entries filtered out by the nested .gitignore.
        remainingEntries.value += visibleEntries.length - filteredEntries.length;
        return { visibleEntries: filteredEntries, activeLayers };
      }
    }

    return { visibleEntries, activeLayers: parentLayers };
  }

  async function buildFileTree(
    directoryPath: string,
    maximumDepth: number,
    currentDepth = 0,
    includeEntry: FileTreeEntryFilter = includeEntryByFallbackDirectoryNames,
    remainingEntries = { value: MAXIMUM_FILE_TREE_ENTRIES },
    respectNestedGitignore = false,
    gitignoreLayers: GitignoreLayer[] = [],
  ): Promise<FileTreeNode[]> {
    const checkNested = respectNestedGitignore && currentDepth > 0;
    const { visibleEntries, activeLayers } = await collectVisibleEntries(
      directoryPath,
      includeEntry,
      remainingEntries,
      checkNested,
      gitignoreLayers,
    );
    const childIncludeEntry = activeLayers !== gitignoreLayers
      ? createGitignoreChainFilter(activeLayers)
      : includeEntry;

    const items = await Promise.all(visibleEntries.map(async (entry): Promise<FileTreeNode> => {
      const itemPath = path.join(directoryPath, entry.name);
      const item = await populateNodeMetadata(itemPath, entry.name, entry.isDirectory());

      // Skip recursing into pseudo-filesystems and other system-critical
      // directories (e.g. /proc, /sys) — they're never valid project roots,
      // and /proc in particular can contain thousands of virtual entries
      // that make traversal from a broad root (e.g. "/") pathologically slow.
      const isForbiddenSystemDir = FORBIDDEN_WORKSPACE_PATHS.includes(normalizeProjectPath(itemPath));

      if (entry.isDirectory() && currentDepth < maximumDepth && !isForbiddenSystemDir) {
        item.children = await buildFileTree(
          itemPath,
          maximumDepth,
          currentDepth + 1,
          childIncludeEntry,
          remainingEntries,
          respectNestedGitignore,
          activeLayers,
        );
      }

      return item;
    }));

    return sortTreeNodes(items);
  }

  /**
   * Resolves a directory the browser may list.
   *
   * naru: the browser lists folder names only, so any folder may be browsed,
   * including `/` and a drive root, to reach a project outside the home
   * folder. Whether the chosen folder may become a workspace is decided by
   * `validatePath` when the project or folder is created, which keeps the
   * read-only roots (see `READ_ONLY_ROOTS` in shared/utils) unwritable.
   */
  async function resolveBrowsablePath(targetPath: string): Promise<string> {
    try {
      return await fileSystem.realpath(targetPath);
    } catch {
      throw createFileTreeError('Directory not accessible', 404, 'DIRECTORY_NOT_ACCESSIBLE');
    }
  }

  /**
   * Resolves a path the viewer is allowed to read.
   *
   * A file reference in a transcript is normally inside the project, but a
   * background command's log lives in the system temp directory and a
   * background agent's output file is a link from there into the Claude
   * projects directory, and the transcript quotes those paths verbatim. Those
   * resolve through the read-only root policy instead of the project root.
   *
   * The agent may also point at a file in another folder of the workspace, the
   * same tree `browseWorkspace` lists, so anything under the workspace root is
   * readable too. Symlinks are resolved before that comparison. The writing
   * endpoints keep using `resolvePathInsideProject` alone, so nothing outside
   * the project can be changed.
   */
  async function resolveReadablePath(projectRoot: string, targetPath: string): Promise<string> {
    if (path.isAbsolute(targetPath)) {
      const readOnlyPath = await dependencies.workspace.resolveReadOnlyRootPath(targetPath);
      if (readOnlyPath) {
        return readOnlyPath;
      }

      const workspacePath = await resolvePathUnderRoots(targetPath, [dependencies.workspace.rootPath]);
      if (workspacePath) {
        return workspacePath;
      }
    }

    return resolvePathInsideProject(projectRoot, targetPath);
  }

  async function cleanupTemporaryFiles(files: FileTreeUploadedFile[]): Promise<void> {
    await Promise.all(files.map(async (file) => {
      try {
        await fileSystem.unlink(file.temporaryPath);
      } catch {
        // A successfully moved file no longer has a temporary source to clean.
      }
    }));
  }

  return {
    async browseWorkspace(inputPath) {
      const requestedPath = inputPath
        ? expandWorkspacePath(dependencies.workspace.rootPath, inputPath)
        : dependencies.workspace.rootPath;
      const targetPath = path.resolve(requestedPath);
      const resolvedPath = await resolveBrowsablePath(targetPath);

      try {
        await fileSystem.access(resolvedPath);
        const stats = await fileSystem.stat(resolvedPath);
        if (!stats.isDirectory()) {
          throw createFileTreeError('Path is not a directory', 400, 'NOT_A_DIRECTORY');
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw createFileTreeError('Directory not accessible', 404, 'DIRECTORY_NOT_ACCESSIBLE');
      }

      const fileTree = await buildFileTree(resolvedPath, 1);
      const registeredPaths = new Set<string>();
      await Promise.all(
        (dependencies.projects.listRegisteredProjectPaths?.() ?? []).map(async (entry) => {
          registeredPaths.add(normalizeProjectPath(entry));
          try {
            registeredPaths.add(normalizeProjectPath(await fileSystem.realpath(entry)));
          } catch {
            // ignore missing path
          }
        }),
      );

      const enriched = await Promise.all(
        fileTree
          .filter((item) => item.type === 'directory')
          .map(async (item) => {
            let isGitRepo = false;
            try {
              await fileSystem.access(path.join(item.path, '.git'));
              isGitRepo = true;
            } catch {
              // Not a git repository root.
            }
            const isRegistered = registeredPaths.has(normalizeProjectPath(item.path));
            return {
              path: item.path,
              name: item.name,
              type: 'directory' as const,
              ...(isGitRepo ? { isGitRepo: true } : {}),
              ...(isRegistered ? { isRegistered: true } : {}),
            };
          }),
      );

      const directories = enriched.sort((left, right) => {
        const leftHidden = left.name.startsWith('.');
        const rightHidden = right.name.startsWith('.');
        if (leftHidden && !rightHidden) return 1;
        if (!leftHidden && rightHidden) return -1;
        return left.name.localeCompare(right.name);
      });

      let resolvedWorkspaceRoot = dependencies.workspace.rootPath;
      try {
        resolvedWorkspaceRoot = await fileSystem.realpath(dependencies.workspace.rootPath);
      } catch {
        // The configured workspace root remains the comparison fallback.
      }

      const suggestions = resolvedPath === resolvedWorkspaceRoot
        ? [
            ...directories.filter((directory) => COMMON_WORKSPACE_DIRECTORY_NAMES.includes(directory.name)),
            ...directories.filter((directory) => !COMMON_WORKSPACE_DIRECTORY_NAMES.includes(directory.name)),
          ]
        : directories;

      const places = dependencies.listKnownFolders
        ? await dependencies.listKnownFolders().catch(() => [])
        : [];

      return { path: resolvedPath, suggestions, ...(places.length > 0 ? { places } : {}) };
    },

    async createWorkspaceFolder(folderPath) {
      const expandedPath = expandWorkspacePath(dependencies.workspace.rootPath, folderPath);
      const resolvedInput = path.resolve(expandedPath);
      const validation = await dependencies.workspace.validatePath(resolvedInput);
      if (!validation.valid) {
        throw createFileTreeError(validation.error ?? 'Path is outside the workspace root', 403, 'INVALID_WORKSPACE_PATH');
      }

      const targetPath = validation.resolvedPath || resolvedInput;
      try {
        await fileSystem.access(path.dirname(targetPath));
      } catch {
        throw createFileTreeError('Parent directory does not exist', 404, 'PARENT_DIRECTORY_NOT_FOUND');
      }

      try {
        await fileSystem.access(targetPath);
        throw createFileTreeError('Folder already exists', 409, 'FOLDER_ALREADY_EXISTS');
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        await fileSystem.makeDirectory(targetPath, false);
      } catch (error) {
        mapFileSystemError(error, {
          EEXIST: { message: 'Folder already exists', statusCode: 409 },
        });
      }

      return { success: true, path: targetPath };
    },

    async readTextFile(projectId, filePath) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = await resolveReadablePath(projectRoot, filePath);
      try {
        const content = await fileSystem.readTextFile(resolvedPath);
        return { content, path: resolvedPath };
      } catch (error) {
        mapFileSystemError(error, {
          ENOENT: { message: 'File not found', statusCode: 404 },
          EACCES: { message: 'Permission denied', statusCode: 403 },
          EISDIR: { message: 'Path is a directory, not a file', statusCode: 400 },
        });
      }
    },

    async openFile(projectId, filePath) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = await resolveReadablePath(projectRoot, filePath);
      try {
        await fileSystem.access(resolvedPath);
      } catch {
        throw createFileTreeError('File not found', 404, 'FILE_NOT_FOUND');
      }

      return {
        contentType: dependencies.resolveMimeType(resolvedPath),
        stream: fileSystem.createReadStream(resolvedPath),
      };
    },

    async saveTextFile(projectId, filePath, content) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = resolvePathInsideProject(projectRoot, filePath);
      try {
        await fileSystem.writeTextFile(resolvedPath, content);
      } catch (error) {
        mapFileSystemError(error, {
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          EACCES: { message: 'Permission denied', statusCode: 403 },
        });
      }

      return { success: true, path: resolvedPath, message: 'File saved successfully' };
    },

    async listProjectFiles(projectId, options) {
      const projectRoot = await resolveProjectRoot(projectId);
      try {
        await fileSystem.access(projectRoot);
      } catch {
        throw createFileTreeError(`Project path not found: ${projectRoot}`, 404, 'PROJECT_PATH_NOT_FOUND');
      }

      const respectGitignore = Boolean(options?.respectGitignore);
      let gitignoreLayers: GitignoreLayer[] = [];
      let includeEntry: FileTreeEntryFilter | undefined;
      if (respectGitignore) {
        const rootLayer = await readGitignoreLayer(projectRoot);
        if (rootLayer) {
          gitignoreLayers = [rootLayer];
          includeEntry = createGitignoreChainFilter(gitignoreLayers);
        }
      }

      return buildFileTree(
        projectRoot,
        10,
        0,
        includeEntry,
        { value: MAXIMUM_FILE_TREE_ENTRIES },
        respectGitignore,
        gitignoreLayers,
      );
    },

    async listProjectDirectory(projectId, options): Promise<FileTreeDirectoryPage> {
      const projectRoot = await resolveProjectRoot(projectId);
      try {
        await fileSystem.access(projectRoot);
      } catch {
        throw createFileTreeError(`Project path not found: ${projectRoot}`, 404, 'PROJECT_PATH_NOT_FOUND');
      }

      const resolvedRoot = path.resolve(projectRoot);
      const targetDirectory = resolveDirectoryInsideProjectOrRoot(resolvedRoot, options?.directoryPath);
      const limit = clampInteger(options?.limit, DEFAULT_DIRECTORY_PAGE_LIMIT, 1, MAXIMUM_DIRECTORY_PAGE_LIMIT);
      const offset = clampInteger(options?.offset, 0, 0, MAXIMUM_DIRECTORY_SCAN_ENTRIES);
      const respectGitignore = options?.respectGitignore !== false;

      if (targetDirectory !== resolvedRoot) {
        try {
          const stats = await fileSystem.lstat(targetDirectory);
          if (stats.isSymbolicLink()) {
            throw createFileTreeError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
          }
          if (!stats.isDirectory()) {
            throw createFileTreeError('Path is not a directory', 400, 'NOT_A_DIRECTORY');
          }
        } catch (error) {
          if (error instanceof AppError) throw error;
          mapFileSystemError(error, {
            ENOENT: { message: 'Directory not found', statusCode: 404 },
            EACCES: { message: 'Permission denied', statusCode: 403 },
          });
        }
      }

      const gitignoreLayers = respectGitignore
        ? await buildGitignoreLayersForDirectory(resolvedRoot, targetDirectory)
        : [];
      const includeEntry = respectGitignore
        ? createGitignoreChainFilter(gitignoreLayers)
        : includeEntryByFallbackDirectoryNames;

      const visibleEntries: Array<{ name: string; type: 'file' | 'directory' }> = [];
      let truncated = false;

      await acquire();
      try {
        for await (const entry of fileSystem.openDirectory(targetDirectory)) {
          const isDirectory = entry.isDirectory();
          if (!includeEntry(path.join(targetDirectory, entry.name), isDirectory)) {
            continue;
          }
          if (visibleEntries.length >= MAXIMUM_DIRECTORY_SCAN_ENTRIES) {
            truncated = true;
            break;
          }
          visibleEntries.push({
            name: entry.name,
            type: isDirectory ? 'directory' : 'file',
          });
        }
      } catch (error) {
        const errorCode = readErrorCode(error);
        if (errorCode === 'EACCES' || errorCode === 'EPERM') {
          return {
            path: targetDirectory,
            entries: [],
            total: 0,
            hasMore: false,
            truncated: false,
          };
        }
        dependencies.logger.error(`Error reading directory "${targetDirectory}"`, error);
        throw createFileTreeError('Directory not accessible', 404, 'DIRECTORY_NOT_ACCESSIBLE');
      } finally {
        release();
      }

      sortTreeNodes(visibleEntries);
      const pageSlice = visibleEntries.slice(offset, offset + limit);
      const entries = await Promise.all(
        pageSlice.map((entry) =>
          populateNodeMetadata(path.join(targetDirectory, entry.name), entry.name, entry.type === 'directory'),
        ),
      );

      return {
        path: targetDirectory,
        entries,
        total: visibleEntries.length,
        hasMore: offset + entries.length < visibleEntries.length,
        truncated,
      };
    },

    async searchProjectFiles(projectId, options): Promise<FileTreeSearchResult> {
      const projectRoot = await resolveProjectRoot(projectId);
      try {
        await fileSystem.access(projectRoot);
      } catch {
        throw createFileTreeError(`Project path not found: ${projectRoot}`, 404, 'PROJECT_PATH_NOT_FOUND');
      }

      const resolvedRoot = path.resolve(projectRoot);
      const query = (options?.query ?? '').trim();
      const queryLower = query.toLowerCase();
      const tokens = queryLower ? queryLower.split(/\s+/).filter(Boolean) : [];
      const targetType = options?.type ?? 'all';
      const limit = clampInteger(options?.limit, DEFAULT_SEARCH_LIMIT, 1, MAXIMUM_SEARCH_LIMIT);
      const respectGitignore = options?.respectGitignore !== false;

      const rootLayers: GitignoreLayer[] = [];
      if (respectGitignore) {
        const rootLayer = await readGitignoreLayer(resolvedRoot);
        if (rootLayer) {
          rootLayers.push(rootLayer);
        }
      }

      type SearchCandidate = {
        name: string;
        path: string;
        relativePath: string;
        type: 'file' | 'directory';
        score: number;
        depth: number;
      };

      const candidates: SearchCandidate[] = [];
      const candidateCap = queryLower ? Math.max(limit * 4, 250) : limit + 1;
      let visitedEntries = 0;
      let truncated = false;

      const queue: Array<{ dirPath: string; depth: number; layers: GitignoreLayer[] }> = [
        { dirPath: resolvedRoot, depth: 0, layers: rootLayers },
      ];

      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.depth > MAXIMUM_SEARCH_DEPTH) {
          continue;
        }
        if (visitedEntries >= MAXIMUM_SEARCH_VISITED_ENTRIES) {
          truncated = true;
          break;
        }
        if (!queryLower && candidates.length >= candidateCap) {
          truncated = true;
          break;
        }

        const rawEntries: Array<{ name: string; isDirectory: boolean }> = [];
        let sawNestedGitignore = false;
        let dirTruncated = false;

        await acquire();
        try {
          for await (const entry of fileSystem.openDirectory(current.dirPath)) {
            if (rawEntries.length >= MAXIMUM_SEARCH_DIRECTORY_ENTRIES) {
              dirTruncated = true;
              break;
            }
            const isDirectory = entry.isDirectory();
            if (respectGitignore && current.depth > 0 && !isDirectory && entry.name === '.gitignore') {
              sawNestedGitignore = true;
            }
            rawEntries.push({ name: entry.name, isDirectory });
          }
        } catch (error) {
          const errorCode = readErrorCode(error);
          if (errorCode !== 'EACCES' && errorCode !== 'EPERM') {
            dependencies.logger.error(`Error reading directory "${current.dirPath}"`, error);
          }
          continue;
        } finally {
          release();
        }

        if (dirTruncated) {
          truncated = true;
        }

        let activeLayers = current.layers;
        if (sawNestedGitignore) {
          const nestedLayer = await readGitignoreLayer(current.dirPath);
          if (nestedLayer) {
            activeLayers = [...current.layers, nestedLayer];
          }
        }

        const includeEntry = respectGitignore
          ? createGitignoreChainFilter(activeLayers)
          : includeEntryByFallbackDirectoryNames;

        // Keep sibling order deterministic across platforms.
        rawEntries.sort((left, right) => {
          if (left.isDirectory !== right.isDirectory) {
            return left.isDirectory ? -1 : 1;
          }
          return left.name.localeCompare(right.name);
        });

        for (const entry of rawEntries) {
          const entryPath = path.join(current.dirPath, entry.name);
          if (!includeEntry(entryPath, entry.isDirectory)) {
            continue;
          }

          visitedEntries += 1;
          if (visitedEntries > MAXIMUM_SEARCH_VISITED_ENTRIES) {
            truncated = true;
            break;
          }

          const entryType: 'file' | 'directory' = entry.isDirectory ? 'directory' : 'file';
          const relativePath = toPosixRelativePath(resolvedRoot, entryPath);

          if (targetType === 'all' || targetType === entryType) {
            const score = scoreSearchMatch(
              entry.name.toLowerCase(),
              relativePath.toLowerCase(),
              queryLower,
              tokens,
            );
            if (score !== null) {
              if (candidates.length < candidateCap) {
                candidates.push({
                  name: entry.name,
                  path: entryPath,
                  relativePath,
                  type: entryType,
                  score,
                  depth: current.depth,
                });
              } else {
                truncated = true;
              }
            }
          }

          if (
            entry.isDirectory
            && current.depth < MAXIMUM_SEARCH_DEPTH
            && !FORBIDDEN_WORKSPACE_PATHS.includes(normalizeProjectPath(entryPath))
          ) {
            queue.push({
              dirPath: entryPath,
              depth: current.depth + 1,
              layers: activeLayers,
            });
          }

          if (!queryLower && candidates.length >= candidateCap) {
            truncated = true;
            break;
          }
        }
      }

      if (queryLower) {
        candidates.sort((left, right) => {
          if (left.score !== right.score) return left.score - right.score;
          if (left.depth !== right.depth) return left.depth - right.depth;
          if (left.relativePath.length !== right.relativePath.length) {
            return left.relativePath.length - right.relativePath.length;
          }
          return left.relativePath.localeCompare(right.relativePath);
        });
      }

      if (candidates.length > limit) {
        truncated = true;
      }

      const winners = candidates.slice(0, limit);
      const results: FileTreeSearchEntry[] = await Promise.all(
        winners.map(async (candidate) => {
          const metadata = await populateNodeMetadata(
            candidate.path,
            candidate.name,
            candidate.type === 'directory',
          );
          return {
            name: metadata.name,
            path: metadata.path,
            relativePath: candidate.relativePath,
            type: metadata.type,
            size: metadata.size,
            modified: metadata.modified,
            permissions: metadata.permissions,
            permissionsRwx: metadata.permissionsRwx,
            ...(metadata.isSymlink ? { isSymlink: true } : {}),
          };
        }),
      );

      return { query, results, truncated };
    },

    async createEntry(input) {
      validateFilename(input.name);
      const projectRoot = await resolveProjectRoot(input.projectId);
      const targetPath = input.parentPath
        ? path.join(input.parentPath, input.name)
        : input.name;
      const resolvedPath = resolvePathInsideProject(projectRoot, targetPath);

      try {
        await fileSystem.access(resolvedPath);
        throw createFileTreeError(
          `${input.type === 'file' ? 'File' : 'Directory'} already exists`,
          409,
          'FILE_TREE_ENTRY_EXISTS',
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        if (input.type === 'directory') {
          await fileSystem.makeDirectory(resolvedPath, false);
        } else {
          const parentDirectory = path.dirname(resolvedPath);
          try {
            await fileSystem.access(parentDirectory);
          } catch {
            await fileSystem.makeDirectory(parentDirectory, true);
          }
          await fileSystem.writeTextFile(resolvedPath, '');
        }
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'Parent directory not found', statusCode: 404 },
        });
      }

      return {
        success: true,
        path: resolvedPath,
        name: input.name,
        type: input.type,
        message: `${input.type === 'file' ? 'File' : 'Directory'} created successfully`,
      };
    },

    async renameEntry(input) {
      validateFilename(input.newName);
      const projectRoot = await resolveProjectRoot(input.projectId);
      const resolvedOldPath = resolvePathInsideProject(projectRoot, input.oldPath);

      try {
        await fileSystem.access(resolvedOldPath);
      } catch {
        throw createFileTreeError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
      }

      const resolvedNewPath = path.join(path.dirname(resolvedOldPath), input.newName);
      resolvePathInsideProject(projectRoot, resolvedNewPath);
      try {
        await fileSystem.access(resolvedNewPath);
        throw createFileTreeError(
          'A file or directory with this name already exists',
          409,
          'FILE_TREE_ENTRY_EXISTS',
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        await fileSystem.rename(resolvedOldPath, resolvedNewPath);
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          EXDEV: { message: 'Cannot move across different filesystems', statusCode: 400 },
        });
      }

      return {
        success: true,
        oldPath: resolvedOldPath,
        newPath: resolvedNewPath,
        newName: input.newName,
        message: 'Renamed successfully',
      };
    },

    async deleteEntry(input) {
      const projectRoot = await resolveProjectRoot(input.projectId);
      const resolvedPath = resolvePathInsideProject(projectRoot, input.targetPath);
      let stats;
      try {
        stats = await fileSystem.stat(resolvedPath);
      } catch {
        throw createFileTreeError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
      }

      if (resolvedPath === path.resolve(projectRoot)) {
        throw createFileTreeError('Cannot delete project root directory', 403, 'PROJECT_ROOT_DELETE_FORBIDDEN');
      }

      try {
        if (stats.isDirectory()) {
          await fileSystem.removeDirectory(resolvedPath);
        } else {
          await fileSystem.unlink(resolvedPath);
        }
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          ENOTEMPTY: { message: 'Directory is not empty', statusCode: 400 },
        });
      }

      const entryType = stats.isDirectory() ? 'directory' as const : 'file' as const;
      return {
        success: true,
        path: resolvedPath,
        type: entryType,
        message: 'Deleted successfully',
      };
    },

    async storeUploadedFiles(input) {
      if (input.files.length === 0) {
        throw createFileTreeError('No files provided', 400, 'UPLOAD_FILES_REQUIRED');
      }

      try {
        const projectRoot = await resolveProjectRoot(input.projectId);
        const resolvedTargetDirectory = !input.targetPath
          || input.targetPath === '.'
          || input.targetPath === './'
          ? path.resolve(projectRoot)
          : resolvePathInsideProject(projectRoot, input.targetPath);

        try {
          await fileSystem.access(resolvedTargetDirectory);
        } catch {
          await fileSystem.makeDirectory(resolvedTargetDirectory, true);
        }

        const uploadedFiles: Array<{ name: string; path: string; size: number; mimeType: string }> = [];
        for (let fileIndex = 0; fileIndex < input.files.length; fileIndex += 1) {
          const file = input.files[fileIndex];
          const fileName = input.relativePaths[fileIndex] || file.originalName;
          const destinationPath = path.join(resolvedTargetDirectory, fileName);

          try {
            resolvePathInsideProject(projectRoot, destinationPath);
          } catch (error) {
            if (error instanceof AppError && error.statusCode === 403) {
              await cleanupTemporaryFiles([file]);
              continue;
            }
            throw error;
          }

          const parentDirectory = path.dirname(destinationPath);
          try {
            await fileSystem.access(parentDirectory);
          } catch {
            await fileSystem.makeDirectory(parentDirectory, true);
          }

          await fileSystem.copyFile(file.temporaryPath, destinationPath);
          await fileSystem.unlink(file.temporaryPath);
          uploadedFiles.push({
            name: fileName,
            path: destinationPath,
            size: file.size,
            mimeType: file.mimeType,
          });
        }

        return {
          success: true,
          files: uploadedFiles,
          uploadedCount: uploadedFiles.length,
          requestedFileCount: input.requestedFileCount,
          targetPath: resolvedTargetDirectory,
          message: `Uploaded ${uploadedFiles.length} ${uploadedFiles.length === 1 ? 'file' : 'files'} successfully`,
        };
      } catch (error) {
        await cleanupTemporaryFiles(input.files);
        if (readErrorCode(error) === 'EACCES') {
          throw createFileTreeError('Permission denied', 403, 'EACCES');
        }
        if (error instanceof AppError) throw error;
        dependencies.logger.error(`Error uploading files: ${readErrorMessage(error)}`, error);
        throw error;
      }
    },
  };
}
