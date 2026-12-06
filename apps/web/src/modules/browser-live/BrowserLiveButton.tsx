import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, Globe } from 'lucide-react';

import { ActionMenu } from '@/shared/ui';
import BrowserLiveViewer from '@/modules/browser-live/BrowserLiveViewer';
import type { LiveBrowser } from '@/modules/browser-live/protocol';

/**
 * naru (M13, docs/specs/browser-login.md §6.5, §6.6): the header's way into the
 * live view without a login request — first pick the browser (Aside, or the naru
 * Chrome Claude drives), then watch only, until [조작하기] (refused while this
 * session's Claude turn is running).
 */
export default function BrowserLiveButton({ computerId, computerName, sessionId }: { computerId?: string | null; computerName?: string | null; sessionId?: string | null }) {
  const { t } = useTranslation('chat');
  const [browser, setBrowser] = useState<LiveBrowser | null>(null);
  const label = t('naruBrowserLogin.headerButton');
  return (
    <span className="inline-flex shrink-0" data-naru="browser-live-open">
      <ActionMenu
        label={label}
        ariaLabel={label}
        icon={Globe}
        iconOnly
        variant="ghost"
        size="sm"
        portal
        triggerClassName="h-8 w-8 rounded-lg p-0 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        items={[
          {
            key: 'aside',
            label: t('naruBrowserLogin.pickAside'),
            description: t('naruBrowserLogin.pickAsideHint'),
            icon: Globe,
            onSelect: () => setBrowser('aside'),
          },
          {
            key: 'chrome',
            label: t('naruBrowserLogin.pickChrome'),
            description: t('naruBrowserLogin.pickChromeHint'),
            icon: AppWindow,
            onSelect: () => setBrowser('chrome'),
          },
        ]}
      />
      <BrowserLiveViewer
        open={browser !== null}
        onClose={() => setBrowser(null)}
        computerId={computerId}
        computerName={computerName}
        sessionId={sessionId}
        browser={browser ?? 'aside'}
      />
    </span>
  );
}
