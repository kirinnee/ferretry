import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { interact, mount } from '@ferretry/app/testing';
import { FlameChart } from '../../../app/features/time/flame-chart.tsx';
import { buildInOrder } from '../../../app/features/time/flame-model.ts';
import type { TimeSpan } from '../../../contract/index.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
import { fakeClient } from './support/client.ts';
import { openAllSections, openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { richPack } from './support/time-rich.ts';
import { timeCalls } from './support/time-calls.ts';
import { richAnalysis } from './support/time-rich.ts';

/**
 * THE FLAME CHART THROUGH ITS PAGE: the Time panel with a client that answers like the daemon (the exact sum only when asked for,
 * the spans that touch a window uncut), the way a person meets it. Each test is of something the chart got wrong on the page.
 */
const clock = pageClock();
startClosed();
const TIME = 'GET /v1/ferrets/:ferretId/time';
const PACK = 'GET /v1/ferrets/:ferretId/time/pack';

// Both prototypes, each put back as it was (its own property or none): a plain assignment of the old value would leave an own copy on HTMLElement that hides what another file stubs on Element.
let putElementRectBack: () => void = () => {};
let putHtmlRectBack: () => void = () => {};
const widthOf = (px: number): void => {
  const fake = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: px,
    bottom: 100,
    width: px,
    height: 100,
    toJSON: () => ({}),
  });
  Element.prototype.getBoundingClientRect = fake;
  HTMLElement.prototype.getBoundingClientRect = fake;
};
beforeEach(() => {
  putElementRectBack = rememberOwn(Element.prototype, 'getBoundingClientRect');
  putHtmlRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  timeHow.write('added');
  packHow.write('added');
});
afterEach(() => {
  putHtmlRectBack();
  putElementRectBack();
});

const answerOf = (base: ReturnType<typeof timeAnalysis>, call: { query?: Record<string, string> }) => {
  const query = call.query ?? {};
  let answer: Record<string, unknown> = base;
  if (query.from !== undefined) {
    const from = Number(query.from);
    const to = Number(query.to);
    answer = { ...base, window: { from, to }, main: base.main.filter(span => span.to > from && span.from < to) };
  }
  if (query.breakdown === '1') return answer;
  const { breakdown: _asked, ...rest } = answer;
  return rest;
};

const open = async (get: () => ReturnType<typeof timeAnalysis>, pack?: () => unknown) => {
  const client = fakeClient({
    [TIME]: (call: never) => answerOf(get(), call),
    ...(pack === undefined ? {} : { [PACK]: pack }),
  });
  const view = await mount(<TimePanel client={client} subject={FERRET} />);
  await clock.wait(50);
  await openAllSections(view.container);
  await clock.wait(50);
  return { view, container: view.container };
};
const widthsOf = (container: HTMLElement): number[] =>
  [...container.querySelectorAll('[data-flame] svg')].map(svg => Number(svg.getAttribute('width')));
const frames = (container: HTMLElement, label: RegExp): HTMLElement[] =>
  [...container.querySelectorAll<HTMLElement>('[data-frame]')].filter(node =>
    label.test(node.getAttribute('aria-label') ?? ''),
  );

describe('the flame chart on its page: its box', () => {
  it('is drawn at the width of its box again after everything was left out and a kind is ticked back', async () => {
    widthOf(1036);
    const { view, container } = await open(() => timeAnalysis());
    expect(widthsOf(container)).toEqual([1036]);
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    for (const tick of [...container.querySelectorAll<HTMLInputElement>('[data-flame-kind]')])
      if (tick.checked) await interact(() => tick.click());
    expect(container.querySelector('[data-flame-empty]')).not.toBeNull();
    const first = container.querySelector('[data-flame-kind="model"]') as HTMLElement;
    await interact(() => first.click());
    // the width is the box's (1036), not the 640 a chart is drawn at before it is measured
    expect(widthsOf(container)).toEqual([1036]);
    // and the filter panel stays open while ticks are made
    expect(container.querySelector('[data-flame-filters]')).not.toBeNull();
    await view.unmount();
  });

  it('is drawn at the width of its box in a Pack, whose first answer comes before the exact sum', async () => {
    widthOf(1036);
    const { view, container } = await open(
      () => ({ ...timeAnalysis(), helpers: 5 }),
      () => richPack(),
    );
    await interact(() => (container.querySelector('[data-segment="pack"]') as HTMLElement).click());
    await clock.wait(200);
    await openAllSections(container);
    await clock.wait(200);
    expect(widthsOf(container).length).toBeGreaterThan(0);
    for (const width of widthsOf(container)) expect(width).toBe(1036);
    await view.unmount();
  });
});

const withOther = () => {
  const base = timeAnalysis();
  // the daemon poured a lot of short build commands into "other" (the kind has an other cell), nothing of CI
  return {
    ...base,
    breakdown: [
      ...(base.breakdown ?? []),
      { kind: 'build' as const, waiting: false, other: true as const, ms: 20 * 60_000, count: 90 },
    ],
  };
};

describe('the flame chart on its page: what is a floor and what is exact', () => {
  it('says "at least" on a name whose kind has an "other" cell, and only on that', async () => {
    const { view, container } = await open(withOther);
    const tests = frames(container, /^Tests/);
    expect(tests.length).toBeGreaterThan(0);
    for (const bar of tests) expect(bar.getAttribute('aria-label')).toMatch(/at least/i);
    // the kind itself is a sum of everything in it: exact, and so is a kind with no "other" cell
    for (const bar of frames(container, /^Builds and tests/))
      expect(bar.getAttribute('aria-label')).not.toMatch(/at least/i);
    for (const bar of frames(container, /^Waiting for CI/))
      expect(bar.getAttribute('aria-label')).not.toMatch(/at least/i);
    await view.unmount();
  });

  it('says nothing is "at least" when no kind has an "other" cell', async () => {
    const { view, container } = await open(() => timeAnalysis());
    for (const bar of container.querySelectorAll('[data-frame]'))
      expect(bar.getAttribute('aria-label')).not.toMatch(/at least/i);
    await view.unmount();
  });

  it('says short or unnamed stretches may still hold a command that is left out, and only then', async () => {
    const { view, container } = await open(withOther);
    expect(container.querySelector('[data-flame-command-note]')).toBeNull();
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-command="test"]') as HTMLElement).click());
    expect(container.querySelector('[data-flame-command-note]')?.textContent).toBe(
      'Short or unnamed stretches may still hold some of it.',
    );
    await view.unmount();
  });
});

const tap = async (node: Element): Promise<void> => {
  await interact(() => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await clock.wait(600);
};
const crumbsOf = (container: HTMLElement): (string | null)[] =>
  [...container.querySelectorAll('[data-flame-crumbs] button')].map(button => button.textContent);
const axisOf = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-flame-axis]')?.textContent;
const callOf = (container: HTMLElement, label: RegExp): HTMLElement =>
  [...container.querySelectorAll<HTMLElement>('[data-frame*="/s:"]')].find(node =>
    label.test(node.getAttribute('aria-label') ?? ''),
  ) as HTMLElement;
const focusedLabel = (): string | null | undefined => document.activeElement?.getAttribute?.('aria-label');

describe('the flame chart on its page: the way back', () => {
  it('in order: a crumb goes to the turn it names, Escape goes up one step, and the tapped bar keeps its focus and its words', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    const ci = callOf(container, /^gh/);
    await interact(() => ci.focus());
    await interact(() => ci.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await clock.wait(600);
    const zoomed = crumbsOf(container);
    expect(zoomed[0]).toBe('All');
    expect(zoomed).toContain('Turn 5');
    // the bar that was tapped is still the focused one, and its readout is on screen
    expect(focusedLabel()).toMatch(/^gh/);
    expect(container.querySelector('[data-flame-readout]')?.textContent).toMatch(/^gh/);
    // a parent is told by its whole time, not by the part in view as if it were all of it
    const turn = [...container.querySelectorAll<HTMLElement>('[data-frame]')].find(node =>
      /^Turn 5/.test(node.getAttribute('aria-label') ?? ''),
    );
    expect(turn?.getAttribute('aria-label')).toMatch(/in view/);
    // the crumb of the turn goes to the turn: the way back is shorter
    const turnCrumb = [...container.querySelectorAll<HTMLElement>('[data-flame-crumbs] button')].find(
      button => button.textContent === 'Turn 5',
    ) as HTMLElement;
    await tap(turnCrumb);
    expect(crumbsOf(container)).toEqual(['All', 'Turn 5']);
    // and the turn is told by its whole time again
    expect(
      [...container.querySelectorAll<HTMLElement>('[data-frame]')]
        .find(node => /^Turn 5/.test(node.getAttribute('aria-label') ?? ''))
        ?.getAttribute('aria-label'),
    ).toMatch(/total 29 min/);
    // Escape from the turn goes to all of it
    const bar = callOf(container, /^gh/);
    await interact(() => bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await clock.wait(600);
    expect(crumbsOf(container)).toEqual([]);
    await view.unmount();
  });

  it('in order: Escape from a call goes up past a parent that is as wide as the call', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    await tap(callOf(container, /^gh/));
    const before = crumbsOf(container).length;
    expect(before).toBeGreaterThan(2);
    const bar = callOf(container, /^gh/);
    await interact(() => bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await clock.wait(600);
    expect(crumbsOf(container)).toEqual(['All', 'Turn 5']);
    await view.unmount();
  });

  it('added up: Escape from a name as wide as its parent goes back to all of it, not to the same view', async () => {
    const { view, container } = await open(() => timeAnalysis());
    const ci = frames(container, /^Waiting for CI/)[0] as HTMLElement;
    await tap(ci);
    expect(crumbsOf(container).length).toBeGreaterThan(1);
    const again = frames(container, /^Waiting for CI/)[0] as HTMLElement;
    await interact(() => again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await clock.wait(300);
    expect(crumbsOf(container)).toEqual([]);
    expect(axisOf(container)).toMatch(/^All of it/);
    await view.unmount();
  });

  it('added up: a zoom whose bar has gone says "All of it", with no way back to nowhere', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await tap(frames(container, /^Waiting for CI/)[0] as HTMLElement);
    expect(axisOf(container)).toMatch(/^Zoomed in/);
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-kind="ci"]') as HTMLElement).click());
    expect(axisOf(container)).toMatch(/^All of it/);
    expect(crumbsOf(container)).toEqual([]);
    await view.unmount();
  });
});

describe('the flame chart on its page: a jump from Longest waits', () => {
  const live = () => {
    let n = 0;
    return () => {
      n += 1;
      const base = timeAnalysis();
      return { ...base, live: true, computedAt: new Date(Date.parse(base.computedAt) + n * 1000).toISOString() };
    };
  };

  it('lands on the bar in the default view: it switches to In order and lights it', async () => {
    const { view, container } = await open(() => timeAnalysis());
    expect(container.querySelector('[data-segment="added"]')?.getAttribute('aria-checked')).toBe('true');
    await tap(container.querySelector('[data-time-waits] button') as HTMLElement);
    expect(container.querySelector('[data-segment="order"]')?.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelectorAll('[data-revealed]').length).toBe(1);
    await view.unmount();
  });

  it('takes the focus once: a later refresh does not pull it out of the search box', async () => {
    timeHow.write('order');
    const client = fakeClient({ [TIME]: (call: never) => answerOf(live()(), call) });
    const view = await mount(<TimePanel client={client} pollMs={2000} subject={FERRET} />);
    const container = view.container;
    await clock.wait(50);
    await openAllSections(container);
    await clock.wait(50);
    await tap(container.querySelector('[data-time-waits] button') as HTMLElement);
    const search = container.querySelector('input[type="search"]') as HTMLInputElement;
    await interact(() => search.focus());
    expect(document.activeElement).toBe(search);
    await clock.wait(5000);
    expect(document.activeElement).toBe(search);
    await view.unmount();
  });
});

describe('the flame chart on its page: the "+N" bars', () => {
  const crowded = () => {
    const base = timeAnalysis();
    const extra = Array.from({ length: 40 }, (_, index) => ({
      kind: 'command' as const,
      waiting: false,
      tool: `Tool${String(index)}`,
      ms: 2_000,
      count: 1,
    }));
    return { ...base, breakdown: [...(base.breakdown ?? []), ...extra] };
  };

  it('a tap on a group of thin bars zooms to the group, and the way back says what it was', async () => {
    const { view, container } = await open(crowded);
    const group = container.querySelector<HTMLElement>('[data-folded]:not([data-turn])') as HTMLElement;
    expect(group).not.toBeNull();
    await tap(group);
    expect(axisOf(container)).toMatch(/^Zoomed in/);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(true);
    // one step back leaves the group: the way back no longer ends in it
    const bar = container.querySelector<HTMLElement>('[data-frame]') as HTMLElement;
    await interact(() => bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await clock.wait(300);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(false);
    await view.unmount();
  });

  it('in order, the arrow keys walk past a group of thin bars in the middle: the next stop is the bar after it, never one inside it', async () => {
    const spans: TimeSpan[] = [];
    let at = 0;
    const add = (kind: TimeSpan['kind'], ms: number, extra: Partial<TimeSpan> = {}): void => {
      spans.push({ kind, waiting: false, from: at, to: at + ms, turn: 1, ...extra });
      at += ms;
    };
    add('model', 60_000);
    for (let n = 0; n < 6; n += 1)
      add(n % 2 === 0 ? 'command' : 'model', 100, n % 2 === 0 ? { tool: 'Read', target: 'a.ts' } : {});
    add('build', 60_000, { tool: 'Bash', target: 'bun', command: 'test' });
    const tree = buildInOrder(spans, { kinds: new Set(), commands: new Set() }, { from: 0, to: at });
    const view = await mount(
      <FlameChart
        crumbs={[]}
        dimKind={null}
        empty=""
        minSpan={1}
        onZoom={() => undefined}
        range=""
        reveal={undefined}
        scope="the time shown"
        title="t"
        tree={tree}
        view={{ lo: 0, hi: at }}
      />,
    );
    const first = view.container.querySelector<HTMLElement>('[data-frame*="/k:model"]') as HTMLElement;
    await interact(() => first.focus());
    const seen: string[] = [document.activeElement?.getAttribute('data-frame') ?? ''];
    for (let step = 0; step < 4; step += 1) {
      await interact(() =>
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
      );
      await clock.wait(60);
      seen.push(document.activeElement?.getAttribute('data-frame') ?? '');
    }
    // the group is one stop, then the bar after it, and the walk ends there instead of going round the group
    expect(new Set(seen).size).toBe(3);
    expect(seen.at(-1)).toMatch(/\/k:build:/);
    expect(seen.filter(id => id === seen[1]).length).toBe(1);
    await view.unmount();
  });
});

describe('the flame chart on its page: what the reader is told', () => {
  it('says the commands left in the background only in In order, where that list is', async () => {
    const many = () => ({ ...timeAnalysis(), besideTotal: 412 });
    const added = await open(many);
    expect(added.container.textContent).not.toContain('commands left in the background');
    await added.view.unmount();
    timeHow.write('order');
    const order = await open(many);
    expect(order.container.textContent).toContain('Showing 1 of 412 commands left in the background');
    await order.view.unmount();
  });

  it('says Failures are in In order in Added up, and "Read so far" on a half-read ferret', async () => {
    const { view, container } = await open(() => ({
      ...timeAnalysis(),
      status: 'partial' as const,
      cut: ['time' as const],
    }));
    expect(container.querySelector('[data-flame-whole]')?.textContent).toContain('Failures are in In order.');
    expect(axisOf(container)).toMatch(/^Read so far/);
    await view.unmount();
  });

  it('has one tap to show everything again, and a tick for a command that is off but not in this part', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    expect(container.querySelector('[data-flame-reset]')).not.toBeNull();
    await interact(() => (container.querySelector('[data-flame-command="test"]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-reset]') as HTMLElement).click());
    expect(container.querySelector('[data-flame-filter-button]')?.textContent).toBe('Filter');
    expect(container.querySelector('[data-flame-reset]')).toBeNull();
    await view.unmount();
  });

  it('tells the colours in a key, lists the marked cuts in words, and shades neighbours of a row differently', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-kind="you"]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    const key = [...container.querySelectorAll('[data-flame-key] li')].map(item => item.textContent);
    expect(key).toContain('Waiting for CI');
    expect(container.querySelector('[data-flame-marks]')?.textContent).toMatch(/waiting for you/);
    const fills = [...container.querySelectorAll<SVGRectElement>('[data-frame*="/k:"] .fy-fl-rect')]
      .slice(0, 6)
      .map(node => node.getAttribute('style'));
    for (let at = 1; at < fills.length; at += 1) expect(fills[at]).not.toBe(fills[at - 1]);
    await view.unmount();
  });
});

// ---------------------------------------------------------------------------------------------------------------- the second look

const keyOn = async (node: Element, key: string): Promise<void> => {
  await interact(() => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
  await clock.wait(600);
};
const row = (tool: string, ms: number, extra: Record<string, unknown> = {}) => ({
  kind: 'command' as const,
  waiting: false,
  tool,
  ms,
  count: 1,
  ...extra,
});
const stateOf = (container: HTMLElement) => ({
  axis: axisOf(container),
  crumbs: crumbsOf(container),
  bars: container.querySelectorAll('[data-frame]').length,
  empty: container.querySelector('[data-flame-empty]')?.textContent,
});
let tick = 0;
const live = (base: ReturnType<typeof timeAnalysis>) => {
  tick += 1;
  return { ...base, live: true, computedAt: new Date(Date.parse(base.computedAt) + tick * 1000).toISOString() };
};

describe('the flame chart on its page, second look: a way back is always there', () => {
  // One case per wait, each drawing the page once: all three in one case took 6.4 s on a full server, past the 5 s a case
  // may take, and a case killed there takes the whole group with it ("pageClock().wait ran outside a test").
  for (const at of [0, 1, 2]) {
    it(`after a jump from the longest wait number ${at + 1}, All is there and Escape goes one step back`, async () => {
      const { view, container } = await open(() => timeAnalysis());
      const wait = [...container.querySelectorAll('[data-time-waits] button')][at] as HTMLElement;
      await tap(wait);
      expect(crumbsOf(container)[0]).toBe('All');
      const lit = container.querySelector('[data-revealed]') ?? (container.querySelector('[data-frame]') as Element);
      await keyOn(lit, 'Escape');
      // one step back: still a way back, or all of it, never nothing at all
      const after = stateOf(container);
      expect(after.bars > 0 || (after.empty ?? '') !== '').toBe(true);
      expect(after.crumbs.length === 0 || after.crumbs[0] === 'All').toBe(true);
      await view.unmount();
    });
  }

  it('in order, ticking off the kind you are zoomed to keeps All, and says only this part is left out', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    await tap(callOf(container, /^gh/));
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-kind="ci"]') as HTMLElement).click());
    expect(container.querySelector('[data-flame-empty]')?.textContent).toBe('Everything in this part is left out.');
    const all = [...container.querySelectorAll<HTMLElement>('[data-flame-crumbs] button')].find(
      button => button.textContent === 'All',
    );
    expect(all).toBeDefined();
    await interact(() => all?.click());
    await clock.wait(600);
    expect(container.querySelector('[data-flame-empty]')).toBeNull();
    await view.unmount();
  });
});

describe('the flame chart on its page, second look: a call in the middle of a run', () => {
  const run = () => {
    const base = timeAnalysis();
    const main: Record<string, unknown>[] = [];
    let at = 0;
    const add = (kind: string, minutes: number, extra: Record<string, unknown> = {}) => {
      main.push({ kind, waiting: false, from: at, to: at + minutes * 60_000, turn: 1, ...extra });
      at += minutes * 60_000;
    };
    add('model', 10);
    add('build', 10, { tool: 'Bash', target: 'bun', command: 'test' });
    add('build', 10, { tool: 'Bash', target: 'tsc', command: 'typecheck' });
    add('build', 10, { tool: 'Bash', target: 'bun', command: 'build' });
    add('model', 10);
    return { ...base, main, wallMs: at, window: { from: 0, to: at }, beside: [], longestWaits: [] } as never;
  };

  it('keeps the focus, the words, and tells the run by its whole time, not the part in view', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => run() as ReturnType<typeof timeAnalysis>);
    const second = [...container.querySelectorAll<HTMLElement>('[data-frame*="/s:"]')][1] as HTMLElement;
    const name = second.getAttribute('aria-label')?.split(' · ')[0] as string;
    await interact(() => second.focus());
    await keyOn(second, 'Enter');
    expect(document.activeElement?.hasAttribute('data-frame')).toBe(true);
    expect(container.querySelector('[data-flame-readout]')?.textContent).toContain(name);
    const kind = [...container.querySelectorAll<HTMLElement>('[data-frame*="/k:build"]')].find(
      node => !node.getAttribute('data-frame')?.includes('/s:'),
    );
    expect(kind?.getAttribute('aria-label')).toMatch(/in view/);
    expect(kind?.getAttribute('aria-label')).not.toMatch(/total 10 min/);
    await view.unmount();
  });
});

describe('the flame chart on its page, second look: a group of thin bars that change order', () => {
  const crowded = (first: () => number) => () => {
    const base = timeAnalysis();
    return live({
      ...base,
      breakdown: [...(base.breakdown ?? []), row('AAA', first()), row('BBB', 2_400), row('CCC', 2_300)],
    });
  };

  it('a refresh that swaps two of its bars leaves the zoom on the same bars, never a blank', async () => {
    let first = 2_600;
    const client = fakeClient({ [TIME]: (call: never) => answerOf(crowded(() => first)(), call) });
    const view = await mount(<TimePanel client={client} pollMs={2000} subject={FERRET} />);
    const container = view.container;
    await clock.wait(50);
    await openAllSections(container);
    await clock.wait(50);
    await tap(container.querySelector('[data-folded]:not([data-turn])') as HTMLElement);
    const before = stateOf(container);
    expect(before.bars).toBeGreaterThan(0);
    first = 2_100;
    await clock.wait(5_000);
    const after = stateOf(container);
    expect(after.bars).toBeGreaterThan(0);
    expect(frames(container, /^AAA/).length + frames(container, /^BBB/).length).toBeGreaterThan(0);
    await view.unmount();
  });

  it('when the first bar of the group grows past the others, the zoom goes to the parent, not to bars nobody tapped', async () => {
    let first = 2_600;
    const client = fakeClient({ [TIME]: (call: never) => answerOf(crowded(() => first)(), call) });
    const view = await mount(<TimePanel client={client} pollMs={2000} subject={FERRET} />);
    const container = view.container;
    await clock.wait(50);
    await openAllSections(container);
    await clock.wait(50);
    await tap(container.querySelector('[data-folded]:not([data-turn])') as HTMLElement);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(true);
    first = 600_000;
    await clock.wait(5_000);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(false);
    expect(container.querySelectorAll('[data-frame]').length).toBeGreaterThan(0);
    await view.unmount();
  });
});

describe('the flame chart on its page, second look: at least', () => {
  const rows = [
    {
      kind: 'build' as const,
      waiting: false,
      tool: 'Bash',
      command: 'test' as const,
      target: 'bun',
      ms: 600_000,
      count: 4,
    },
    { kind: 'build' as const, waiting: false, other: true as const, ms: 1_200_000, count: 90 },
    {
      kind: 'build' as const,
      waiting: false,
      tool: 'Bash',
      command: 'typecheck' as const,
      target: 'tsc',
      ms: 1_000,
      count: 1,
    },
    {
      kind: 'build' as const,
      waiting: false,
      tool: 'Bash',
      command: 'lint' as const,
      target: 'biome',
      ms: 900,
      count: 1,
    },
    { kind: 'model' as const, waiting: false, ms: 60_000, count: 9 },
  ];

  it('the table says at least on Own as well as on Total', async () => {
    const { view, container } = await open(() => ({ ...timeAnalysis(), breakdown: rows }));
    const details = container.querySelector('details') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const bun = [...container.querySelectorAll('[data-flame-table] tbody tr')].find(each =>
      /bun/.test(each.querySelector('th')?.textContent ?? ''),
    ) as Element;
    const cells = [...bun.querySelectorAll('td')].map(cell => cell.textContent ?? '');
    expect(cells[0]).toMatch(/^at least/);
    expect(cells[1]).toMatch(/^at least/);
    await view.unmount();
  });

  it('a group of thin bars that holds a floor says at least', async () => {
    const { view, container } = await open(() => ({ ...timeAnalysis(), breakdown: rows }));
    const groups = [...container.querySelectorAll<HTMLElement>('[data-folded]:not([data-turn])')];
    const mine = groups.filter(group => /short bars together/.test(group.getAttribute('aria-label') ?? ''));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.some(group => /at least/.test(group.getAttribute('aria-label') ?? ''))).toBe(true);
    await view.unmount();
  });
});

describe('the flame chart on its page, second look: smaller things', () => {
  const typeInto = async (container: HTMLElement, value: string): Promise<void> => {
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('a search lights the drawn bar that holds the match, also when the match is in a thin bar under it', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    await typeInto(container, 'bun');
    const lit = container.querySelectorAll('[data-frame][data-lit]').length;
    const dim = container.querySelectorAll('[data-frame][data-dim]').length;
    expect(lit).toBeGreaterThan(0);
    expect(dim).toBeGreaterThan(0);
    await view.unmount();
  });

  it('Enter on a "+N" keeps the focus on a bar', async () => {
    const { view, container } = await open(() => {
      const base = timeAnalysis();
      return {
        ...base,
        breakdown: [...(base.breakdown ?? []), row('AAA', 2_600), row('BBB', 2_400), row('CCC', 2_300)],
      };
    });
    const group = container.querySelector('[data-folded]:not([data-turn])') as HTMLElement;
    await interact(() => group.focus());
    await keyOn(group, 'Enter');
    expect(document.activeElement?.hasAttribute('data-frame')).toBe(true);
    await view.unmount();
  });

  it('a very short bar at the start does not ask the daemon for a window from before the ferret began', async () => {
    timeHow.write('order');
    const asked: number[] = [];
    const base = timeAnalysis();
    const main = [
      { kind: 'command', waiting: false, from: 0, to: 200, turn: 1, tool: 'Read', target: 'a.ts' },
      { kind: 'model', waiting: false, from: 200, to: 20_000, turn: 1 },
    ];
    const client = fakeClient({
      [TIME]: (call: { query?: Record<string, string> }) => {
        if (call.query?.from !== undefined) asked.push(Number(call.query.from));
        return { ...base, main, wallMs: 20_000, window: { from: 0, to: 20_000 }, beside: [], longestWaits: [] };
      },
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await clock.wait(50);
    await openAllSections(view.container);
    await clock.wait(50);
    await tap(view.container.querySelector('[data-frame*="/s:"]') as HTMLElement);
    expect(asked.every(from => from >= 0)).toBe(true);
    await view.unmount();
  });

  it('says under the chart, not only in the filter panel, that short stretches may still hold a command left out', async () => {
    const { view, container } = await open(withOther);
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-command="test"]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    expect(container.querySelector('[data-flame-chart-note]')).not.toBeNull();
    await view.unmount();
  });

  it('a jump shows In order for this visit only: the next visit starts as the reader left it', async () => {
    const first = await open(() => timeAnalysis());
    await tap(first.container.querySelector('[data-time-waits] button') as HTMLElement);
    expect(first.container.querySelector('[data-segment="order"]')?.getAttribute('aria-checked')).toBe('true');
    await first.view.unmount();
    const second = await open(() => timeAnalysis());
    expect(second.container.querySelector('[data-segment="added"]')?.getAttribute('aria-checked')).toBe('true');
    await second.view.unmount();
  });

  it('a jump to a wait whose command is ticked off says so and takes no focus, now or later', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-command="ci"]') as HTMLElement).click());
    const wait = [...container.querySelectorAll<HTMLElement>('[data-time-waits] button')].find(button =>
      /CI/.test(button.textContent ?? ''),
    );
    if (wait === undefined) {
      // the page already hides a wait whose kind is left out: nothing to say, nothing to jump to
      await view.unmount();
      return;
    }
    await tap(wait);
    expect(container.querySelector('[data-time-jump-left-out]')?.textContent).toBe(
      'This one is left out by the filter.',
    );
    expect(container.querySelector('[data-revealed]')).toBeNull();
    await view.unmount();
  });
});

// Every way INTO a zoom, then a refresh, the filter off, another style: "All" is there, Escape works, the focus is on a bar or where it was,
// and the chart is never blank without a sentence.
describe('the flame chart on its page: every way into a zoom, and every thing that can happen after', () => {
  const FIRST_BAR = '[data-frame]:not([data-folded]):not([data-turn])';
  const ways: Record<string, (container: HTMLElement) => Promise<void>> = {
    'a tap on a bar': async container => {
      await tap(container.querySelector(FIRST_BAR) as HTMLElement);
    },
    'the Enter key on a bar': async container => {
      const bar = container.querySelector(FIRST_BAR) as HTMLElement;
      await interact(() => bar.focus());
      await keyOn(bar, 'Enter');
    },
    'a tap on a +N': async container => {
      const group = container.querySelector('[data-folded]:not([data-turn])') as HTMLElement | null;
      expect(group).not.toBeNull();
      await tap(group as HTMLElement);
    },
    'a jump from Longest waits': async container => {
      await tap(container.querySelector('[data-time-waits] button') as HTMLElement);
    },
    'a crumb': async container => {
      await tap(container.querySelector(FIRST_BAR) as HTMLElement);
      const crumbs = [...container.querySelectorAll<HTMLElement>('[data-flame-crumbs] button')].filter(
        button => button.textContent !== 'All',
      );
      const one = crumbs.at(-2) ?? crumbs.at(-1);
      expect(one).toBeDefined();
      await tap(one as HTMLElement);
    },
    // opens its own page (the call is made in Calls); see below
    'a jump from Calls': async () => undefined,
  };
  const makeBase = () => crowdedBase();
  const aftermath: Record<string, (container: HTMLElement) => Promise<void>> = {
    'nothing more': async () => undefined,
    'a refresh': async () => {
      await clock.wait(5_000);
    },
    'the filter turned on a kind': async container => {
      await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
      const kind = container.querySelector('[data-flame-kind]') as HTMLElement | null;
      expect(kind).not.toBeNull();
      await interact(() => (kind as HTMLElement).click());
    },
    'another style': async container => {
      const cool = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        each => each.textContent === 'Cool',
      );
      expect(cool).toBeDefined();
      await interact(() => (cool as HTMLElement).click());
      await clock.wait(300);
    },
  };
  for (const [wayName, way] of Object.entries(ways)) {
    for (const [afterName, after] of Object.entries(aftermath)) {
      it(`${wayName}, then ${afterName}: a way back is there, Escape moves, the focus stays on a bar and the chart is never blank without a sentence`, async () => {
        const { view, container } =
          wayName === 'a jump from Calls' ? await openCallsWith(callOnTheBar()) : await open(() => makeBase());
        try {
          if (wayName !== 'a jump from Calls') await way(container);
          // it is a zoom: said in the range, with a way back, before anything else happens
          expect(axisOf(container)).toMatch(/^Zoomed in/);
          expect(crumbsOf(container)[0]).toBe('All');
          if (wayName === 'a jump from Calls') expect(container.querySelector('[data-revealed]')).not.toBeNull();
          await after(container);
          const blankOk = (state: ReturnType<typeof stateOf>) => state.bars > 0 || (state.empty ?? '') !== '';
          expect(blankOk(stateOf(container))).toBe(true);
          const zoomedNow = axisOf(container)?.startsWith('Zoomed in') === true;
          if (zoomedNow) {
            expect(crumbsOf(container)[0]).toBe('All');
            const bar = container.querySelector('[data-frame]') as HTMLElement | null;
            if (bar !== null) {
              const before = JSON.stringify(stateOf(container));
              await interact(() => bar.focus());
              await keyOn(bar, 'Escape');
              expect(JSON.stringify(stateOf(container))).not.toBe(before);
              expect(blankOk(stateOf(container))).toBe(true);
              expect(document.activeElement?.hasAttribute('data-frame')).toBe(true);
            }
          }
        } finally {
          // the style is remembered by the page for the whole run of the file: the next file starts from Practical
          const practical = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
            each => each.textContent === 'Practical',
          );
          if (practical !== undefined) await interact(() => practical.click());
          await view.unmount();
        }
      });
    }
  }
});

// ----------------------------------------------------------------------------------------------------------- the third look

const crowdedBase = (extra: ReturnType<typeof row>[] = []) => {
  const base = timeAnalysis();
  return live({
    ...base,
    breakdown: [...(base.breakdown ?? []), row('AAA', 2_600), row('BBB', 2_400), row('CCC', 2_300), ...extra],
  });
};

// the call at offset 9000 is a real call of the ferret's timeline (the 'bun test' of turn 3): a tap on it lands on its bar
const callOnTheBar = () => {
  const calls = JSON.parse(JSON.stringify(timeCalls())) as { slowest: { offset: number; from: number; to: number }[] };
  const first = calls.slowest[0] as { offset: number; from: number; to: number };
  first.offset = 9_000;
  first.from = 54 * 60_000;
  first.to = 57.4 * 60_000;
  return calls;
};
const openCallsWith = async (calls: unknown, before?: (container: HTMLElement) => Promise<void>, openAfter = true) => {
  const client = fakeClient({
    [TIME]: (call: never) => answerOf(live(timeAnalysis()), call),
    'GET /v1/ferrets/:ferretId/time/calls': () => calls,
  });
  const view = await mount(<TimePanel client={client} subject={FERRET} />);
  await clock.wait(50);
  const word = (text: string) =>
    [...view.container.querySelectorAll('[role="radio"], button')].find(
      each => each.textContent === text,
    ) as HTMLElement;
  await interact(() => word('Calls').click());
  await clock.wait(50);
  await openAllSections(view.container);
  await clock.wait(50);
  await before?.(view.container);
  await interact(() => (view.container.querySelector('[data-calls-list="slowest"] button') as HTMLElement).click());
  await clock.wait(1_000);
  if (openAfter) await openAllSections(view.container);
  return { view, container: view.container };
};

describe('the flame chart on its page, third look: the way back and what a jump leaves behind', () => {
  it('Escape with no steps above goes to all of it, and the range says so', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await tap(container.querySelector('[data-time-waits] button') as HTMLElement);
    expect(crumbsOf(container)).toEqual(['All']);
    expect(axisOf(container)).toMatch(/^Zoomed in/);
    await keyOn(container.querySelector('[data-frame]') as Element, 'Escape');
    expect(axisOf(container)).toMatch(/^All of it/);
    await view.unmount();
  });

  it('a jump is not handed over again when the Timeline is closed and opened, or Token cost is looked at and left', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await tap(container.querySelector('[data-time-waits] button') as HTMLElement);
    expect(container.querySelector('[data-revealed]')).not.toBeNull();
    const toggle = container.querySelector('[data-fold="timeline"] [data-fold-toggle]') as HTMLElement;
    await interact(() => toggle.click());
    await clock.wait(300);
    await interact(() => (container.querySelector('[data-fold="timeline"] [data-fold-toggle]') as HTMLElement).click());
    await clock.wait(600);
    expect(container.querySelector('[data-revealed]')).toBeNull();
    await interact(() => (container.querySelector('[data-segment="cost"]') as HTMLElement).click());
    await clock.wait(300);
    await interact(() => (container.querySelector('[data-segment="time"]') as HTMLElement).click());
    await clock.wait(600);
    expect(container.querySelector('[data-revealed]')).toBeNull();
    await view.unmount();
  });

  it('the note about a jump goes when the filter changes', async () => {
    const { view, container } = await open(() => timeAnalysis());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-command="test"]') as HTMLElement).click());
    const wait = container.querySelector('[data-time-waits] button') as HTMLElement;
    // a wait the filter hides is not on the list; the note is for a command that is ticked off and has a wait: CI
    await interact(() => (container.querySelector('[data-flame-command="ci"]') as HTMLElement).click());
    const ci = [...container.querySelectorAll<HTMLElement>('[data-time-waits] button')].find(b =>
      /CI/.test(b.textContent ?? ''),
    );
    expect(wait).toBeDefined();
    expect(ci).toBeDefined();
    await tap(ci as HTMLElement);
    expect(container.querySelector('[data-time-jump-left-out]')).not.toBeNull();
    await interact(() => (container.querySelector('[data-flame-command="ci"]') as HTMLElement).click());
    expect(container.querySelector('[data-time-jump-left-out]')).toBeNull();
    await view.unmount();
  });

  it('a jump from Calls to a command that is ticked off says so over the chart and zooms nowhere', async () => {
    const { view, container } = await openCallsWith(
      callOnTheBar(),
      async root => {
        // go to This ferret once to tick the command off, then back to Calls
        const word = (text: string) =>
          [...root.querySelectorAll('[role="radio"], button')].find(each => each.textContent === text) as HTMLElement;
        await interact(() => word('This ferret').click());
        await clock.wait(100);
        await openAllSections(root);
        await interact(() => (root.querySelector('[data-flame-filter-button]') as HTMLElement).click());
        await interact(() => (root.querySelector('[data-flame-command="test"]') as HTMLElement).click());
        // the Timeline is CLOSED when the jump is made: the note must still be seen
        await interact(() => (root.querySelector('[data-fold="timeline"] [data-fold-toggle]') as HTMLElement).click());
        await clock.wait(100);
        expect(root.querySelector('[data-fold="timeline"] [data-flame]')).toBeNull();
        await interact(() => word('Calls').click());
        await clock.wait(100);
        // not "Open all": that would open the Timeline again
        await openSection(root, 'slowest');
      },
      false,
    );
    expect(container.querySelector('[data-time-jump-left-out]')?.textContent).toBe(
      'This one is left out by the filter.',
    );
    expect(container.querySelector('[data-revealed]')).toBeNull();
    await view.unmount();
  });

  it('a jump from Calls lands on its bar, and the next visit starts as the reader left it', async () => {
    timeHow.write('added');
    const first = await openCallsWith(callOnTheBar());
    expect(first.container.querySelector('[data-revealed]')).not.toBeNull();
    await first.view.unmount();
    const next = await open(() => timeAnalysis());
    expect(next.container.querySelector('[data-segment="added"]')?.getAttribute('aria-checked')).toBe('true');
    await next.view.unmount();
  });

  it('a zoom to a group that a read broke up stays the parent when the bars come back together', async () => {
    let between = false;
    const client = fakeClient({
      [TIME]: (call: never) => answerOf(crowdedBase(between ? [row('XXX', 2_450)] : []), call),
    });
    const view = await mount(<TimePanel client={client} pollMs={2000} subject={FERRET} />);
    const container = view.container;
    await clock.wait(50);
    await openAllSections(container);
    await clock.wait(50);
    await tap(container.querySelector('[data-folded]:not([data-turn])') as HTMLElement);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(true);
    between = true;
    await clock.wait(5_000);
    between = false;
    await clock.wait(5_000);
    expect(crumbsOf(container).some(word => /short bars$/.test(word ?? ''))).toBe(false);
    await view.unmount();
  });

  it('the focus goes to a bar, never the page body, after All', async () => {
    const { view, container } = await open(() => timeAnalysis());
    const bar = container.querySelector('[data-frame]:not([data-folded]):not([data-turn])') as HTMLElement;
    await interact(() => bar.focus());
    await keyOn(bar, 'Enter');
    const all = [...container.querySelectorAll<HTMLElement>('[data-flame-crumbs] button')].find(
      b => b.textContent === 'All',
    );
    expect(all).toBeDefined();
    await interact(() => {
      all?.focus();
      all?.click();
    });
    await clock.wait(600);
    expect(document.activeElement?.hasAttribute('data-frame')).toBe(true);
    await view.unmount();
  });

  it('a search lights the bars that hold git, also under a thin bar and inside a group', async () => {
    const { view, container } = await open(() => richAnalysis());
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'git');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelectorAll('[data-frame][data-lit]').length).toBeGreaterThan(0);
    await view.unmount();
  });
});

describe('the flame chart on a Pack page, third look: the note under the chart', () => {
  it('says short or unnamed stretches may still hold a command that is left out, also for the pack', async () => {
    // the daemon poured short build commands of the first ferret into "other": the kind is a floor in the pack too
    const withOther = () => {
      const pack = richPack();
      const [first, ...rest] = pack.lanes;
      const lane = first as (typeof pack.lanes)[number];
      return {
        ...pack,
        lanes: [
          {
            ...lane,
            breakdown: [
              ...(lane.breakdown ?? []),
              { kind: 'build' as const, waiting: false, other: true as const, ms: 600_000, count: 50 },
            ],
          },
          ...rest,
        ],
      };
    };
    const { view, container } = await open(
      () => ({ ...timeAnalysis(), helpers: 5 }),
      () => withOther(),
    );
    await interact(() => (container.querySelector('[data-segment="pack"]') as HTMLElement).click());
    await clock.wait(300);
    await openAllSections(container);
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    const command = container.querySelector('[data-flame-command="test"]') as HTMLElement | null;
    expect(command).not.toBeNull();
    await interact(() => (command as HTMLElement).click());
    expect(container.querySelector('[data-flame-chart-note]')).not.toBeNull();
    await view.unmount();
  });
});

describe('the flame chart on its page, fourth look: focus, notes and words', () => {
  it('a zoom that changes nothing leaves the focus where it was, also when the chart is drawn again', async () => {
    let tickNo = 0;
    const client = fakeClient({
      [TIME]: (call: never) => {
        tickNo += 1;
        const base = timeAnalysis();
        return answerOf(
          { ...base, live: true, computedAt: new Date(Date.parse(base.computedAt) + tickNo * 1000).toISOString() },
          call,
        );
      },
    });
    const view = await mount(<TimePanel client={client} pollMs={2000} subject={FERRET} />);
    const container = view.container;
    await clock.wait(50);
    await openAllSections(container);
    await clock.wait(50);
    // a kind with one command under it: the command is as wide as the kind, so a tap on it changes nothing
    await tap(frames(container, /^Waiting for CI/)[0] as HTMLElement);
    const before = axisOf(container);
    await tap(frames(container, /^gh/)[0] as HTMLElement);
    // the same bar again: the zoom changes nothing, and nothing is drawn again
    await tap(frames(container, /^gh/)[0] as HTMLElement);
    expect(axisOf(container)).toBe(before);
    await interact(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    await clock.wait(5_000);
    expect(container.contains(document.activeElement)).toBe(false);
    await view.unmount();
  });

  it('says in the background list that an open command is at least as long as it shows', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    const rows = [...container.querySelectorAll('[data-flame-background] li')].map(li => li.textContent ?? '');
    const open_ = rows.filter(text => /end not recorded/.test(text));
    expect(open_.length).toBeGreaterThan(0);
    for (const text of open_) expect(text).toMatch(/at least \d/);
    await view.unmount();
  });

  it('keeps every duration of the Not counted line in one piece', async () => {
    const { view, container } = await open(() => richAnalysis());
    const text = container.querySelector('[data-time-not-counted]')?.textContent ?? '';
    expect(text).toMatch(/\d\u00a0(h|min)/);
    expect(text).not.toMatch(/\d (h|min|s)\b/);
    await view.unmount();
  });

  it('lists the marked stretches closed behind one line, each with its start time', async () => {
    timeHow.write('order');
    const { view, container } = await open(() => timeAnalysis());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-kind="you"]') as HTMLElement).click());
    await interact(() => (container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    const marks = container.querySelector('[data-flame-marks]') as HTMLElement | null;
    expect(marks).not.toBeNull();
    expect((marks as HTMLElement).tagName).toBe('DETAILS');
    expect((marks as HTMLDetailsElement).open).toBe(false);
    const items = [...(marks as HTMLElement).querySelectorAll('li')];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.textContent).toMatch(/\d:\d\d/);
    await view.unmount();
  });

  it('a "+N" label sits on a filled plate, so a cut mark never strikes it out', async () => {
    timeHow.write('order');
    widthOf(370);
    const { view, container } = await open(() => richAnalysis());
    const plates = container.querySelectorAll('[data-flame-label-plate]');
    const labels = [...container.querySelectorAll('text.fy-fl-label')].filter(each =>
      /^\+\d+$/.test(each.textContent ?? ''),
    );
    expect(labels.length).toBeGreaterThan(0);
    expect(plates.length).toBeGreaterThanOrEqual(labels.length);
    await view.unmount();
  });
});

describe('the flame chart on a phone: names', () => {
  it('every bar of 14 px or more at 390 px carries its name, a kind or a command as well as a turn', async () => {
    timeHow.write('order');
    widthOf(390);
    const { view, container } = await open(() => richAnalysis());
    const bars = [...container.querySelectorAll<SVGGElement>('[data-frame]:not([data-folded])')];
    const tall = bars.filter(bar => Number(bar.querySelector('rect')?.getAttribute('height') ?? 0) >= 14);
    const kinds = tall.filter(bar => /\/k:/.test(bar.getAttribute('data-frame') ?? ''));
    const commands = tall.filter(bar => /\/s:/.test(bar.getAttribute('data-frame') ?? ''));
    const turns = tall.filter(bar => !/\/k:|\/s:/.test(bar.getAttribute('data-frame') ?? ''));
    expect(turns.length).toBeGreaterThan(0);
    expect(kinds.length).toBeGreaterThan(0);
    expect(commands.length).toBeGreaterThan(0);
    // the rule: as tall as a named turn, so named
    const unnamed = [...kinds, ...commands].filter(
      bar => (bar.textContent ?? '').trim() === '' && bar.getAttribute('data-frame') !== null,
    );
    // a bar too narrow for even three letters has no name to carry: only those may be bare
    expect(unnamed.map(bar => bar.getAttribute('aria-label'))).toEqual([]);
    await view.unmount();
  });

  it('a phone chart is as tall as it takes for each bar to be at least 14 px, and scrolls', async () => {
    timeHow.write('order');
    widthOf(390);
    const { view, container } = await open(() => richAnalysis());
    const svg = container.querySelector('[data-flame] svg') as SVGElement;
    expect(Number(svg.getAttribute('height'))).toBeGreaterThan(480);
    // a bar that carries a name is at least 14 px tall
    for (const bar of container.querySelectorAll<SVGGElement>('[data-frame]:not([data-folded])')) {
      if ((bar.textContent ?? '').trim() === '') continue;
      expect(Number(bar.querySelector('rect')?.getAttribute('height'))).toBeGreaterThanOrEqual(14);
    }
    await view.unmount();
  });
});
