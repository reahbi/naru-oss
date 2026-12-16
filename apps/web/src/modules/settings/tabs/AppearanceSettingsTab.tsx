import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';

import { useUiPreferences, useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { useTheme } from '@/shared/context/ThemeContext';
import { useUiStyle } from '@/shared/context/UiStyleContext';
import { fetchPackList, isBuiltinUiStyle } from '@/shared/uiStyle';
import type { PackSummary } from '@/shared/uiStyle';
import type { CodeEditorSettingsState, ProjectSortOrder, ThemeMode } from '@/shared/types';
import { LanguageSelector } from '@/modules/i18n';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

type AppearanceSettingsTabProps = {
  projectSortOrder: ProjectSortOrder;
  onProjectSortOrderChange: (value: ProjectSortOrder) => void;
  codeEditorSettings: CodeEditorSettingsState;
  onCodeEditorWordWrapChange: (value: boolean) => void;
  onCodeEditorShowMinimapChange: (value: boolean) => void;
  onCodeEditorLineNumbersChange: (value: boolean) => void;
  onCodeEditorFontSizeChange: (value: string) => void;
  /** naru (theming P1): the look is picked in its own tab now; this row opens it. */
  onOpenTheme?: () => void;
};

/** Rendered by Settings for the "appearance" tab (naru: "Screen") — look and language, the sidebar and the code editor. The chat column's width, font and folding moved to the "chat" tab on 2026-11-13. */
export default function AppearanceSettingsTab({
  projectSortOrder,
  onProjectSortOrderChange,
  codeEditorSettings,
  onCodeEditorWordWrapChange,
  onCodeEditorShowMinimapChange,
  onCodeEditorLineNumbersChange,
  onCodeEditorFontSizeChange,
  onOpenTheme,
}: AppearanceSettingsTabProps) {
  const { t, i18n } = useTranslation('settings');
  const { themeMode, setThemeMode } = useTheme();
  const { uiStyle } = useUiStyle();
  // naru (docs/specs/theming.md): the name of the look in use, for the row that opens the Theme tab.
  const [packs, setPacks] = useState<PackSummary[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fetchPackList().then((list) => { if (!cancelled) setPacks(list); });
    return () => { cancelled = true; };
  }, []);
  const packName = (pack: PackSummary) => (i18n.language?.startsWith('ko') ? pack.name.ko : pack.name.en);
  const lookName = isBuiltinUiStyle(uiStyle)
    ? t(`appearanceSettings.uiStyle.options.${uiStyle}`, { defaultValue: { warm: 'Warm', classic: 'Plain', sumuk: 'Ink wash' }[uiStyle] })
    : (() => { const pack = packs.find((entry) => entry.id === uiStyle); return pack ? packName(pack) : uiStyle; })();
  const preferences = useUiPreferences();
  const setPreference = useSetUiPreference();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('appearanceSettings.lookSection', { defaultValue: 'Look & language' })}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.theme.label')}
            description={t('appearanceSettings.theme.description')}
          >
            <select
              value={themeMode}
              onChange={(event) => setThemeMode(event.target.value as ThemeMode)}
              aria-label={t('appearanceSettings.theme.label')}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
            >
              <option value="light">{t('appearanceSettings.theme.light')}</option>
              <option value="dark">{t('appearanceSettings.theme.dark')}</option>
              <option value="system">{t('appearanceSettings.theme.system')}</option>
            </select>
          </SettingsRow>
          <SettingsRow
            label={t('themeSettings.lookRow.label', { defaultValue: 'Theme' })}
            description={t('themeSettings.lookRow.description', { name: lookName, defaultValue: 'Now: {{name}}. Colours, pictures and wording are picked in the Theme tab.' })}
          >
            <button
              type="button"
              onClick={onOpenTheme}
              data-naru="open-theme-tab"
              className="inline-flex items-center gap-1 rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              {t('themeSettings.lookRow.open', { defaultValue: 'Open the Theme tab' })}
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </SettingsRow>
          <LanguageSelector />
        </SettingsCard>
      </SettingsSection>

      {/* naru (2026-12-16): only the Shell and Git tabs can be hidden; they show by default. */}
      <SettingsSection title={t('appearanceSettings.terminalGitTabs.section', { defaultValue: 'Top tabs' })}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.terminalGitTabs.label', { defaultValue: 'Show the terminal and Git tabs' })}
            description={t('appearanceSettings.terminalGitTabs.description', { defaultValue: 'Turn off to hide the Shell and Source Control tabs at the top. The other tabs always show.' })}
          >
            <SettingsToggle
              checked={!preferences.simpleMode}
              onChange={(value) => setPreference('simpleMode', !value)}
              ariaLabel={t('appearanceSettings.terminalGitTabs.label', { defaultValue: 'Show the terminal and Git tabs' })}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.keepProjectsExpanded.section', { defaultValue: 'Sidebar' })}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.projectSorting.label')}
            description={t('appearanceSettings.projectSorting.description')}
          >
            <select
              value={projectSortOrder}
              onChange={(event) => onProjectSortOrderChange(event.target.value as ProjectSortOrder)}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
            >
              <option value="name">{t('appearanceSettings.projectSorting.alphabetical')}</option>
              <option value="date">{t('appearanceSettings.projectSorting.recentActivity')}</option>
            </select>
          </SettingsRow>
          <SettingsRow
            label={t('appearanceSettings.projectRail.label', { defaultValue: 'Project rail' })}
            description={t('appearanceSettings.projectRail.description', { defaultValue: 'The column of projects at the left of the sidebar: narrow seals with initials, or a wider column with full names.' })}
          >
            <select
              value={preferences.sidebarRailNames ? 'names' : 'seals'}
              onChange={(event) => setPreference('sidebarRailNames', event.target.value === 'names')}
              aria-label={t('appearanceSettings.projectRail.label', { defaultValue: 'Project rail' })}
              data-naru="project-rail-style"
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
            >
              <option value="seals">{t('appearanceSettings.projectRail.seals', { defaultValue: 'Seals (narrow)' })}</option>
              <option value="names">{t('appearanceSettings.projectRail.names', { defaultValue: 'Names (wide)' })}</option>
            </select>
          </SettingsRow>
          <SettingsRow
            label={t('appearanceSettings.keepProjectsExpanded.label', { defaultValue: 'Keep projects expanded' })}
            description={t('appearanceSettings.keepProjectsExpanded.description', { defaultValue: 'Open several projects together and remember them after reloading.' })}
          >
            <SettingsToggle
              checked={preferences.keepProjectsExpanded}
              onChange={(value) => setPreference('keepProjectsExpanded', value)}
              ariaLabel={t('appearanceSettings.keepProjectsExpanded.label', { defaultValue: 'Keep projects expanded' })}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.codeEditor.title')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.codeEditor.wordWrap.label')}
            description={t('appearanceSettings.codeEditor.wordWrap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.wordWrap}
              onChange={onCodeEditorWordWrapChange}
              ariaLabel={t('appearanceSettings.codeEditor.wordWrap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.showMinimap.label')}
            description={t('appearanceSettings.codeEditor.showMinimap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.showMinimap}
              onChange={onCodeEditorShowMinimapChange}
              ariaLabel={t('appearanceSettings.codeEditor.showMinimap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.lineNumbers.label')}
            description={t('appearanceSettings.codeEditor.lineNumbers.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.lineNumbers}
              onChange={onCodeEditorLineNumbersChange}
              ariaLabel={t('appearanceSettings.codeEditor.lineNumbers.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.fontSize.label')}
            description={t('appearanceSettings.codeEditor.fontSize.description')}
          >
            <select
              value={codeEditorSettings.fontSize}
              onChange={(event) => onCodeEditorFontSizeChange(event.target.value)}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-28"
            >
              <option value="10">10px</option>
              <option value="11">11px</option>
              <option value="12">12px</option>
              <option value="13">13px</option>
              <option value="14">14px</option>
              <option value="15">15px</option>
              <option value="16">16px</option>
              <option value="18">18px</option>
              <option value="20">20px</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
