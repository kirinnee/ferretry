import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { OVERVIEW_REFRESH_MS } from '../../../app/features/analytics/overview-refresh.ts';
import type { LiveCost } from '../../../contract/index.ts';
import { rawResponse, rawRow } from './support/analytics-rows.ts';
import { openAllSections, openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { daemonConnection } from './support/shell.ts';

const clock = pageClock();
startClosed();

const MACHINE = { connection: daemonConnection({ daemonId: 'daemon-a' }), name: 'studio-mac' };
const START = Date.parse('2026-12-22T19:42:00Z');
const IDS = ['over-time', 'split-model', 'top-sessions'] as const;

interface Page {
  readonly view: Awaited<ReturnType<typeof mount>>;
  readonly reads: () => number;
  readonly costReads: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly answer: (next: {
    dollars?: number;
    fail?: boolean;
    cost?: LiveCost | 'fail';
    /** Ended helpers of a lead that has no row of its own in the answer. */
    helpersOf?: string;
    hold?: boolean;
    truncate?: boolean;
  }) => void;
  /** Lets the held reads answer. */
  readonly release: () => void;
}

const sessionsCost = (running: number, usdMicros: number): LiveCost =>
  ({
    sessions: Array.from({ length: running }, (_, index) => ({
      id: `f-${String(index)}`,
      name: 'x',
      lead: `f-${String(index)}`,
      login: null,
      state: 'working',
      status: 'read',
      windows: {},
      total: { usdMicros: usdMicros / running, calls: 3, unpricedCalls: 0 },
    })),
    coverage: { omitted: 0 },
  }) as never;

const open = async (startAt = START, firstCost?: 'fail'): Promise<Page> => {
  let elapsed = 0;
  let hold: Promise<void> | null = null;
  let release: () => void = () => undefined;
  let truncate = false;
  let dollars = 12;
  let fail = false;
  let cost: LiveCost | 'fail' = firstCost ?? sessionsCost(5, 12_400_000);
  let helpersOf: string | undefined;
  let reads = 0;
  let costReads = 0;
  const view = await mount(
    <AnalyticsOverviewPage
      machines={[MACHINE]}
      now={() => new Date(startAt + elapsed)}
      requestAnalytics={async (_daemon, query) => {
        reads += 1;
        if (hold !== null) await hold;
        if (fail) throw new Error('the machine did not answer');
        // A truncated month is read again one day at a time, as a busy machine's is.
        return rawResponse(
          [
            rawRow({ id: 'a', day: '2026-12-21', equivalentApiCostUsdMicros: dollars * 1_000_000 }),
            ...(helpersOf === undefined
              ? []
              : [rawRow({ id: 'h1', day: '2026-12-21', tree: helpersOf, parent: helpersOf, label: 'A helper name' })]),
          ],
          query,
          truncate && (query ?? '').includes('*'),
        );
      }}
      requestCost={async () => {
        costReads += 1;
        if (cost === 'fail') throw new Error('no cost');
        return cost;
      }}
    />,
  );
  const wait = async (ms: number) => {
    elapsed += ms;
    await clock.wait(ms);
  };
  await wait(100);
  return {
    view,
    reads: () => reads,
    costReads: () => costReads,
    wait,
    answer: next => {
      if (next.dollars !== undefined) dollars = next.dollars;
      if (next.fail !== undefined) fail = next.fail;
      if (next.cost !== undefined) cost = next.cost;
      if (next.helpersOf !== undefined) helpersOf = next.helpersOf;
      if (next.truncate !== undefined) truncate = next.truncate;
      if (next.hold === true && hold === null)
        hold = new Promise<void>(resolve => {
          release = resolve;
        });
    },
    release: () => {
      release();
      hold = null;
    },
  };
};
const q = (page: Page, selector: string): HTMLElement | null =>
  page.view.container.querySelector(selector) as HTMLElement | null;
const isOpen = (page: Page, id: string): boolean | undefined =>
  q(page, `[data-fold="${id}"]`)?.hasAttribute('data-open');
const withVisibility = async (state: 'hidden' | 'visible', run: () => Promise<void>): Promise<void> => {
  const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  try {
    await run();
  } finally {
    if (original) Object.defineProperty(document, 'visibilityState', original);
    else Reflect.deleteProperty(document, 'visibilityState');
  }
};
const asVisible = (state: 'hidden' | 'visible') =>
  interact(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  });
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('usage#0 Insights overview: sections that fold, and a page that keeps itself fresh', () => {
  it('starts every section closed with one line that answers it, and draws nothing below until it is opened', async () => {
    const page = await open();
    for (const id of IDS) {
      expect(isOpen(page, id)).toBe(false);
      expect(q(page, `[data-fold="${id}"] [data-fold-summary]`)?.textContent?.length).toBeGreaterThan(3);
    }
    expect(q(page, '[data-analytics-status]')?.textContent).toContain('Last 14 days');
    expect(q(page, '[data-analytics-split]')).toBeNull();
    expect(q(page, '[data-top-session]')).toBeNull();
    await page.view.unmount();
  });

  it('remembers what was opened, on this device', async () => {
    const page = await open();
    await openSection(page.view.container, 'split-model');
    expect(q(page, '[data-analytics-split="model"]')).not.toBeNull();
    await page.view.unmount();
    const again = await open();
    expect(isOpen(again, 'split-model')).toBe(true);
    expect(isOpen(again, 'over-time')).toBe(false);
    await again.view.unmount();
  });

  it('says it was updated, reads again on its rhythm, and never opens or closes a section by itself', async () => {
    const page = await open();
    expect(q(page, '[data-analytics-updated]')?.textContent).toMatch(/Updated \d{1,2}:\d{2} [AP]M/u);
    await openSection(page.view.container, 'top-sessions');
    const before = page.reads();
    page.answer({ dollars: 20 });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(page.reads()).toBeGreaterThan(before);
    expect(page.costReads()).toBeGreaterThan(1);
    expect(isOpen(page, 'top-sessions')).toBe(true);
    expect(isOpen(page, 'over-time')).toBe(false);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$20.00');
    await page.view.unmount();
  });

  it('names a lead that has no row from the running list the page already holds, never from its helper', async () => {
    const page = await open();
    const running = sessionsCost(1, 1_000_000);
    page.answer({
      helpersOf: 'lead-9',
      cost: {
        ...running,
        sessions: [{ ...running.sessions[0], id: 'lead-9', name: 'Release train', lead: 'lead-9' }],
      } as never,
    });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    await openSection(page.view.container, 'top-sessions');
    const line = q(page, '[data-top-session="lead-9"]');
    expect(line?.textContent).toContain('Release train');
    expect(line?.textContent).not.toContain('A helper name');
    expect(line?.textContent).toContain('its own cost is not counted here');
    await page.view.unmount();
  });

  it('keeps the old numbers when a read fails, and says since when they are old', async () => {
    const page = await open();
    await openAllSections(page.view.container);
    page.answer({ fail: true });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-updated]')?.textContent).toMatch(/Not updated since \d{1,2}:\d{2} [AP]M/u);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$12.00');
    expect(isOpen(page, 'over-time')).toBe(true);
    // The next good read clears the words.
    page.answer({ fail: false, dollars: 30 });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-updated]')?.textContent).toMatch(/^ · Updated/u);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$30.00');
    await page.view.unmount();
  });

  it('asks for nothing while the page is hidden, and reads at once when it is looked at again', async () => {
    const page = await open();
    await asVisible('hidden');
    const before = page.reads();
    const costs = page.costReads();
    await page.wait(OVERVIEW_REFRESH_MS * 3);
    expect(page.reads()).toBe(before);
    expect(page.costReads()).toBe(costs);
    await asVisible('visible');
    await page.wait(100);
    expect(page.reads()).toBeGreaterThan(before);
    await page.view.unmount();
  });

  it('a page that opens hidden reads nothing until it is seen', async () => {
    await withVisibility('hidden', async () => {
      const page = await open();
      expect(page.reads()).toBe(0);
      expect(page.costReads()).toBe(0);
      await asVisible('visible');
      await page.wait(100);
      expect(page.reads()).toBeGreaterThan(0);
      await page.view.unmount();
    });
  });

  it('puts what is running now on top, and says when it is not known, never 0', async () => {
    const page = await open();
    expect(q(page, '[data-analytics-running]')?.textContent).toBe(
      'Running now: 5 ferrets, ~$12.40 so far. They join the numbers below when they end.',
    );
    page.answer({ cost: 'fail' });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-running]')?.textContent).toContain('not known');
    expect(q(page, '[data-analytics-running]')?.textContent).not.toContain('$0');
    await page.view.unmount();
  });

  it('draws no running line while nothing has ever answered it, the line when one does, and "not known" when a later read fails', async () => {
    const page = await open(START, 'fail');
    // The first read fails: nothing was ever known here, so no empty "not known" stands over the numbers.
    expect(q(page, '[data-analytics-running]')).toBeNull();
    page.answer({ cost: sessionsCost(5, 12_400_000) });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-running]')?.textContent).toContain('Running now: 5 ferrets');
    page.answer({ cost: 'fail' });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-running]')?.textContent).toContain('not known');
    // A second failed read in a row: "ever answered" is remembered for the page, not taken from the last answer.
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-analytics-running]')?.textContent).toContain('not known');
    await page.view.unmount();
  });

  it('keeps a hidden section hidden through a refresh', async () => {
    const page = await open();
    await interact(() => (q(page, '[data-fold-show]') as HTMLElement).click());
    await interact(() => (q(page, '[data-fold-tick="split-model"]') as HTMLElement).click());
    expect(q(page, '[data-fold="split-model"]')).toBeNull();
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(q(page, '[data-fold="split-model"]')).toBeNull();
    expect(q(page, '[data-fold-show]')?.textContent).toBe('Show or hide, 1 hidden');
    await page.view.unmount();
  });

  it('keeps the old numbers on screen while a new read is out: nothing is cleared to make room', async () => {
    const page = await open();
    await openAllSections(page.view.container);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$12.00');
    page.answer({ hold: true, dollars: 30 });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    // The read is out and has not come back: the page still shows the old figure, the old line and every open section.
    expect(page.reads()).toBeGreaterThan(1);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$12.00');
    expect(q(page, '[data-analytics-overview]')?.textContent).not.toContain('Reading this period');
    expect(q(page, '[data-analytics-updated]')?.textContent).toMatch(/Updated/u);
    expect(isOpen(page, 'over-time')).toBe(true);
    page.release();
    await page.wait(100);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$30.00');
    await page.view.unmount();
  });

  it('hiding the page mid-read starts no further request, and coming back waits for that read instead of starting a second', async () => {
    const page = await open();
    page.answer({ hold: true, truncate: true });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    const inFlight = page.reads();
    // The first request of the read is out. The page is hidden, then looked at again, while it is still out.
    await asVisible('hidden');
    await asVisible('visible');
    // (A read that is out longer than a machine may take is a failure of its own: this stays well inside that.)
    await page.wait(5_000);
    expect(page.reads()).toBe(inFlight);
    // Hidden again, the held request answers: it was a truncated month, but the days that follow are never asked for.
    await asVisible('hidden');
    page.release();
    await page.wait(500);
    expect(page.reads()).toBe(inFlight);
    // Looked at again: what was dropped is read once more, from the start.
    await asVisible('visible');
    await page.wait(500);
    expect(page.reads()).toBeGreaterThan(inFlight);
    await page.view.unmount();
  });

  it('reads on through midnight with the page open, and never opens or closes a section', async () => {
    // Half a minute before midnight (UTC): the next read is for a period that ends on another day.
    const page = await open(Date.parse('2026-12-22T23:59:30Z'));
    await openSection(page.view.container, 'top-sessions');
    const before = page.reads();
    page.answer({ dollars: 44 });
    await page.wait(OVERVIEW_REFRESH_MS + 500);
    expect(page.reads()).toBeGreaterThan(before);
    expect(q(page, '[data-analytics-overview]')?.textContent).toContain('$44.00');
    expect(isOpen(page, 'top-sessions')).toBe(true);
    expect(isOpen(page, 'over-time')).toBe(false);
    await page.view.unmount();
  });

  it('keeps the Measure switch above the sections: it is there closed, and with Over time hidden', async () => {
    const page = await open();
    expect(q(page, '[data-analytics-measure] [data-segment="cost"]')).not.toBeNull();
    await interact(() => (q(page, '[data-fold-show]') as HTMLElement).click());
    await interact(() => (q(page, '[data-fold-tick="over-time"]') as HTMLElement).click());
    expect(q(page, '[data-fold="over-time"]')).toBeNull();
    await interact(() => (q(page, '[data-analytics-measure] [data-segment="tokens"]') as HTMLElement).click());
    await openSection(page.view.container, 'split-model');
    expect(q(page, '[data-fold="split-model"]')?.textContent).toContain('Tokens');
    await page.view.unmount();
  });

  it('draws its sections as h3 under the page title (an h2)', async () => {
    const page = await open();
    await openAllSections(page.view.container);
    const sections = [...page.view.container.querySelectorAll('[data-fold]')];
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(section.querySelector(':scope > h3'), section.getAttribute('data-fold') ?? '').not.toBeNull();
      expect(section.querySelector(':scope > h2')).toBeNull();
    }
  });

  it('is not a live region: only the state sentences speak, not every changed number', async () => {
    const page = await open();
    await openAllSections(page.view.container);
    // The chart's own readout of the bar a person points at speaks (it is theirs); nothing else does.
    const live = [...page.view.container.querySelectorAll('[aria-live]')].filter(
      each => !each.hasAttribute('data-chart-readout'),
    );
    expect(live).toEqual([]);
    await page.view.unmount();
  });
});
