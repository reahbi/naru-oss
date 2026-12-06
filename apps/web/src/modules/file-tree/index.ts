import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const FileTree = lazyView(() => import('@/modules/file-tree/FileTree'));
