import { authenticatedFetch } from '@/shared/api';
import type { ProjectOrderUpdate } from '@/modules/sidebar/utils/projectReorder';

/**
 * naru: writes a section's new order with the display endpoint the sidebar
 * dialog already uses, one project at a time.
 *
 * One request per project rather than one bulk call: a section can hold
 * projects from several computers, and the hub relays a request to the computer
 * that owns the project named in it (`hub.routing.ts`). A bulk body naming
 * several computers' projects has no single target.
 */
export const saveProjectOrder = async (updates: readonly ProjectOrderUpdate[]): Promise<void> => {
  for (const { projectId, sortOrder } of updates) {
    const response = await authenticatedFetch(`/api/projects/${encodeURIComponent(projectId)}/display`, {
      method: 'PATCH',
      body: JSON.stringify({ sortOrder }),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
  }
};
