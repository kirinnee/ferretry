import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { forgetFoldStores } from '@ferretry/app/ui';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient } from './support/client.ts';
import { openAllSections, openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';

const ROUTE = 'GET /v1/ferrets/:ferretId/time';
const HOUR = 3_600_000;
const clock = pageClock();
startClosed();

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
/** A ferret that sat idle for a day and a half, with nothing recorded for another hour. */
const sleepy = () => {
  const base = timeAnalysis();
  return timeAnalysis({
    totals: [{ kind: 'idle', waiting: true, ms: 36 * HOUR }, { kind: 'none', waiting: true, ms: HOUR }, ...base.totals],
  });
};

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
    expect(q(view, '[data-fold-show]')?.textContent).toBe('Show');
    await click(view, '[data-fold-show]');
    await click(view, '[data-fold-tick="timeline"]');
    expect(q(view, '[data-fold="timeline"]')).toBeNull();
    expect(q(view, '[data-fold-show]')?.textContent).toBe('Show, 1 hidden');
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
    expect(q(view, '[data-tl-bar]')).not.toBeNull();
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

describe('usage#0 Time: kinds of time left out', () => {
  it('leaves idle and nothing recorded out at the start, says so in one line, and shares what is counted', async () => {
    const { view } = await open(sleepy);
    expect(q(view, '[data-time-not-counted]')?.textContent).toContain('Not counted: idle 36 h, nothing recorded 1 h.');
    expect(q(view, '[data-time-say]')?.textContent).not.toContain('idle');
    await openAllSections(view.container);
    expect(q(view, '[data-time-row="idle"]')).toBeNull();
    expect(q(view, '[data-time-row="none"]')).toBeNull();
    const shares = [...view.container.querySelectorAll('.tm-p')].map(each =>
      Number.parseInt(each.textContent ?? '', 10),
    );
    expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100);
    await view.unmount();
  });

  it('draws a left-out kind dimmed on the timeline', async () => {
    const analysis = sleepy();
    const { view } = await open(() => ({
      ...analysis,
      main: [{ kind: 'idle', waiting: true, from: 0, to: 60_000 }, ...analysis.main.slice(1)],
    }));
    await openAllSections(view.container);
    const bars = [...view.container.querySelectorAll('[data-tl-bar]')];
    expect(bars.some(bar => bar.hasAttribute('data-dim'))).toBe(true);
    expect(bars.some(bar => !bar.hasAttribute('data-dim'))).toBe(true);
    await view.unmount();
  });

  it('counts a kind again from its tick, and all of them from the line "Count them"', async () => {
    const { view } = await open(sleepy);
    await openAllSections(view.container);
    await click(view, '[data-time-kind="idle"]');
    expect(q(view, '[data-time-row="idle"]')).not.toBeNull();
    expect(q(view, '[data-time-not-counted]')?.textContent).toContain('nothing recorded 1 h');
    expect(q(view, '[data-time-not-counted]')?.textContent).not.toContain('idle');
    await click(view, '[data-time-not-counted] button');
    expect(q(view, '[data-time-not-counted]')).toBeNull();
    expect(q(view, '[data-time-row="none"]')).not.toBeNull();
    await view.unmount();
  });

  it('says a failed command in words on the closed line, in the problem colour', async () => {
    const { view } = await open();
    const line = q(view, '[data-fold="where"] [data-fold-summary]');
    expect(line?.getAttribute('data-tone')).toBe('problem');
    expect(line?.textContent).toContain('Problem:');
    expect(line?.textContent).toContain('1 failed');
    await view.unmount();
  });
});
