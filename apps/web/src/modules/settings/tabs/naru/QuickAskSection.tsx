import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import type { AgentSettingsProject } from '@/shared/types';
import {
  isDefaultQuickAskProject,
  resolveQuickAskProject,
  useQuickAskProjectId,
  type QuickAskCandidate,
} from '@/shared/quickAskTarget';

/** The sidebar's projects arrive typed loosely; quick ask needs their id, name and computer. */
type QuickAskOption = QuickAskCandidate & { computerName?: string };

function quickAskOptions(projects: AgentSettingsProject[]): QuickAskOption[] {
  return projects
    .map((project) => ({ ...project, projectId: project.projectId || project.name }))
    .filter((project) => project.projectId.length > 0)
    .map((project) => ({
      projectId: project.projectId,
      displayName: project.displayName || project.name,
      name: project.name,
      fullPath: project.fullPath,
      computerId: project.computerId,
      computerName: project.computerName,
    }));
}

/** naru: where Alt+Space's first line sends (Settings > Shortcuts; was Settings > Work until 2026-11-13). */
export default function QuickAskSection({ projects = [] }: { projects?: AgentSettingsProject[] }) {
  const { t } = useTranslation('settings');
  const [quickAskProjectId, setQuickAskProjectId] = useQuickAskProjectId();
  const quickAskChoices = quickAskOptions(projects);
  const quickAskTarget = resolveQuickAskProject(quickAskChoices, quickAskProjectId);
  const defaultQuickAsk = quickAskChoices.find(isDefaultQuickAskProject) ?? null;

  return (
    <SettingsSection title={t('naru.work.quickAskTitle')} description={t('naru.work.quickAskDescription')}>
      <SettingsCard>
        <SettingsRow label={t('naru.work.quickAskProject')} description={t('naru.work.quickAskProjectHint')}>
          <select
            // '' = the default (this computer's "search"); a stored id that no longer exists falls back to it too.
            value={quickAskTarget && quickAskTarget.projectId !== defaultQuickAsk?.projectId ? quickAskTarget.projectId : ''}
            onChange={(event) => setQuickAskProjectId(event.target.value || null)}
            aria-label={t('naru.work.quickAskProject')}
            className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-56"
          >
            <option value="">{defaultQuickAsk ? t('naru.work.quickAskDefault') : t('naru.work.quickAskDefaultMissing')}</option>
            {quickAskChoices
              .filter((project) => project.projectId !== defaultQuickAsk?.projectId)
              .map((project) => (
                <option key={project.projectId} value={project.projectId}>
                  {project.computerName ? `${project.displayName} · ${project.computerName}` : project.displayName}
                </option>
              ))}
          </select>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
