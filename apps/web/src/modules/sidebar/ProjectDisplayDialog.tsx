import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import { authenticatedFetch } from '@/shared/api';
import type { Project } from '@/shared/types';
import { cn } from '@/shared/utils';
import { PROJECT_COLORS, PROJECT_ICONS, projectColorClass } from '@/modules/sidebar/utils/projectIcons';

type ProjectDisplayDialogProps = {
  project: Project | null;
  /** Sections already used by other projects, offered as one-click choices. */
  knownSections: string[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
};

const readText = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * naru (M3, docs/specs/multi-machine.md §4): a project's sidebar section,
 * order, icon and colour. Saved with PATCH /api/projects/:id/display.
 */
export default function ProjectDisplayDialog({ project, knownSections, onClose, onSaved }: ProjectDisplayDialogProps) {
  const { t } = useTranslation('sidebar');
  const [section, setSection] = useState('');
  const [order, setOrder] = useState('');
  const [icon, setIcon] = useState<string | null>(null);
  const [color, setColor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSection(readText(project?.section));
    setOrder(typeof project?.sortOrder === 'number' ? String(project.sortOrder) : '');
    setIcon(readText(project?.icon) || null);
    setColor(readText(project?.color) || null);
    setError(null);
  }, [project]);

  const sectionChoices = useMemo(
    () => knownSections.filter((name) => name && name !== section).slice(0, 8),
    [knownSections, section],
  );

  const save = async () => {
    if (!project) return;
    setSaving(true);
    setError(null);
    try {
      const parsedOrder = order.trim() === '' ? null : Number(order);
      const response = await authenticatedFetch(`/api/projects/${encodeURIComponent(project.projectId)}/display`, {
        method: 'PATCH',
        body: JSON.stringify({
          section: section.trim() || null,
          sortOrder: parsedOrder !== null && Number.isFinite(parsedOrder) ? parsedOrder : null,
          icon,
          color,
        }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      await onSaved();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={project !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby="project-display-dialog-description" className="p-5">
        <DialogTitle className="not-sr-only text-base font-semibold text-foreground">
          {t('projectDisplay.title', { defaultValue: 'Sidebar display' })}
          {project ? <span className="ml-1 font-normal text-muted-foreground">· {project.displayName}</span> : null}
        </DialogTitle>
        <p id="project-display-dialog-description" className="mt-1 text-xs text-muted-foreground">
          {t('projectDisplay.description', { defaultValue: 'Group projects into sections and choose their order and icon.' })}
        </p>

        <div className="mt-4 space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {t('projectDisplay.section', { defaultValue: 'Section' })}
            </label>
            <Input
              value={section}
              onChange={(event) => setSection(event.target.value)}
              placeholder={t('projectDisplay.sectionPlaceholder', { defaultValue: 'e.g. Work (empty: no section)' })}
            />
            {sectionChoices.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {sectionChoices.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setSection(name)}
                    className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {t('projectDisplay.order', { defaultValue: 'Order in its section' })}
            </label>
            <Input
              type="number"
              value={order}
              onChange={(event) => setOrder(event.target.value)}
              placeholder={t('projectDisplay.orderPlaceholder', { defaultValue: 'Lower comes first (empty: by name)' })}
              className="w-48"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {t('projectDisplay.icon', { defaultValue: 'Icon' })}
            </label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setIcon(null)}
                className={cn('flex h-8 items-center rounded-md border px-2 text-xs', icon === null ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent')}
              >
                {t('projectDisplay.none', { defaultValue: 'None' })}
              </button>
              {Object.entries(PROJECT_ICONS).map(([name, Icon]) => (
                <button
                  key={name}
                  type="button"
                  aria-label={name}
                  title={name}
                  onClick={() => setIcon(name)}
                  className={cn('flex h-8 w-8 items-center justify-center rounded-md border', icon === name ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent')}
                >
                  <Icon className={cn('h-4 w-4', projectColorClass(color))} />
                </button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[null, ...Object.keys(PROJECT_COLORS)].map((name) => (
                <button
                  key={name ?? 'default'}
                  type="button"
                  aria-label={name ?? 'default'}
                  title={name ?? 'default'}
                  onClick={() => setColor(name)}
                  className={cn('h-6 w-6 rounded-full border-2', color === name ? 'border-primary' : 'border-transparent')}
                >
                  <span className={cn('block h-full w-full rounded-full bg-current opacity-80', projectColorClass(name))} />
                </button>
              ))}
            </div>
          </div>
        </div>

        {error && <p className="mt-3 text-xs text-red-600 dark:text-red-400">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t('projectDisplay.cancel', { defaultValue: 'Cancel' })}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {t('projectDisplay.save', { defaultValue: 'Save' })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
