import { useTranslation } from 'react-i18next';

import { useChatAppearance } from '@/shared/context/ChatAppearanceContext';
import { useUiPreferences, useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { CHAT_FONT_SIZES, CHAT_WIDTH_OPTIONS } from '@/shared/chatAppearance';
import type { ChatWidthId } from '@/shared/chatAppearance';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

/** The quick panel's chat switches, also kept here so every chat setting has one home in Settings. */
const CHAT_TOGGLES = [
  { key: 'showThinking', labelKey: 'quickSettings.showThinking', descriptionKey: 'chatSettings.showThinkingHint', fallback: "Show Claude's thinking blocks in the chat." },
  { key: 'showRawParameters', labelKey: 'quickSettings.showRawParameters', descriptionKey: 'chatSettings.showRawParametersHint', fallback: 'Show the raw input each tool call was given.' },
  { key: 'sendByCtrlEnter', labelKey: 'quickSettings.sendByCtrlEnter', descriptionKey: 'quickSettings.sendByCtrlEnterDescription', fallback: '' },
  { key: 'showPromptHints', labelKey: 'chatSettings.showPromptHints', descriptionKey: 'chatSettings.showPromptHintsHint', fallback: 'Show a suggested follow-up in an empty composer. Press → or click to fill it.' },
  { key: 'defaultStartInWorktree', labelKey: 'chatSettings.defaultStartInWorktree', descriptionKey: 'chatSettings.defaultStartInWorktreeHint', fallback: 'Start new chats in a git worktree by default. You can still dismiss the worktree chip before sending.' },
] as const;

/**
 * naru (2026-11-13): Settings > Chat — how a session's chat looks and sends:
 * the column (moved from Appearance) and the switches that until now lived
 * only in the quick settings panel.
 */
export default function ChatSettingsTab() {
  const { t } = useTranslation('settings');
  const preferences = useUiPreferences();
  const setPreference = useSetUiPreference();
  const { chatAppearance, setChatAppearance } = useChatAppearance();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('appearanceSettings.chat.title', { defaultValue: 'Chat' })}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.chat.width.label', { defaultValue: 'Chat width' })}
            description={t('appearanceSettings.chat.width.description', { defaultValue: 'How wide the messages and the composer are. A narrower column leaves more margin at the sides.' })}
          >
            <select
              value={chatAppearance.widthId}
              onChange={(event) => setChatAppearance({
                ...chatAppearance,
                widthId: event.target.value as ChatWidthId,
              })}
              aria-label={t('appearanceSettings.chat.width.label', { defaultValue: 'Chat width' })}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
            >
              {CHAT_WIDTH_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {t(`appearanceSettings.chat.width.options.${option.id}`, { defaultValue: option.label })}
                </option>
              ))}
            </select>
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.chat.fontSize.label', { defaultValue: 'Chat font size' })}
            description={t('appearanceSettings.chat.fontSize.description', { defaultValue: 'Size of the message text. Everything else in the transcript scales with it.' })}
          >
            <select
              value={String(chatAppearance.fontSize)}
              onChange={(event) => setChatAppearance({
                ...chatAppearance,
                fontSize: Number(event.target.value),
              })}
              aria-label={t('appearanceSettings.chat.fontSize.label', { defaultValue: 'Chat font size' })}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-28"
            >
              {CHAT_FONT_SIZES.map((size) => (
                <option key={size} value={size}>{`${size}px`}</option>
              ))}
            </select>
          </SettingsRow>

          {/* naru M11 §5.1: what folds behind a turn's line besides its tools. */}
          <SettingsRow
            label={t('appearanceSettings.chat.narration.label', { defaultValue: 'In-between messages' })}
            description={t('appearanceSettings.chat.narration.description', { defaultValue: "What Claude says between tool calls (\"Next, I'll look at…\"). Folded, a turn shows only its last answer under the turn line; open the line to read the rest." })}
          >
            <select
              value={preferences.showTurnNarration ? 'show' : 'fold'}
              onChange={(event) => setPreference('showTurnNarration', event.target.value === 'show')}
              aria-label={t('appearanceSettings.chat.narration.label', { defaultValue: 'In-between messages' })}
              data-naru="turn-narration-setting"
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-36"
            >
              <option value="fold">{t('appearanceSettings.chat.narration.fold', { defaultValue: 'Fold (default)' })}</option>
              <option value="show">{t('appearanceSettings.chat.narration.show', { defaultValue: 'Show all' })}</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('chatSettings.displayTitle', { defaultValue: 'Display & input' })}>
        <SettingsCard divided>
          {CHAT_TOGGLES.map(({ key, labelKey, descriptionKey, fallback }) => (
            <SettingsRow key={key} label={t(labelKey)} description={t(descriptionKey, { defaultValue: fallback })}>
              <SettingsToggle
                checked={Boolean(preferences[key])}
                onChange={(value) => setPreference(key, value)}
                ariaLabel={t(labelKey)}
              />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
