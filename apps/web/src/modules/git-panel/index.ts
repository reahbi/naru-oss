import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const GitPanel = lazyView(() => import('@/modules/git-panel/GitPanel'));
