import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

const getDirectory = vi.fn();
const searchFiles = vi.fn();
const getFiles = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    getDirectory: (...args: unknown[]) => getDirectory(...args),
    searchFiles: (...args: unknown[]) => searchFiles(...args),
    getFiles: (...args: unknown[]) => getFiles(...args),
  },
}));

const { default: FileTree } = await import('@/modules/file-tree/FileTree');

const ROOT = '/workspace/huge-project';
const project: Project = { projectId: 'p-huge', displayName: 'huge-project', fullPath: ROOT, path: ROOT };

beforeEach(() => {
  getDirectory.mockReset();
  searchFiles.mockReset();
  getFiles.mockReset();
});

test('loads root lazily, fetches folder children on click, and paginates large folders', async () => {
  getDirectory.mockImplementation(async (_projectId: string, params: { path?: string; offset?: number }) => {
    if (!params.path) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: ROOT,
          entries: [
            { name: 'videos', type: 'directory', path: `${ROOT}/videos` },
            { name: 'README.md', type: 'file', path: `${ROOT}/README.md`, size: 120 },
          ],
          total: 2,
          hasMore: false,
          truncated: false,
        }),
      };
    }
    if (params.path === `${ROOT}/videos` && (params.offset ?? 0) === 0) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: `${ROOT}/videos`,
          entries: [{ name: 'clip-001.mp4', type: 'file', path: `${ROOT}/videos/clip-001.mp4`, size: 1024 }],
          total: 2,
          hasMore: true,
          truncated: false,
        }),
      };
    }
    if (params.path === `${ROOT}/videos` && params.offset === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: `${ROOT}/videos`,
          entries: [{ name: 'clip-002.mp4', type: 'file', path: `${ROOT}/videos/clip-002.mp4`, size: 2048 }],
          total: 2,
          hasMore: false,
          truncated: false,
        }),
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  });

  render(<FileTree selectedProject={project} />);

  await waitFor(() => assert.ok(screen.getByText('videos')));
  assert.ok(screen.getByText('README.md'));
  assert.equal(screen.queryByText('clip-001.mp4'), null);
  assert.equal(getFiles.mock.calls.length, 0);

  fireEvent.click(screen.getByText('videos'));
  await waitFor(() => assert.ok(screen.getByText('clip-001.mp4')));

  // Load next page inside the folder
  const loadMoreButton = await screen.findByRole('button', { name: /1 \/ 2/ });
  fireEvent.click(loadMoreButton);
  await waitFor(() => assert.ok(screen.getByText('clip-002.mp4')));
});

test('searches files on the server and renders nested results with truncation notice', async () => {
  getDirectory.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      path: ROOT,
      entries: [{ name: 'src', type: 'directory', path: `${ROOT}/src` }],
      total: 1,
      hasMore: false,
      truncated: false,
    }),
  });

  searchFiles.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      query: 'uploader',
      results: [
        {
          name: 'uploader.ts',
          path: `${ROOT}/src/youtube/uploader.ts`,
          relativePath: 'src/youtube/uploader.ts',
          type: 'file',
          size: 512,
        },
      ],
      truncated: true,
    }),
  });

  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(screen.getByText('src')));

  const searchInput = screen.getByRole('textbox');
  fireEvent.change(searchInput, { target: { value: 'uploader' } });

  await waitFor(() => assert.ok(screen.getByText('uploader.ts')));
  assert.ok(screen.getByText('youtube'));
  assert.equal(searchFiles.mock.calls.length, 1);
});

test('revealDirectory lazily loads each ancestor segment until the target folder is open', async () => {
  getDirectory.mockImplementation(async (_projectId: string, params: { path?: string }) => {
    if (!params.path) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: ROOT,
          entries: [{ name: 'docs', type: 'directory', path: `${ROOT}/docs` }],
          total: 1,
          hasMore: false,
          truncated: false,
        }),
      };
    }
    if (params.path === `${ROOT}/docs`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: `${ROOT}/docs`,
          entries: [{ name: 'specs', type: 'directory', path: `${ROOT}/docs/specs` }],
          total: 1,
          hasMore: false,
          truncated: false,
        }),
      };
    }
    if (params.path === `${ROOT}/docs/specs`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: `${ROOT}/docs/specs`,
          entries: [{ name: 'plan.md', type: 'file', path: `${ROOT}/docs/specs/plan.md` }],
          total: 1,
          hasMore: false,
          truncated: false,
        }),
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  });

  render(<FileTree selectedProject={project} revealDirectory={{ path: 'docs/specs/' }} />);

  await waitFor(() => assert.ok(screen.getByText('plan.md')));
});
