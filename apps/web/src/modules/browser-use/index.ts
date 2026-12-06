import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const BrowserUsePanel = lazyView(() => import('@/modules/browser-use/BrowserUsePanel'));
export { useBrowserUseEnabled } from '@/modules/browser-use/hooks/useBrowserUseEnabled';
