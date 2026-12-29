import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import '@/modules/i18n';
import CompactionDivider from '@/modules/chat/transcript/CompactionDivider';

describe('CompactionDivider', () => {
  it('renders a done divider with token reduction, duration, and collapsible summary', () => {
    const { container, getByRole, queryByText } = render(
      <CompactionDivider
        compact={{
          phase: 'done',
          trigger: 'manual',
          preTokens: 967_208,
          postTokens: 14_080,
          durationMs: 112_000,
        }}
        summary="## Summary\n- Kept the active plan"
      />,
    );

    const row = container.querySelector('[data-naru="compaction-row"]');
    expect(row?.getAttribute('data-phase')).toBe('done');
    expect(row?.textContent).toContain('967K → 14K (-99%)');
    expect(row?.textContent).toContain('1m 52s');
    expect(queryByText(/Kept the active plan/)).toBeNull();

    fireEvent.click(getByRole('button'));
    expect(container.querySelector('[data-naru="compaction-summary"]')?.textContent).toContain('Kept the active plan');
  });

  it('renders without a summary toggle when the provider has no plaintext summary (Codex)', () => {
    const { container, queryByRole } = render(
      <CompactionDivider
        compact={{
          phase: 'done',
          trigger: 'manual',
          preTokens: 138_000,
          postTokens: 16_300,
          durationMs: 5_000,
        }}
      />,
    );

    expect(queryByRole('button')).toBeNull();
    expect(container.textContent).toContain('138K → 16K (-88%)');
  });

  it('renders running and failed phases clearly', () => {
    const running = render(<CompactionDivider compact={{ phase: 'running', trigger: 'manual' }} />);
    expect(running.container.querySelector('[data-naru="compaction-row"]')?.getAttribute('data-phase')).toBe('running');
    running.unmount();

    const failed = render(
      <CompactionDivider compact={{ phase: 'failed', trigger: 'manual', error: 'context still too large' }} />,
    );
    expect(failed.container.querySelector('[data-naru="compaction-row"]')?.getAttribute('data-phase')).toBe('failed');
    expect(failed.container.textContent).toContain('context still too large');
  });
});
