import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const Settings = lazyView(() => import('@/modules/settings/Settings'));
export { default as DeviceConnectSection } from '@/modules/settings/tabs/naru/DeviceConnectSection';
export { default as HubAddComputer, type AddedComputer } from '@/modules/settings/tabs/naru/HubAddComputer';
