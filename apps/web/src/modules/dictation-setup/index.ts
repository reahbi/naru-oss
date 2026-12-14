// naru (2026-12-09): "speak to type" install on this computer — first-run step and Settings › Voice.
export { default as DictationSetupCard } from '@/modules/dictation-setup/DictationSetupCard';
export {
  refreshDictationSetup,
  resetDictationSetupForTests,
  startDictationInstall,
  useDictationSetup,
} from '@/modules/dictation-setup/dictationSetupStore';
export type { DictationSetupStatus } from '@/modules/dictation-setup/dictationSetupStore';
