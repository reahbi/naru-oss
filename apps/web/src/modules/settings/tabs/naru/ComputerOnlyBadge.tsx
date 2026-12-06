import { useTranslation } from 'react-i18next';

import { useComputerOnly, type SharedGroupId } from '@/shared/sharedSettings';

/** naru (one-settings §2): "이 컴퓨터만 다름" beside a setting this computer keeps as its own. */
export default function ComputerOnlyBadge({ group }: { group: SharedGroupId }) {
  const { t } = useTranslation('settings');
  if (!useComputerOnly(group)) return null;
  return (
    <span
      className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium normal-case tracking-normal text-amber-700 dark:text-amber-400"
      title={t('naru.computerOnly.badgeHint')}
      data-naru="computer-only-badge"
    >
      {t('naru.computerOnly.badge')}
    </span>
  );
}
