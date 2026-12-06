/**
 * naru (startup-speed S3, 2026-12-02): the loading screen covers the main area
 * only while nothing is selected. A conversation opened by its address
 * (desktop restore, notification, deck, link) is resolved on its own through
 * `/api/providers/sessions/:id` in ~0.2 s; covering it until the whole sidebar
 * list arrived held its transcript request back for 3–5 s. When the list
 * lands, `mergeProjectSelectionMetadata` fills in what the quick lookup lacks —
 * the same path older and archived conversation links have always taken.
 */
export function showsLoadingScreen(isLoading: boolean, selectedProject: unknown): boolean {
  return isLoading && !selectedProject;
}
