import { PanelRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';

/** Asks the quick-settings drawer, wherever it is mounted, to open or close. */
export const QUICK_SETTINGS_TOGGLE_EVENT = 'naru:toggle-quick-settings';

/** naru: opens the drawer from the header row; the floating edge handle stays for narrow screens only. */
export function QuickSettingsToggleButton({ className }: { className?: string }) {
  const { t } = useTranslation('settings');
  const label = t('quickSettings.dragHandle.openPanel');
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(QUICK_SETTINGS_TOGGLE_EVENT))}
      aria-label={label}
      title={label}
      data-naru="quick-settings-toggle"
      className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground', className)}
    >
      <PanelRight className="h-4 w-4" aria-hidden />
    </button>
  );
}
