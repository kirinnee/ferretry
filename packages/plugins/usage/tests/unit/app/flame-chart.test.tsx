import { beforeEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { interact, mount, pressKey } from '@ferretry/app/testing';
import { FlameChart, findRevealed, labelFor, leftOutSentence } from '../../../app/features/time/flame-chart.tsx';
import {
  buildAddedUp,
  buildInOrder,
  crumbsOfWindow,
  type FlameTree,
  startFilters,
  withKind,
} from '../../../app/features/time/flame-model.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient } from './support/client.ts';
import { openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';

import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
const analysis = timeAnalysis();
const none = { kinds: new Set<never>(), commands: new Set<string>() };
const wall = analysis.wallMs;
const clock = pageClock();
startClosed();
// Added up is the first view; these tests are of the other one, so each starts from "in order" and "lanes".
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});

const chart = async (
  tree: FlameTree,
  view: { lo: number; hi: number },
  extra: Partial<Parameters<typeof FlameChart>[0]> = {},
) => {
  const views: ({ lo: number; hi: number } | undefined)[] = [];
  const view_ = await mount(
    <FlameChart
      dimKind={null}
      empty="Nothing to show."
      minSpan={1_000}
      crumbs={crumbsOfWindow(tree, view)}
      onZoom={next => views.push(next?.view)}
      range="All of it"
      reveal={undefined}
      scope="the time shown"
      title="A flame"
      tree={tree}
      view={view}
      {...extra}
    />,
  );
  return { view: view_, views };
};
const frameOf = (container: HTMLElement, label: string): Element =>
  [...container.querySelectorAll('[data-frame]')].find(each =>
    each.getAttribute('aria-label')?.startsWith(label),
  ) as Element;

describe('the flame chart', () => {
  const tree = buildInOrder(analysis.main, none, { from: 0, to: wall });
  const whole = { lo: tree.from, hi: tree.to };

  it('draws every level, says what each frame is, and walks them with the arrow keys', async () => {
    const { view } = await chart(tree, whole);
    const labels = [...view.container.querySelectorAll('[data-frame]')].map(
      each => each.getAttribute('aria-label') ?? '',
    );
    expect(labels.some(label => label.startsWith('Turn 3 · total'))).toBe(true);
    expect(view.container.querySelector('[data-flame-levels]')?.textContent).toBe(
      'Top to bottom: Turn, Kind of work, Command.',
    );
    // a turn has no colour of its own: a light outline, and the bars under it carry the colours
    expect(view.container.querySelector('[data-frame][data-turn]')).not.toBeNull();
    expect(labels.some(label => label.includes('Builds and tests here'))).toBe(true);
    const first = view.container.querySelector('[tabindex="0"]') as Element;
    expect(view.container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    await interact(() => pressKey(first, 'ArrowRight'));
    expect(view.container.querySelector('[data-flame-readout]')?.textContent).not.toContain('Tap a bar');
    // down goes to the first child, up to the parent
    await interact(() => pressKey(view.container.querySelector('[data-frame]:focus') ?? first, 'ArrowDown'));
    await interact(() => pressKey(view.container.querySelector('[data-frame]:focus') ?? first, 'ArrowUp'));
    await interact(() => pressKey(first, 'ArrowLeft'));
    await view.unmount();
  });

  it('zooms to a frame on a tap or Enter, goes back with the crumbs and Escape, and never goes thinner than it can read', async () => {
    const turn = tree.frames.find(frame => frame.name === 'Turn 3');
    const here = { lo: turn?.from ?? 0, hi: turn?.to ?? 0 };
    const { view, views } = await chart(tree, whole);
    await interact(() =>
      (frameOf(view.container, 'Turn 3') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(views.at(-1)).toEqual(here);
    await interact(() => pressKey(frameOf(view.container, 'Turn 3'), 'Enter'));
    expect(views.at(-1)).toEqual(here);
    await view.unmount();

    const zoomed = await chart(tree, here);
    const crumbs = [...zoomed.view.container.querySelectorAll('[data-flame-crumbs] button')].map(
      each => each.textContent,
    );
    expect(crumbs).toEqual(['All', 'Turn 3']);
    await interact(() => (zoomed.view.container.querySelector('[data-flame-crumbs] button') as HTMLElement).click());
    expect(zoomed.views.at(-1)).toBeUndefined();
    await interact(() => pressKey(frameOf(zoomed.view.container, 'Turn 3'), 'Escape'));
    expect(zoomed.views.at(-1)).toBeUndefined();
    await zoomed.view.unmount();

    const tiny = await chart(tree, whole, { minSpan: 120_000 });
    const small = tree.frames.find(frame => frame.name === 'Read time.ts');
    await interact(() =>
      frameOf(tiny.view.container, 'Read time.ts').dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    const asked = tiny.views.at(-1);
    expect((asked?.hi ?? 0) - (asked?.lo ?? 0)).toBe(120_000);
    expect(small).toBeDefined();
    await tiny.view.unmount();
  });

  it('searches, says how many match and what share of the time, and says when none do', async () => {
    const { view } = await chart(tree, whole);
    const input = view.container.querySelector('input[type="search"]') as HTMLInputElement;
    const type = async (value: string) =>
      interact(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('waiting for ci');
    expect(view.container.querySelector('[data-flame-found]')?.textContent).toMatch(
      /bars match · \d+% of the time shown/u,
    );
    expect(view.container.querySelectorAll('[data-lit]').length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('[data-dim]').length).toBeGreaterThan(0);
    await type('zzz');
    expect(view.container.querySelector('[data-flame-found]')?.textContent).toBe('Nothing matches.');
    await type('');
    expect(view.container.querySelector('[data-flame-found]')).toBeNull();
    await view.unmount();
  });

  it('says what a frame is on hover and on focus, and opens a table of the same facts', async () => {
    const { view } = await chart(tree, whole);
    await interact(() => frameOf(view.container, 'Turn 1').dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    expect(view.container.querySelector('[data-flame-readout]')?.textContent).toContain('Turn 1 · total');
    expect(view.container.querySelector('[data-flame-table]')).toBeNull();
    const details = view.container.querySelector('details') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const rows = view.container.querySelectorAll('[data-flame-table] tbody tr');
    expect(rows.length).toBeGreaterThan(3);
    expect(rows[0]?.textContent).toContain('%');
    await view.unmount();
  });

  it('cuts what is left out: a thin mark that says what and how long, and one line that weighs it', async () => {
    const cut = buildInOrder(analysis.main, withKind(none, 'you', false), { from: 0, to: wall });
    const { view } = await chart(cut, { lo: cut.from, hi: cut.to });
    expect(view.container.querySelector('.fy-fl-cut title')?.textContent).toBe('38 min waiting for you, left out');
    expect(view.container.querySelector('[data-flame-left-out]')?.textContent).toContain('Left out: 38 min');
    expect(view.container.querySelector('[data-flame-left-out]')?.textContent).toBe(
      'Left out: 38 min in 1 stretch (all marked on the chart).',
    );
    await view.unmount();
    const startsOut = buildInOrder(analysis.main, startFilters(), { from: 0, to: wall });
    expect(startsOut.leftOutMs).toBe(0);
  });

  it('says every stretch that was cut out, marked or not, in one sentence', () => {
    expect(leftOutSentence(900_000, 0, 0)).toBe('Left out: 15 min.');
    expect(leftOutSentence(900_000, 0, 3)).toBe('Left out: 15 min in 3 stretches (too short to mark).');
    expect(leftOutSentence(900_000, 2, 310)).toBe(
      'Left out: 15 min in 312 stretches (2 marked on the chart, the other 310 too short to mark).',
    );
  });

  it('says so when everything is left out, and lists the commands left running in the background, eight at a time', async () => {
    const empty = buildInOrder([], none, { from: 0, to: 10 });
    const out = await chart(empty, { lo: 0, hi: 10 });
    expect(out.view.container.textContent).toContain('Nothing to show.');
    await out.view.unmount();
    const beside = Array.from({ length: 10 }, (_, n) => ({
      id: `b${String(n)}`,
      name: `Build ${String(n)}`,
      kind: 'build' as const,
      from: n * 10,
      to: n * 10 + 5,
      endKnown: n !== 3,
      failed: n === 2,
      row: 0,
    }));
    const { view } = await chart(tree, whole, { beside });
    const list = view.container.querySelector('[data-flame-background]') as HTMLElement;
    expect(list.querySelectorAll('li')).toHaveLength(8);
    expect(list.textContent).toContain('not in the totals (10)');
    await interact(() => (list.querySelector('button') as HTMLElement).click());
    expect(list.querySelectorAll('li')).toHaveLength(10);
    expect(list.textContent).toContain('end not recorded');
    expect(list.textContent).toContain('✕ Build 2');
    await interact(() => (list.querySelector('button') as HTMLElement).click());
    expect(list.querySelectorAll('li')).toHaveLength(8);
    await view.unmount();
  });

  it('lights the frame a jump from Calls or Longest waits means', () => {
    const read = findRevealed(tree, 'call:4000');
    expect(read?.name).toBe('Read time.ts');
    const bar = tree.frames.find(frame => frame.name === 'Tests (bun)' && frame.failed === 0);
    expect(findRevealed(tree, `m:build:${String(bar?.from)}-${String(bar?.to)}`)?.name).toBe('Tests (bun)');
    expect(findRevealed(tree, 'call:999')).toBeUndefined();
    expect(findRevealed(tree, 'nonsense')).toBeUndefined();
    expect(findRevealed(tree, 'm:build:1-2')).toBeUndefined();
  });

  it('draws the added-up tree too, with no times of day', async () => {
    const added = buildAddedUp(analysis.breakdown ?? [], none);
    const { view } = await chart(added, { lo: added.from, hi: added.to }, { scope: 'the whole time' });
    expect(view.container.querySelector('[data-flame-axis]')?.textContent).toBe('All of it');
    expect(frameOf(view.container, 'Tests')).toBeDefined();
    await view.unmount();
  });
});

describe('the words on a bar', () => {
  const turn = { name: 'Turn 28', kind: undefined } as never;
  const kind = { name: 'Builds and tests here', kind: 'build' } as never;
  it('says only the number of a turn that is too narrow for its name, never half a word', () => {
    expect(labelFor(turn, 200, false)).toBe('Turn 28');
    expect(labelFor(turn, 24, false)).toBe('28');
    expect(labelFor(turn, 8, false)).toBe('');
    expect(labelFor(kind, 200, false)).toBe('Builds and tests here');
    expect(labelFor(kind, 60, true).startsWith('✕ Buil')).toBe(true);
    expect(labelFor(kind, 12, false)).toBe('');
  });

  it('a kind of work that does not fit says its short word, not half of its name', () => {
    const ci = { name: 'Waiting for CI', kind: 'ci', role: 'kind' } as never;
    expect(labelFor(ci, 200, false)).toBe('Waiting for CI');
    expect(labelFor(ci, 60, false)).toBe('CI');
    expect(labelFor(ci, 60, true)).toBe('✕ CI');
    // the 5 px indent and its twin at the far end are counted: a word never runs over its bar
    expect(labelFor({ name: 'Tests', kind: 'build', role: 'name' } as never, 40, false)).toBe('Tes…');
  });

  it('shows Added up first, and keeps what a device chose', () => {
    expect(timeHow.parse(null)).toBe('added');
    expect(timeHow.parse('nonsense')).toBe('added');
    expect(timeHow.parse('order')).toBe('order');
    expect(packHow.parse(null)).toBe('added');
  });
});

describe('the Time page with the flame chart', () => {
  const ROUTE = 'GET /v1/ferrets/:ferretId/time';
  const pause = (ms: number) => clock.wait(ms);
  const open = async () => {
    const client = fakeClient({
      [ROUTE]: (call: { query?: Readonly<Record<string, string>> | undefined }) => {
        const base = timeAnalysis();
        return call.query?.breakdown === '1' ? base : (({ breakdown: _sum, ...rest }) => rest)(base);
      },
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    // every section starts closed: the chart is in the Timeline
    await openSection(view.container, 'timeline');
    return { client, view };
  };

  it('asks for the exact sum only when "Added up" is chosen, and says it covers the whole time', async () => {
    const { client, view } = await open();
    expect(client.calls.every(call => call.query?.breakdown === undefined)).toBe(true);
    await interact(() => (view.container.querySelector('[data-segment="added"]') as HTMLElement).click());
    await pause(20);
    expect(client.calls.at(-1)?.query?.breakdown).toBe('1');
    expect(view.container.querySelector('[data-flame-whole]')?.textContent).toBe(
      'Added up covers the whole time, not the part you zoomed to. Failures are in In order.',
    );
    expect(view.container.querySelector('[data-flame-axis]')?.textContent).toBe('All of it');
    expect(
      [...view.container.querySelectorAll('[data-frame]')].some(frame =>
        frame.getAttribute('aria-label')?.startsWith('Tests'),
      ),
    ).toBe(true);
    // back to in order: the sum is no longer asked for
    await interact(() => (view.container.querySelector('[data-segment="order"]') as HTMLElement).click());
    await pause(20);
    expect(client.calls.at(-1)?.query?.breakdown).toBeUndefined();
    await view.unmount();
  });

  it('ticks a kind off and back on: the frames of that kind go and come back, and what was left out is said', async () => {
    const { view } = await open();
    await interact(() => (view.container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    expect(view.container.querySelector('[data-flame-filter-button]')?.textContent).toBe('Filter, 2 left out');
    const has = (label: string) =>
      [...view.container.querySelectorAll('[data-frame]')].some(frame =>
        frame.getAttribute('aria-label')?.includes(label),
      );
    expect(has('Waiting for you')).toBe(true);
    const tick = view.container.querySelector('[data-flame-kind="you"]') as HTMLInputElement;
    expect(tick.checked).toBe(true);
    await interact(() => tick.click());
    expect(has('Waiting for you')).toBe(false);
    expect(view.container.querySelector('[data-flame-left-out]')?.textContent).toContain('Left out: 38 min');
    await interact(() => (view.container.querySelector('[data-flame-kind="you"]') as HTMLInputElement).click());
    expect(has('Waiting for you')).toBe(true);
    // a command word is its own tick
    await interact(() => (view.container.querySelector('[data-flame-command="test"]') as HTMLInputElement).click());
    expect(has('Tests (bun)')).toBe(false);
    await view.unmount();
  });
});

describe('the flame chart: a zoom that changes nothing', () => {
  it('leaves the focus where it was, also when the chart is drawn again later', async () => {
    const tree = buildInOrder(analysis.main, none, { from: 0, to: wall });
    const ci = tree.frames.find(frame => frame.role === 'kind' && frame.kind === 'ci');
    expect(ci).toBeDefined();
    // the view IS this bar: a tap on it asks for the view that is already there
    const view = { lo: (ci as { from: number }).from, hi: (ci as { to: number }).to };
    let redraw: (next: FlameTree) => void = () => undefined;
    const Harness = () => {
      const [current, setCurrent] = useState(tree);
      redraw = setCurrent;
      return (
        <FlameChart
          crumbs={crumbsOfWindow(current, view)}
          dimKind={null}
          empty="Nothing to show."
          minSpan={1_000}
          onZoom={() => undefined}
          range="Zoomed in"
          reveal={undefined}
          scope="the time shown"
          title="A flame"
          tree={current}
          view={view}
          zoomed
        />
      );
    };
    const mounted = await mount(<Harness />);
    const bar = () =>
      mounted.container.querySelector(`[data-frame="${CSS.escape((ci as { id: string }).id)}"]`) as Element;
    const tapBar = async () => {
      await interact(() => bar().dispatchEvent(new MouseEvent('click', { bubbles: true })));
      await clock.wait(100);
    };
    await tapBar();
    await tapBar();
    await interact(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(mounted.container.contains(document.activeElement)).toBe(false);
    await interact(() => redraw(buildInOrder(analysis.main, none, { from: 0, to: wall })));
    await clock.wait(100);
    expect(mounted.container.contains(document.activeElement)).toBe(false);
    await mounted.unmount();
  });
});
