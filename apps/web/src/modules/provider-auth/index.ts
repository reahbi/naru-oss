export { default as ProviderLoginModal } from '@/modules/provider-auth/ProviderLoginModal';
export { useProviderAuthStatus } from '@/modules/provider-auth/hooks/useProviderAuthStatus';
export {
  useLoginWindowRecheck,
  LOGIN_STATUS_POLL_MS,
  isFreshLogin,
  snapshotLoginBaseline,
  type LoginBaseline,
} from '@/modules/provider-auth/hooks/useLoginWindowRecheck';
export { default as CliSetupModal } from '@/modules/provider-auth/CliSetupModal';
