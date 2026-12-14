import { geminiPlanUsage, planUsage } from '@/modules/plan-usage/index.js';
import { invalidateClaudePlanMetaCache } from '@/modules/plan-usage/claude-plan-meta.js';
import { claudeWarmHold } from '@/shared/claude-warm-hold.js';
import { resetResidentAgyBrains } from '@/modules/secretary/index.js';

import { createAccountQuotaProber } from './account-quota.prober.js';
import { createProviderAccountsService } from './account-rotation.service.js';

const prober = createAccountQuotaProber({
  probeActiveClaude: async () => {
    const state = await planUsage.refreshNow({ waitMs: 12_000 });
    return state.available ? state.usage : null;
  },
});

export const providerAccountsService = createProviderAccountsService({
  prober,
  onAccountSwitched: ({ provider, account }) => {
    if (provider === 'gemini') {
      resetResidentAgyBrains();
      geminiPlanUsage.reset();
      if (account.usage) {
        geminiPlanUsage.record(account.usage);
      }
      void geminiPlanUsage.refreshInBackground({ force: true });
    } else if (provider === 'claude') {
      claudeWarmHold.invalidateAll('account_switched');
      invalidateClaudePlanMetaCache();
      planUsage.reset();
      if (account.usage) {
        planUsage.record(account.usage);
      }
      void planUsage.refreshInBackground({ force: true });
    }
  },
});
