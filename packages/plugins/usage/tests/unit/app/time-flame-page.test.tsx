import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
import { fakeClient } from './support/client.ts';
import { openAllSections, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { richPack } from './support/time-rich.ts';

/**
 * THE FLAME CHART THROUGH ITS PAGE: the Time panel with a client that answers like the daemon (the exact sum only when asked for,
 * the spans that touch a window uncut), the way a person meets it. Each test is of something the chart got wrong on the page.
 */
const clock = pageClock();
startClosed();
const TIME = 'GET /v1/ferrets/:ferretId/time';
const PACK = 'GET /v1/ferrets/:ferretId/time/pack';

let realRect: typeof Element.prototype.getBoundingClientRect;
const widthOf = (px: number): void => {
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: px, bottom: 100, width: px, height: 100, toJSON: () => ({}) };
  };
};
beforeEach(() => {
  realRect = Element.prototype.getBoundingClientRect;
  timeHow.write('added');
  packHow.write('added');
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = realRect;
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

describe('the flame chart on its page: what is a floor and what is exact', () => {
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
