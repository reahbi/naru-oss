import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { NARU_WORDMARK_FONT_FAMILY } from '@/shared/constants';
import { Button, NaruLogo } from '@/shared/ui';
import { useVersionCheck } from '@/shared/hooks/useVersionCheck';
import { OPEN_WELCOME_TOUR_EVENT } from '@/modules/welcome-tour';

// naru is a modified CloudCLI (AGPL-3.0-or-later). The upstream promo blocks —
// "Star on GitHub", the hosted CTA and the Pro feature cards — are gone; what
// stays is the attribution (§7) and corresponding source link (§13) in one place.
const NARU_SOURCE_URL = 'https://github.com/reahbi/naru-oss';
const UPSTREAM_REPO_URL = 'https://github.com/siteboon/claudecodeui';

/** Rendered by Settings for the "about" tab, showing the app name, version and licence. */
export default function AboutTab() {
  const { t } = useTranslation('settings');
  const { currentVersion } = useVersionCheck('siteboon', 'claudecodeui');

  return (
    <div className="space-y-6">
      {/* Logo + name */}
      <div className="flex items-center gap-3">
        <NaruLogo className="h-10 w-10 flex-shrink-0 rounded-[9px] shadow-sm" />
        <div>
          <span
            className="text-base font-semibold text-foreground"
            style={{ fontFamily: NARU_WORDMARK_FONT_FAMILY }}
          >
            Naru
          </span>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t('about.tagline')}
          </p>
        </div>
      </div>

      <div className="border-t border-border/50 pt-4">
        <p className="text-sm text-muted-foreground">{t('about.tourHint')}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          data-naru="about-open-tour"
          onClick={() => window.dispatchEvent(new Event(OPEN_WELCOME_TOUR_EVENT))}
        >
          {t('about.openTour')}
        </Button>
      </div>

      {/* Licence and origin */}
      <div className="border-t border-border/50 pt-4">
        <p className="text-xs text-muted-foreground">
          {t('about.basedOn')}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-4">
          <a
            href={NARU_SOURCE_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-naru="about-source-link"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:underline"
          >
            {t('about.sourceCode')}
            <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={UPSTREAM_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground hover:underline"
          >
            {t('about.learnMore')}
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        <p className="mt-3 text-xs text-muted-foreground/70">
          {t('about.licensed')} · {t('about.baseVersion', { version: currentVersion })}
        </p>
        <p className="mt-1 text-xs text-muted-foreground/60">
          {t('about.notAffiliated')}
        </p>
      </div>
    </div>
  );
}
