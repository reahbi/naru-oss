import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const Shell = lazyView(() => import('@/modules/shell/Shell'));
