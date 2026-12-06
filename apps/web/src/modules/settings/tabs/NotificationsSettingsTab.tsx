import { Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { playNotificationSound } from '@/shared/utils';
import { NOTIFICATION_SOUND_OPTIONS, findNotificationSound } from '@/shared/notificationSounds';
import type { NotificationPreferencesState } from '@/shared/types';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

type NotificationsSettingsTabProps = {
  notificationPreferences: NotificationPreferencesState;
  onNotificationPreferencesChange: (value: NotificationPreferencesState) => void;
  pushPermission: NotificationPermission | 'unsupported';
  isPushSubscribed: boolean;
  isPushLoading: boolean;
  onEnablePush: () => void;
  onDisablePush: () => void;
  isDesktop?: boolean;
  desktopNotifications?: {
    enabled: boolean;
    supported: boolean;
    connectedCount?: number;
    targetCount?: number;
    lastError?: string | null;
  } | null;
  onEnableDesktopNotifications?: () => void;
  onDisableDesktopNotifications?: () => void;
};

/** Rendered by Settings for the "notifications" tab, covering notification channels and events. */
export default function NotificationsSettingsTab({
  notificationPreferences,
  onNotificationPreferencesChange,
  pushPermission,
  isPushSubscribed,
  isPushLoading,
  onEnablePush,
  onDisablePush,
  isDesktop = false,
  desktopNotifications = null,
  onEnableDesktopNotifications,
  onDisableDesktopNotifications,
}: NotificationsSettingsTabProps) {
  const { t } = useTranslation('settings');

  const pushSupported = pushPermission !== 'unsupported';
  const selectedSound = findNotificationSound(notificationPreferences.soundId);
  const pushDenied = pushPermission === 'denied';
  const desktopEnabled = Boolean(desktopNotifications?.enabled);

  const setEvent = (key: keyof NotificationPreferencesState['events'], value: boolean) => {
    onNotificationPreferencesChange({
      ...notificationPreferences,
      events: { ...notificationPreferences.events, [key]: value },
    });
  };

  const EVENTS = [
    { key: 'actionRequired', label: t('notifications.events.actionRequired') },
    { key: 'stop', label: t('notifications.events.stop') },
    { key: 'error', label: t('notifications.events.error') },
    { key: 'review', label: t('notifications.events.review', { defaultValue: 'Needs your review (a work card is ready for you to check)' }) },
    { key: 'resumeFailed', label: t('notifications.events.resumeFailed', { defaultValue: 'Limit resume failed (naru could not continue after a plan limit)' }) },
  ] as const;

  // naru (2026-11-13): the stock tab's own headings, coloured buttons, checkboxes
  // and a card per sound became the settings rows every other tab uses.
  return (
    <div className="space-y-8">
      <SettingsSection title={t('notifications.title')} description={t('notifications.description')}>
        <SettingsCard divided>
          {isDesktop ? (
            <SettingsRow
              label={t('notifications.desktop.title', { defaultValue: 'Notify this desktop app' })}
              description={desktopNotifications?.supported === false
                ? t('notifications.desktop.unsupported', { defaultValue: 'Desktop notifications are not supported on this system.' })
                : desktopNotifications?.lastError || (desktopEnabled ? t('notifications.desktop.enabled', { defaultValue: 'Desktop notifications are enabled' }) : undefined)}
            >
              {desktopNotifications?.supported !== false && (
                <SettingsToggle
                  checked={desktopEnabled}
                  onChange={(value) => (value ? onEnableDesktopNotifications?.() : onDisableDesktopNotifications?.())}
                  ariaLabel={desktopEnabled
                    ? t('notifications.desktop.disable', { defaultValue: 'Disable desktop notifications' })
                    : t('notifications.desktop.enable', { defaultValue: 'Enable desktop notifications' })}
                />
              )}
            </SettingsRow>
          ) : (
            <SettingsRow
              label={t('notifications.webPush.title')}
              description={!pushSupported
                ? t('notifications.webPush.unsupported')
                : pushDenied
                  ? t('notifications.webPush.denied')
                  : isPushSubscribed ? t('notifications.webPush.enabled') : undefined}
            >
              {pushSupported && !pushDenied && (
                isPushLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : (
                  <SettingsToggle
                    checked={isPushSubscribed}
                    onChange={(value) => (value ? onEnablePush() : onDisablePush())}
                    ariaLabel={isPushSubscribed ? t('notifications.webPush.disable') : t('notifications.webPush.enable')}
                  />
                )
              )}
            </SettingsRow>
          )}
          <SettingsRow
            label={t('notifications.sound.title', { defaultValue: 'Sound' })}
            description={t('notifications.sound.description', { defaultValue: 'Play a short tone when a chat run finishes.' })}
          >
            <SettingsToggle
              checked={notificationPreferences.channels.sound}
              onChange={(value) => onNotificationPreferencesChange({
                ...notificationPreferences,
                channels: { ...notificationPreferences.channels, sound: value },
              })}
              ariaLabel={t('notifications.sound.title', { defaultValue: 'Sound' })}
            />
          </SettingsRow>
          <SettingsRow
            label={t('notifications.sound.choose', { defaultValue: 'Completion sound' })}
            description={t('notifications.sound.chooseHintShort', { defaultValue: 'Picking one plays it; ▶ plays it again.' })}
          >
            <div className="flex items-center gap-1">
              <select
                value={selectedSound.id}
                onChange={(event) => {
                  onNotificationPreferencesChange({ ...notificationPreferences, soundId: event.target.value });
                  void playNotificationSound({ force: true, soundId: event.target.value });
                }}
                aria-label={t('notifications.sound.choose', { defaultValue: 'Completion sound' })}
                data-naru="notification-sound"
                className="w-40 touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary"
              >
                {NOTIFICATION_SOUND_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {t(`notifications.sound.options.${option.id}`, { defaultValue: option.label })}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 w-9 p-0"
                aria-label={t('notifications.sound.preview', {
                  defaultValue: 'Play {{name}}',
                  name: t(`notifications.sound.options.${selectedSound.id}`, { defaultValue: selectedSound.label }),
                })}
                onClick={() => void playNotificationSound({ force: true, soundId: selectedSound.id })}
              >
                <Play className="h-4 w-4" />
              </Button>
            </div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('notifications.events.title')}>
        <SettingsCard divided>
          {EVENTS.map(({ key, label }) => (
            <SettingsRow key={key} label={label} className="py-3">
              <SettingsToggle
                checked={notificationPreferences.events[key]}
                onChange={(value) => setEvent(key, value)}
                ariaLabel={label}
              />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
