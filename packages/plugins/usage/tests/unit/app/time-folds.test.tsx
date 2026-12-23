import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { forgetFoldStores } from '@ferretry/app/ui';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { timeHow } from '../../../app/features/time/time-preferences.ts';
import { fakeClient } from './support/client.ts';
import { openAllSections, openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';

const ROUTE = 'GET /v1/ferrets/:ferretId/time';
const clock = pageClock();
startClosed();
// these are tests of the chart in order (the cut marks, the ticks, the rows it lights); Added up is the first view of a new device
beforeEach(() => timeHow.write('order'));

const open = async (answer: () => unknown = () => timeAnalysis()) => {
  const client = fakeClient({ [ROUTE]: answer });
  const view = await mount(<TimePanel client={client} pollMs={1_000} subject={FERRET} />);
  await clock.wait(20);
  return { client, view };
};
const q = (view: { container: HTMLElement }, selector: string): HTMLElement | null =>
  view.container.querySelector(selector) as HTMLElement | null;
const click = (view: { container: HTMLElement }, selector: string) =>
  interact(() => (q(view, selector) as HTMLElement).click());
const isOpen = (view: { container: HTMLElement }, id: string): boolean | undefined =>
  q(view, `[data-fold="${id}"]`)?.hasAttribute('data-open');
/** A ferret that sat idle for a day and a half, with nothing recorded for another hour: both are in the timeline too. */
const sleepy = () =>
  timeAnalysis({}, [
    { kind: 'idle', waiting: true, minutes: 36 * 60 },
    { kind: 'none', waiting: true, minutes: 60 },
  ]);

describe('usage#0 Time: sections that fold', () => {
  it('starts every section closed with one line that answers it, the sentence over the page stays, and nothing below is drawn', async () => {
    const { client, view } = await open();
    expect(q(view, '[data-time-say]')?.textContent).toContain('went on builds, tests and CI');
    for (const id of ['where', 'timeline', 'waits']) {
      expect(isOpen(view, id)).toBe(false);
      expect(q(view, `[data-fold="${id}"] [data-fold-summary]`)?.textContent?.length).toBeGreaterThan(5);
    }
    expect(q(view, '[data-fold="where"] [data-fold-summary]')?.textContent).toMatch(/\d+%/u);
    expect(q(view, '[data-fold="waits"] [data-fold-summary]')?.textContent).toBe('Longest: Waiting for you, 38 min');
    expect(q(view, '[data-time-row]')).toBeNull();
    expect(q(view, '[data-tl-bar]')).toBeNull();
    expect(q(view, '[data-time-waits]')).toBeNull();
    // Only the whole read was made: a closed timeline asks for no finer one.
    await clock.wait(200);
    expect(client.calls.every(call => call.query?.from === undefined)).toBe(true);
    await view.unmount();
  });

  it('opens a section by its heading and remembers it on this device, for every ferret', async () => {
    const { view } = await open();
    await openSection(view.container, 'where');
    expect(q(view, '[data-time-row]')).not.toBeNull();
    expect(isOpen(view, 'timeline')).toBe(false);
    await view.unmount();
    // A new visit, another ferret: still open.
    forgetFoldStores();
    const again = await open();
    expect(isOpen(again.view, 'where')).toBe(true);
    expect(isOpen(again.view, 'timeline')).toBe(false);
    await again.view.unmount();
  });

  it('is not opened or closed by a live refresh, and a refresh brings new numbers into the open section', async () => {
    let answers = 0;
    const { view } = await open(() => {
      answers += 1;
      return timeAnalysis({ computedAt: new Date(Date.UTC(2026, 11, 20, 12, 0, answers)).toISOString() as never });
    });
    await openSection(view.container, 'waits');
    await clock.wait(3_500);
    expect(answers).toBeGreaterThan(2);
    expect(isOpen(view, 'waits')).toBe(true);
    expect(isOpen(view, 'where')).toBe(false);
    expect(isOpen(view, 'timeline')).toBe(false);
    await view.unmount();
  });

  it('takes a section off the page from the Show menu, keeps it off through a refresh, and brings it back', async () => {
    const { view } = await open();
    expect(q(view, '[data-fold-show]')?.textContent).toBe('Show or hide');
    await click(view, '[data-fold-show]');
    await click(view, '[data-fold-tick="timeline"]');
    expect(q(view, '[data-fold="timeline"]')).toBeNull();
    expect(q(view, '[data-fold-show]')?.textContent).toBe('Show or hide, 1 hidden');
    await clock.wait(2_500);
    expect(q(view, '[data-fold="timeline"]')).toBeNull();
    await click(view, '[data-fold-tick="timeline"]');
    expect(q(view, '[data-fold="timeline"]')).not.toBeNull();
    await view.unmount();
  });

  it('opens the Timeline first when a longest wait is tapped, and draws the chart', async () => {
    const { view } = await open();
    await openSection(view.container, 'waits');
    expect(isOpen(view, 'timeline')).toBe(false);
    await click(view, '[data-time-waits] button');
    await clock.wait(20);
    expect(isOpen(view, 'timeline')).toBe(true);
    expect(q(view, '[data-frame]')).not.toBeNull();
    await view.unmount();
  });

  it('opens the Timeline even when it was hidden', async () => {
    const { view } = await open();
    await openSection(view.container, 'waits');
    await click(view, '[data-fold-show]');
    await click(view, '[data-fold-tick="timeline"]');
    await click(view, '[data-time-waits] button');
    await clock.wait(20);
    expect(isOpen(view, 'timeline')).toBe(true);
    await view.unmount();
  });
});

describe('usage#0 Time: a chosen row, ticks and focus', () => {
  const dimmed = (view: { container: HTMLElement }) =>
    [...view.container.querySelectorAll('[data-frame]')].filter(bar => bar.hasAttribute('data-dim')).length;

  it('never leaves the timeline dimmed with no row to undo it: leaving the chosen kind out, or hiding the list, clears it', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    // the left-out idle and none stretches are cut out of the axis (a thin mark), not dimmed
    expect(view.container.querySelectorAll('.fy-fl-cut').length).toBeGreaterThan(0);
    const before = dimmed(view);
    await click(view, '[data-time-row="model"]');
    expect(dimmed(view)).toBeGreaterThan(before);
    // Leaving the chosen kind out: its row is gone, so the choice is gone too. Only the left-out kinds' own bars are dim.
    await click(view, '[data-time-kind="model"]');
    const modelBars = view.container.querySelectorAll('[data-frame]');
    expect([...modelBars].filter(bar => !bar.hasAttribute('data-dim')).length).toBeGreaterThan(0);
    await click(view, '[data-time-kind="model"]');
    expect(dimmed(view)).toBe(before);
    // Choose again, then close the section that holds the row: nothing is left dimmed by a row nobody can see.
    await click(view, '[data-time-row="model"]');
    expect(dimmed(view)).toBeGreaterThan(before);
    await click(view, '[data-fold="where"] [data-fold-toggle]');
    expect(q(view, '[data-time-row]')).toBeNull();
    expect(dimmed(view)).toBe(before);
    await view.unmount();
  });

  it('keeps the keyboard on the tick that was pressed, though its row moves to the end of the list', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    await click(view, '[data-time-kind="idle"]');
    expect(document.activeElement?.getAttribute('data-time-kind')).toBe('idle');
    await click(view, '[data-time-kind="model"]');
    expect(document.activeElement?.getAttribute('data-time-kind')).toBe('model');
    expect(q(view, '[data-left-out="model"]')).not.toBeNull();
    await view.unmount();
  });

  it('puts the keyboard on the sentence over the page when "Count them" takes its own line away', async () => {
    const { view } = await open(sleepy);
    await click(view, '[data-time-not-counted] button');
    expect(q(view, '[data-time-not-counted]')).toBeNull();
    expect(document.activeElement).toBe(q(view, '[data-time-say]'));
    await view.unmount();
  });

  it('has a tick for every kind in Cool too, so a kind can be left out there as well as put back', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    await click(view, '[data-segment="cool"]');
    const ticks = [...view.container.querySelectorAll('[data-time-ticks] [data-time-kind]')] as HTMLInputElement[];
    expect(ticks.map(each => each.checked)).toEqual([true, true, true, true, true, false, false]);
    await click(view, '[data-time-ticks] [data-time-kind="model"]');
    expect(q(view, '[data-left-out="model"]')).not.toBeNull();
    expect(q(view, '[data-time-not-counted]')?.textContent).toContain('model thinking');
    await click(view, '[data-time-ticks] [data-time-kind="idle"]');
    expect(q(view, '[data-time-not-counted]')?.textContent).not.toContain('idle');
    await click(view, '[data-segment="practical"]');
    await view.unmount();
  });
});

describe('usage#0 Time: kinds of time left out', () => {
  it('leaves idle and nothing recorded out at the start, says so in one line, and shares what is counted', async () => {
    const { view } = await open(sleepy);
    expect((q(view, '[data-time-not-counted]')?.textContent ?? '').replaceAll('\u00a0', ' ')).toContain(
      'Not counted: idle 36 h, nothing recorded 1 h.',
    );
    expect(q(view, '[data-time-say]')?.textContent).not.toContain('idle');
    await openAllSections(view.container);
    expect(q(view, '[data-time-row="idle"]')).toBeNull();
    expect(q(view, '[data-time-row="none"]')).toBeNull();
    const shares = [...view.container.querySelectorAll('[data-time-row] .tm-p')].map(each =>
      Number.parseInt(each.textContent ?? '', 10),
    );
    expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100);
    await view.unmount();
  });

  it('is ONE list: the tick is in the row, and a kind left out sits at the end, dimmed, with its time and no share', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    expect(q(view, '[data-time-kinds]')).toBeNull();
    const ticks = [...view.container.querySelectorAll('[data-time-where] [data-time-kind]')] as HTMLInputElement[];
    expect(ticks.map(each => each.checked)).toEqual([true, true, true, true, true, false, false]);
    const items = [...view.container.querySelectorAll('[data-time-where] > li')];
    expect(items.at(-2)?.getAttribute('data-left-out')).toBe('idle');
    expect(items.at(-1)?.getAttribute('data-left-out')).toBe('none');
    const idle = q(view, '[data-left-out="idle"]') as HTMLElement;
    expect(idle.textContent).toContain('36 h');
    expect(idle.querySelector('.tm-p')?.textContent).toBe('');
    // The wide grid has a track cell before the amount: a left-out row holds an empty, hidden one, so no bar is drawn.
    expect(idle.querySelector('.tm-track')?.children.length).toBe(0);
    expect(idle.querySelector('.tm-track')?.getAttribute('style')).toContain('hidden');
    await view.unmount();
  });

  it('draws idle and nothing recorded hollow (an outline), and the others filled', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    expect(q(view, '[data-left-out="idle"] .tm-sw')?.hasAttribute('data-hollow')).toBe(true);
    expect(q(view, '[data-left-out="none"] .tm-sw')?.hasAttribute('data-hollow')).toBe(true);
    expect(q(view, '[data-time-row="model"] .tm-sw')?.hasAttribute('data-hollow')).toBe(false);
    await click(view, '[data-time-kind="idle"]');
    expect(q(view, '[data-time-row="idle"] .tm-fill')?.hasAttribute('data-hollow')).toBe(true);
    await view.unmount();
  });

  it('says what is counted on the closed Timeline, in the same words as the sentence over the page', async () => {
    const { view } = await open(sleepy);
    expect(q(view, '[data-fold="timeline"] [data-fold-summary]')?.textContent).toMatch(
      /^2 h 5 min counted, 14 stretches$/u,
    );
    await view.unmount();
  });

  it('cuts a left-out kind out of the timeline, leaves a thin mark, and says how much', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    const frames = [...view.container.querySelectorAll('[data-frame]')];
    expect(frames.some(bar => (bar.getAttribute('aria-label') ?? '').startsWith('Idle'))).toBe(false);
    expect(frames.length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('.fy-fl-cut').length).toBeGreaterThan(0);
    expect(q(view, '[data-flame-left-out]')?.textContent).toContain('Left out:');
    await view.unmount();
  });

  it('counts a kind again from its tick, and all of them from the line "Count them"', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    await click(view, '[data-time-kind="idle"]');
    expect(q(view, '[data-time-row="idle"]')).not.toBeNull();
    expect((q(view, '[data-time-not-counted]')?.textContent ?? '').replaceAll('\u00a0', ' ')).toContain(
      'nothing recorded 1 h',
    );
    expect(q(view, '[data-time-not-counted]')?.textContent).not.toContain('idle');
    await click(view, '[data-time-not-counted] button');
    expect(q(view, '[data-time-not-counted]')).toBeNull();
    expect(q(view, '[data-time-row="none"]')).not.toBeNull();
    await view.unmount();
  });

  it('says a failed command at the end of the plain closed line: a failed command is a normal day, not a problem', async () => {
    const { view } = await open();
    const line = q(view, '[data-fold="where"] [data-fold-summary]');
    expect(line?.getAttribute('data-tone')).toBeNull();
    expect(line?.textContent).not.toContain('Problem');
    expect(line?.textContent).toMatch(/, 1 failed$/u);
    await view.unmount();
  });

  it('says the ring in Cool is what is COUNTED when a kind is left out, and "in all" when none is', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    await click(view, '[data-segment="cool"]');
    expect(q(view, '[data-donut-centre]')?.textContent).toContain('counted');
    expect(q(view, '[data-donut-centre]')?.textContent).not.toContain('in all');
    expect(q(view, '[data-donut-total]')?.textContent).toContain('counted');
    await click(view, '[data-time-ticks] [data-time-kind="idle"]');
    await click(view, '[data-time-ticks] [data-time-kind="none"]');
    expect(q(view, '[data-donut-centre]')?.textContent).toContain('in all');
    expect(q(view, '[data-donut-centre]')?.textContent).not.toContain('counted');
    await click(view, '[data-segment="practical"]');
    await view.unmount();
  });

  it('keeps the amounts of a left-out row in the amount column, in the list and in the tick list of Cool', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    // The wide grid has a track cell before the amount: a left-out row holds an empty one in the same place, so amounts line up.
    const count = (element: Element | null): number | undefined => element?.children.length;
    expect(count(q(view, '[data-left-out="idle"] .tm-row'))).toBe(count(q(view, '[data-time-row="model"]')));
    await click(view, '[data-segment="cool"]');
    const first = q(view, '[data-time-ticks] li .tm-row');
    const out = q(view, '[data-time-ticks] [data-left-out] .tm-row');
    expect(out?.children.length).toBe(first?.children.length);
    await click(view, '[data-segment="practical"]');
    await view.unmount();
  });

  it('does not tell a failed build as a failure of cost: the cost view has no "failed" in its closed line or a background sentence', async () => {
    const { view } = await open();
    await click(view, '[data-segment="cost"]');
    expect(q(view, '[data-fold="where"] [data-fold-summary]')?.textContent).not.toContain('failed');
    await openAllSections(view.container);
    expect(q(view, '[data-time-background-failed]')).toBeNull();
    await click(view, '[data-segment="time"]');
    await view.unmount();
  });
});
