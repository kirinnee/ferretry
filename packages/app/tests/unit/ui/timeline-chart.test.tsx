import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { TimelineChart, type TimelineBar, type TimelineWindow } from '../../../src/ui/timeline-chart.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const bar = (key: string, from: number, to: number, extra: Partial<TimelineBar> = {}): TimelineBar => ({
  key,
  from,
  to,
  label: key.toUpperCase(),
  tone: 'var(--viz-1)',
  readout: `${key} readout\nsecond line`,
  ...extra,
});

const LANES = [
  {
    key: 'main',
    label: 'Main',
    bars: [
      bar('a', 0, 100),
      bar('b', 100, 400, { striped: true, group: 'wait' }),
      bar('c', 400, 1000, { failed: true }),
    ],
  },
  { key: 'beside', label: 'Beside', bars: [bar('x', 50, 500)] },
];

let seen: TimelineWindow = { from: 0, to: 1000 };
function Page(props: { readonly dim?: string | null }) {
  const [window, setWindow] = useState<TimelineWindow>({ from: 0, to: 1000 });
  seen = window;
  return (
    <TimelineChart
      dimGroup={props.dim ?? null}
      formatAxis={String}
      formatSpan={ms => `${String(ms)} ms`}
      lanes={LANES}
      length={1000}
      minSpan={10}
      onWindow={setWindow}
      title="Test timeline"
      window={window}
    />
  );
}

const key = (node: Element, name: string): void => {
  node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
};
const lane = (root: HTMLElement, name: string): HTMLElement =>
  must(root.querySelector(`[data-tl-lane="${name}"] [role="listbox"]`), `lane ${name}`) as HTMLElement;
const readout = (root: HTMLElement): string => root.querySelector('[data-timeline-readout]')?.textContent ?? '';
const button = (root: HTMLElement, label: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label),
    label,
  );

describe('TimelineChart', () => {
  it('gives each lane one tab stop, walks its bars with arrows, zooms on Enter and goes back on Escape', async () => {
    const view = await mount(<Page />);
    const root = view.container;
    expect(root.querySelectorAll('[tabindex="0"]')).toHaveLength(3); // the strip and the two lanes, never one per bar
    expect(root.querySelectorAll('[role="option"]')).toHaveLength(4);
    const main = lane(root, 'main');
    await interact(() => key(main, 'ArrowRight'));
    expect(main.getAttribute('aria-activedescendant')).toContain('-a');
    await interact(() => key(main, 'ArrowRight'));
    await interact(() => key(main, 'Enter'));
    expect(seen.to - seen.from).toBeLessThan(1000);
    expect(seen.from).toBeLessThan(100);
    await interact(() => key(main, 'Escape'));
    expect(seen).toEqual({ from: 0, to: 1000 });
    await view.unmount();
  });

  it('says what a focused or tapped bar is, in full, and a lane says how many bars it has', async () => {
    const view = await mount(<Page />);
    const root = view.container;
    const main = lane(root, 'main');
    expect(main.getAttribute('aria-label')).toContain('Main: 3 bars. Longest: C, 600 ms');
    expect(readout(root)).toContain('Point at a bar');
    await interact(() => key(main, 'ArrowRight'));
    await interact(() => main.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await interact(() => (must(root.querySelector('[data-tl-bar="b"]'), 'bar b') as HTMLElement).click());
    expect(readout(root)).toBe('b readoutsecond line');
    expect(seen.to - seen.from).toBeCloseTo(480);
    await view.unmount();
  });

  it('moves with the buttons, stays on the axis and offers Fit only when zoomed', async () => {
    const view = await mount(<Page />);
    const root = view.container;
    expect(button(root, 'Fit').disabled).toBe(true);
    await interact(() => button(root, 'Zoom in').click());
    expect(seen).toEqual({ from: 250, to: 750 });
    await interact(() => button(root, 'Later').click());
    expect(seen).toEqual({ from: 500, to: 1000 });
    expect(button(root, 'Later').disabled).toBe(true);
    await interact(() => button(root, 'Fit').click());
    expect(seen).toEqual({ from: 0, to: 1000 });
    await view.unmount();
  });

  it('moves the window with the arrow keys on the strip', async () => {
    const view = await mount(<Page />);
    const strip = must(view.container.querySelector('[role="slider"]'), 'strip');
    await interact(() => key(strip, 'ArrowDown'));
    expect(seen).toEqual({ from: 0, to: 1000 });
    await interact(() => key(strip, 'ArrowUp'));
    expect(seen).toEqual({ from: 250, to: 750 });
    await interact(() => key(strip, 'ArrowLeft'));
    expect(seen).toEqual({ from: 125, to: 625 });
    await view.unmount();
  });

  it('marks striped and failed bars in the markup and dims the bars of other groups', async () => {
    const view = await mount(<Page dim="wait" />);
    const root = view.container;
    expect(root.querySelector('[data-tl-bar="b"]')?.hasAttribute('data-striped')).toBe(true);
    expect(root.querySelector('[data-tl-bar="c"]')?.textContent).toBe('✕ C');
    const dimmed = [...root.querySelectorAll('[data-dim]')].map(node => node.getAttribute('data-tl-bar'));
    expect(dimmed).toEqual(['a', 'c', 'x']);
    await view.unmount();
  });

  it('dims a bar that is marked dim whatever group is lit, and says nothing about it in the markup but data-dim', async () => {
    const lanes = [{ key: 'main', label: 'Main', bars: [bar('a', 0, 500), bar('b', 500, 1000, { dim: true })] }];
    const view = await mount(
      <TimelineChart
        dimGroup={null}
        formatAxis={String}
        formatSpan={ms => `${String(ms)} ms`}
        lanes={lanes}
        length={1000}
        minSpan={10}
        onWindow={() => undefined}
        title="Test timeline"
        window={{ from: 0, to: 1000 }}
      />,
    );
    const dimmed = [...view.container.querySelectorAll('[data-dim]')].map(node => node.getAttribute('data-tl-bar'));
    expect(dimmed).toEqual(['b']);
    await view.unmount();
  });

  it('names a lane in full beside its bars and in short above them, and can leave the legend off', async () => {
    const view = await mount(
      <TimelineChart
        formatAxis={String}
        formatSpan={String}
        lanes={[
          { key: 'main', label: 'In the background, not in the totals', short: 'Background', bars: [bar('a', 0, 10)] },
        ]}
        legend={false}
        length={1000}
        onWindow={() => undefined}
        title="Names"
        window={{ from: 0, to: 1000 }}
      />,
    );
    expect(view.container.querySelector('.fy-tl-name-long')?.textContent).toBe('In the background, not in the totals');
    expect(view.container.querySelector('.fy-tl-name-short')?.textContent).toBe('Background');
    expect(view.container.querySelector('.fy-tl-legend')).toBeNull();
    await view.unmount();
  });

  it('draws only the bars near the window, so a long ferret does not lay out what is far off screen', async () => {
    const far = [bar('near', 0, 10), bar('next', 150, 160), bar('far', 500, 510), bar('end', 990, 1000)];
    const view = await mount(
      <TimelineChart
        formatAxis={String}
        formatSpan={String}
        lanes={[{ key: 'main', label: 'Main', bars: far }]}
        length={1000}
        onWindow={() => undefined}
        title="Far"
        window={{ from: 0, to: 100 }}
      />,
    );
    const drawn = [...view.container.querySelectorAll('[data-tl-bar]')].map(node => node.getAttribute('data-tl-bar'));
    expect(drawn).toEqual(['near', 'next']);
    await view.unmount();
  });
});
