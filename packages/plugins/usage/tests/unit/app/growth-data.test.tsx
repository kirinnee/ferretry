import { expect, test } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { GrowthChart } from '../../../app/features/context/growth-chart.tsx';
import { contextAnalysis } from './support/context-analysis.ts';

test('the disclosure exposes the exact plotted request values, cache misses and compactions in bounded pages', async () => {
  // Arrange: one bounded chart, with more request points than one table page.
  const input = contextAnalysis();
  const ferret = input.members[0]!.id;
  const at = Date.parse(input.computedAt);
  input.growth = {
    window: 200_000,
    omittedSeries: 0,
    series: [{ ferret, points: Array.from({ length: 55 }, (_, n) => [at + n * 1_000, 10_000 + n]) }],
    misses: [{ ferret, t: at + 2_000, tokens: 10_002 }],
  };
  input.compactions = [
    { ferret, at: new Date(at + 3_000).toISOString(), turn: 1, before: 10_003, after: 3_000, trigger: 'auto' },
  ];
  const view = await mount(<GrowthChart analysis={input} selected={undefined} />);
  try {
    const details = view.container.querySelector<HTMLDetailsElement>('.ctx-chart-data')!;
    expect(view.container.querySelector('.ctx-chart-data summary')?.textContent).toContain('55 points, 2 markers');
    expect(view.container.querySelector('table')).toBeNull();
    // Act: a native disclosure opens without requiring a pointer or seeing the SVG.
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    // Assert: full token values and all marker kinds are readable; no page mounts more than 50 rows.
    expect(view.container.querySelector('caption')?.textContent).toBe('Plotted context values and markers');
    expect(view.container.textContent).toContain('Window: 200,000 tokens');
    expect(view.container.textContent).toContain('10,002');
    expect(view.container.textContent).toContain('Cache miss');
    expect(view.container.textContent).toContain('C1 · auto · 10,003 before');
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(50);
    const next = view.container.querySelector<HTMLButtonElement>('[aria-label="Next chart data page"]')!;
    await interact(() => next.click());
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(7);
    expect(view.container.textContent).toContain('10,054');
    expect(next.disabled).toBe(true);
    await interact(() =>
      view.container.querySelector<HTMLButtonElement>('[aria-label="Previous chart data page"]')!.click(),
    );
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(50);
  } finally {
    view.unmount();
  }
});
