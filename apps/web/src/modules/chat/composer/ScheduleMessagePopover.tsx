import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Clock } from 'lucide-react';

import { getLocaleMeta } from '@shared/locales';
import { cn } from '@/shared/utils';
import type { ScheduleModelChoice, ScheduleRepeatRule } from '@/shared/types';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import type { ScheduleRequest } from '@/modules/chat/composer/useScheduledMessages';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';
import { formatScheduleWhen, previewNextOccurrence, readRepeatTime } from '@/modules/schedules/scheduleFormat';
import { ScheduleModelSelect, useProviderCatalogs } from '@/modules/schedules/scheduleModels';

type ScheduleMessagePopoverProps = {
  /** naru (M11): the clock is always clickable; with an empty box it says what to do instead. */
  hasContent: boolean;
  /** False before the session exists (a new chat): there is nowhere to send it yet. */
  canSchedule?: boolean;
  onSchedule: (request: ScheduleRequest) => void;
};

/** Offsets people actually mean when they say "later". */
const QUICK_OFFSETS_MINUTES = [15, 60, 8 * 60, 24 * 60];

/**
 * Interval repeats offered; the server accepts any whole number of minutes
 * from 5 to a week. "Every day" is the clock rule now (M11), not 1440 minutes.
 */
const REPEAT_OPTIONS_MINUTES = [0, 15, 30, 60, 4 * 60];

/** naru (M11): 안 함 | 매일 | 평일 (none | daily | weekdays). */
type RepeatKind = 'none' | 'daily' | 'weekdays';
const REPEAT_KINDS: RepeatKind[] = ['none', 'daily', 'weekdays'];

/**
 * Turns the picker's `datetime-local` value into an absolute instant.
 *
 * That input carries no zone, and `new Date(value)` reads it in the browser's
 * — which is what the user meant, since they picked it off their own clock.
 * Converting here means the server stores one unambiguous instant, so the
 * schedule does not move if they are on another device when it fires.
 */
function readLocalDateTime(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toLocalInputValue(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * naru (2026-12-10, specs/everyday-flow.md §5.4.1): the model it runs on. Mounted only while the menu is
 * open, so the model lists are fetched then. Left on the first choice, Settings › Schedules decides.
 */
function ScheduleModelPicker({ value, onChange }: { value: ScheduleModelChoice | null; onChange: (choice: ScheduleModelChoice | null) => void }) {
  const { t } = useTranslation('chat');
  const catalogs = useProviderCatalogs();
  return (
    <div className="px-2.5 pb-1.5">
      <label className="block text-[11px] font-medium text-muted-foreground" htmlFor="schedule-model">
        {t('schedule.modelLabel', { defaultValue: 'Model' })}
      </label>
      <ScheduleModelSelect
        id="schedule-model"
        value={value}
        onChange={onChange}
        catalogs={catalogs}
        emptyLabel={t('schedule.modelDefault', { defaultValue: 'Schedule default' })}
        className="mt-1 w-full rounded-md border-border/60 bg-background px-2 py-1 text-xs"
      />
    </div>
  );
}

/**
 * Rendered by chat's ChatComposer beside the send button so the message in the
 * box can be sent later instead of now.
 */
export function ScheduleMessagePopover({ hasContent, canSchedule = true, onSchedule }: ScheduleMessagePopoverProps) {
  const { t, i18n } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  // Portalled and anchored like the model and permission menus: the composer
  // sits inside the scrolling transcript's stacking context, so a popover
  // positioned inside it is clipped by the message pane.
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);
  // Seeded an hour out, because a picker that opens on "now" is never what
  // scheduling means.
  const [customValue, setCustomValue] = useState(() => toLocalInputValue(new Date(Date.now() + 3_600_000)));
  const [repeatMinutes, setRepeatMinutes] = useState(0);
  const [repeatKind, setRepeatKind] = useState<RepeatKind>('none');
  const [ruleTime, setRuleTime] = useState('08:00');
  const [modelChoice, setModelChoice] = useState<ScheduleModelChoice | null>(null);

  const commit = (request: ScheduleRequest) => {
    onSchedule({ ...request, ...(modelChoice ? { modelChoice } : {}) });
    setIsOpen(false);
  };

  const ariaLabel = t('schedule.trigger');
  const ready = hasContent && canSchedule;
  const validRuleTime = readRepeatTime(ruleTime);
  const preview = repeatKind !== 'none' && validRuleTime
    ? previewNextOccurrence({ kind: repeatKind, time: validRuleTime }, new Date())
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
        data-naru="schedule-trigger"
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
          !ready && 'opacity-60',
          isOpen && 'text-foreground opacity-100',
        )}
      >
        <Clock className="h-4 w-4" />
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
          <ComposerMenuHeading>{t('schedule.heading')}</ComposerMenuHeading>
          {!ready ? (
            <p className="max-w-60 px-2.5 pb-2 text-xs text-foreground" data-naru="schedule-needs-text">
              {!hasContent
                ? t('schedule.needsText', { defaultValue: 'Write the message first' })
                : t('schedule.needsSession', { defaultValue: 'Send the first message, then you can schedule more' })}
            </p>
          ) : (
            <>
              <div className="px-2.5 pb-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">{t('schedule.repeatLabel')}</p>
                <div className="mt-1 inline-flex w-full items-center gap-[2px] rounded-lg bg-muted/60 p-[3px]" role="radiogroup" aria-label={t('schedule.repeatLabel')}>
                  {REPEAT_KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      role="radio"
                      aria-checked={repeatKind === kind}
                      data-naru={`schedule-repeat-${kind}`}
                      onClick={() => setRepeatKind(kind)}
                      className={cn(
                        'flex-1 rounded-md px-2 py-1 text-xs transition-colors',
                        repeatKind === kind ? 'bg-background text-foreground shadow-sm ring-1 ring-border/50' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {t(`schedule.kind.${kind}`, { defaultValue: kind === 'none' ? 'Once' : kind === 'daily' ? 'Every day' : 'Weekdays' })}
                    </button>
                  ))}
                </div>
              </div>

              <ScheduleModelPicker value={modelChoice} onChange={setModelChoice} />

              {repeatKind === 'none' ? (
                <>
                  <div className="px-2.5 pb-1.5">
                    <label className="block text-[11px] font-medium text-muted-foreground" htmlFor="schedule-repeat">
                      {t('schedule.intervalLabel', { defaultValue: 'Or repeat every' })}
                    </label>
                    <select
                      id="schedule-repeat"
                      value={repeatMinutes}
                      onChange={(event) => setRepeatMinutes(Number(event.target.value))}
                      className="mt-1 w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground"
                    >
                      {REPEAT_OPTIONS_MINUTES.map((minutes) => (
                        <option key={minutes} value={minutes}>{t(`schedule.repeat.${minutes}`)}</option>
                      ))}
                    </select>
                  </div>
                  {QUICK_OFFSETS_MINUTES.map((minutes) => (
                    <ComposerMenuItem
                      key={minutes}
                      label={t(`schedule.in.${minutes}`)}
                      description={new Date(Date.now() + minutes * 60_000).toLocaleTimeString(getLocaleMeta(i18n.language).bcp47, {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      isSelected={false}
                      onSelect={() => commit({ scheduledFor: new Date(Date.now() + minutes * 60_000), repeatEveryMinutes: repeatMinutes || undefined })}
                    />
                  ))}

                  <ComposerMenuSeparator />
                  <div className="px-2.5 pb-1.5">
                    <label className="block text-[11px] font-medium text-muted-foreground" htmlFor="schedule-at">
                      {t('schedule.customLabel')}
                    </label>
                    <input
                      id="schedule-at"
                      type="datetime-local"
                      value={customValue}
                      onChange={(event) => setCustomValue(event.target.value)}
                      className="mt-1 w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const parsed = readLocalDateTime(customValue);
                        if (parsed) commit({ scheduledFor: parsed, repeatEveryMinutes: repeatMinutes || undefined });
                      }}
                      className="mt-2 w-full rounded-md bg-primary px-2 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
                    >
                      {t('schedule.confirm')}
                    </button>
                  </div>
                </>
              ) : (
                <div className="px-2.5 pb-1.5">
                  <label className="block text-[11px] font-medium text-muted-foreground" htmlFor="schedule-rule-time">
                    {t('schedule.ruleTimeLabel', { defaultValue: 'At' })}
                  </label>
                  <input
                    id="schedule-rule-time"
                    type="time"
                    value={ruleTime}
                    onChange={(event) => setRuleTime(event.target.value)}
                    className="mt-1 w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground"
                    data-naru="schedule-rule-time"
                  />
                  {preview && (
                    <p className="mt-1 text-[11px] text-muted-foreground" data-naru="schedule-rule-preview">
                      {t('schedule.ruleNext', { when: formatScheduleWhen(preview, new Date(), i18n.language, t), defaultValue: 'First: {{when}}' })}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={!validRuleTime}
                    data-naru="schedule-rule-confirm"
                    onClick={() => {
                      if (validRuleTime) commit({ repeat: { kind: repeatKind, time: validRuleTime } });
                    }}
                    className="mt-2 w-full rounded-md bg-primary px-2 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {t('schedule.confirm')}
                  </button>
                </div>
              )}
            </>
          )}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}
