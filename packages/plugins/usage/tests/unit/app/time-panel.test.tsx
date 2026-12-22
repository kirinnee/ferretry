import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import type { TimeAnalysis } from '../../../contract/index.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { fakeClient, type RecordedCall, refusingClient } from './support/client.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { pageClock } from './support/page-clock.ts';
import { openAllSections, startClosed } from './support/folds.ts';

import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
const ROUTE = 'GET /v1/ferrets/:ferretId/time';
const text = (container: HTMLElement): string => container.textContent ?? '';
// The page's timers run on a hand-moved clock: a debounce or a settle costs no real time.
const clock = pageClock();
// Added up is the first view; these tests are of the other one, so each starts from "in order" and "lanes".
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});
const pause = (ms: number) => clock.wait(ms);
startClosed();

const open = async (answer: (call: RecordedCall) => unknown) => {
  const client = fakeClient({ [ROUTE]: answer });
  const view = await mount(<TimePanel client={client} subject={FERRET} />);
  await pause(20);
  // Every section starts closed: a person opens them with the page's "Open all".
  await openAllSections(view.container);
  return { client, view };
};
const click = (container: HTMLElement, selector: string) =>
  interact(() => (container.querySelector(selector) as HTMLElement).click());

describe('usage#0 Time page (ferret.side)', () => {
  it('says the headline, where it went, the timeline and the longest waits, with the bars in words', async () => {
    const { view } = await open(() => timeAnalysis());
    const shown = text(view.container);
    expect(shown).toContain('57 min of 2 h 5 min went on builds, tests and CI.');
    expect(shown).toContain('The model itself worked for 28 min.');
    for (const part of ['Where it went', 'Timeline', 'Longest waits', 'Waiting for CI', 'Builds and tests here'])
      expect(shown.toLowerCase()).toContain(part.toLowerCase());
    expect(view.container.querySelectorAll('[data-time-row]')).toHaveLength(5);
    // the flame chart: every frame says what it is, so it reads the same as a list
    const frames = [...view.container.querySelectorAll('[data-frame]')].map(
      frame => frame.getAttribute('aria-label') ?? '',
    );
    expect(frames.some(label => label.startsWith('Turn 1 · total'))).toBe(true);
    expect(frames.some(label => label.startsWith('Tests (bun)') && label.includes('1 failed'))).toBe(true);
    expect(frames.some(label => label.startsWith('Read time.ts'))).toBe(true);
    expect(view.container.querySelector('[data-flame-background]')?.textContent).toContain('not in the totals');
    // idle and nothing recorded start left out, and the page says so
    expect(view.container.querySelector('[data-flame-filter-button]')?.textContent).toBe('Filter, 2 left out');
    expect(view.container.querySelector('[data-flame-filters]')).toBeNull();
    // A wait's detail line is its time alone when its title already names its kind.
    expect(view.container.querySelector('[data-time-waits] small')?.textContent).toBe('9:11 AM');
    await view.unmount();
  });

  it('leaves a left-out kind out of Longest waits, and says so', async () => {
    const { view } = await open(() => timeAnalysis());
    const listed = (): string[] =>
      [...view.container.querySelectorAll('[data-time-waits] li')].map(li => li.textContent ?? '');
    const line = () => view.container.querySelector('[data-time-waits-left-out]')?.textContent;
    const waits = timeAnalysis().longestWaits;
    const out = waits.filter(span => span.kind === 'idle' || span.kind === 'none').length;
    const all = view.container.querySelector('[data-time-waits-all-left-out]')?.textContent;
    if (out === waits.length) expect(all).toContain('the filter leaves those out');
    else if (out > 0) {
      expect(all).toBeUndefined();
      expect(line()).toContain('left out in the filter');
      expect(listed().some(each => each.includes('Idle until you wrote'))).toBe(false);
    } else expect(line()).toBeUndefined();
    await view.unmount();
  });

  it('dims every other bar when a row is tapped, and brings them back when it is tapped again', async () => {
    const { view } = await open(() => timeAnalysis());
    await click(view.container, '[data-time-row="ci"]');
    const dim = [...view.container.querySelectorAll('[data-frame]')].filter(frame => frame.hasAttribute('data-dim'));
    const lit = [...view.container.querySelectorAll('[data-frame]')].filter(frame => !frame.hasAttribute('data-dim'));
    expect(lit.length).toBeGreaterThan(0);
    // a turn holds every kind, so it stays lit; everything else lit is waiting for CI
    expect(
      lit.every(frame => {
        const label = frame.getAttribute('aria-label') ?? '';
        return label.startsWith('Turn ') || label.includes('Waiting for CI') || label.startsWith('gh');
      }),
    ).toBe(true);
    expect(dim.length).toBeGreaterThan(5);
    await click(view.container, '[data-time-row="ci"]');
    expect(view.container.querySelectorAll('[data-dim]')).toHaveLength(0);
    await view.unmount();
  });

  it('reads the narrower window from the daemon after a zoom, and keeps the old picture until the answer comes', async () => {
    const whole = timeAnalysis();
    const finer: TimeAnalysis = {
      ...whole,
      window: { from: 0, to: whole.wallMs },
      main: [
        { kind: 'command', waiting: false, from: 0, to: 2_000, tool: 'Read', target: 'finer.ts' },
        ...whole.main.slice(1),
      ],
    };
    let held: ((value: unknown) => void) | undefined;
    const { client, view } = await open(call => {
      if (call.query?.from === undefined) return whole;
      return new Promise(resolve => (held = resolve));
    });
    // one whole read (opening every section also asks once for the exact sum, which the Sankey draws)
    expect(client.calls.filter(call => call.query?.breakdown === undefined)).toHaveLength(1);
    await click(view.container, '[data-time-waits] button');
    await pause(450);
    const asked = client.calls.at(-1)?.query;
    expect(Number(asked?.from)).toBeGreaterThanOrEqual(0);
    expect(Number(asked?.to)).toBeLessThan(whole.wallMs);
    // The question is out and unanswered: the whole picture is still drawn.
    expect(view.container.querySelectorAll('[data-frame]').length).toBeGreaterThan(5);
    const narrow = { ...finer, window: { from: Number(asked?.from), to: Number(asked?.to) } };
    await interact(() => held?.(narrow));
    await pause(20);
    expect(
      [...view.container.querySelectorAll('[data-frame]')].some(frame =>
        frame.getAttribute('aria-label')?.startsWith('Read finer.ts'),
      ),
    ).toBe(true);
    await view.unmount();
  });

  it('switches to Token cost: the total, the turns and what long waits cost, then the dearest turns', async () => {
    const { view } = await open(() => timeAnalysis());
    await click(view.container, '[data-segment="cost"]');
    await openAllSections(view.container);
    const shown = text(view.container);
    expect(shown).toContain('$3.35 in 4 turns. $0.68 of it was paid because of long waits.');
    expect(shown).toContain('Cache rebuilt after a long wait');
    expect(shown).toContain('Dearest turns');
    const first = view.container.querySelector('[data-time-turns] li')?.textContent ?? '';
    expect(first).toContain('Turn 4');
    expect(first).toContain('$1.08');
    expect(view.container.querySelector('[data-tl-lane="parts"]')).not.toBeNull();
    await view.unmount();
  });

  it('adds Cool: the ring beside the same figures', async () => {
    const { view } = await open(() => timeAnalysis());
    try {
      await click(view.container, '[data-segment="cool"]');
      expect(view.container.querySelector('[data-donut]')).not.toBeNull();
      expect(text(view.container)).toContain('Waiting for CI');
      await click(view.container, '[data-donut-row="ci"]');
      expect(view.container.querySelectorAll('[data-dim]').length).toBeGreaterThan(5);
    } finally {
      await click(view.container, '[data-segment="practical"]');
      await view.unmount();
    }
  });

  it('keeps the last good page when a later read fails, and says since when; the error page is for a ferret never read', async () => {
    let calls = 0;
    const client = fakeClient({
      [ROUTE]: () => {
        calls += 1;
        if (calls > 1) throw new DaemonCallError(500, 'broken', 'the daemon could not read it');
        return timeAnalysis();
      },
    });
    const view = await mount(<TimePanel client={client} pollMs={30} subject={FERRET} />);
    await pause(150);
    expect(calls).toBeGreaterThan(1);
    expect(text(view.container)).toContain('went on builds');
    expect(view.container.querySelector('[data-time-stale]')?.textContent).toMatch(
      /^Not updated since \d{1,2}:\d{2} [AP]M$/,
    );
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  it('says a cut price at the cost only and a cut turn list at the list, never that the time is missing', async () => {
    const base = timeAnalysis();
    const costCut = await open(() => ({
      ...base,
      status: 'partial',
      cut: ['cost'],
      note: 'The cost covers only part of the transcript.',
    }));
    expect(text(costCut.view.container)).not.toContain('were read. The rest is not counted yet');
    expect(costCut.view.container.querySelector('[data-flame-axis]')?.textContent).toContain('All of it');
    await click(costCut.view.container, '[data-segment="cost"]');
    expect(text(costCut.view.container)).toContain('This price covers only part of the ferret');
    await costCut.view.unmount();

    const turnsCut = await open(() => ({ ...base, status: 'partial', cut: ['turns'], turnsTotal: 300 }));
    expect(text(turnsCut.view.container)).not.toContain('were read. The rest is not counted yet');
    await click(turnsCut.view.container, '[data-segment="cost"]');
    await openAllSections(turnsCut.view.container);
    expect(text(turnsCut.view.container)).toContain('From the newest 4 turns.');
    await turnsCut.view.unmount();
  });

  it('says the dearest turns come from the newest ones when the daemon cut the list', async () => {
    const base = timeAnalysis();
    const { view } = await open(() => ({ ...base, cut: ['turns'], turnsTotal: 300 }));
    await click(view.container, '[data-segment="cost"]');
    await openAllSections(view.container);
    expect(text(view.container)).toContain('From the newest 4 turns.');
    await view.unmount();
  });

  it('has a sentence for every state: reading, partial, unreadable, no events yet and refused', async () => {
    const reading = await mount(
      <TimePanel client={fakeClient({ [ROUTE]: () => new Promise(() => undefined) })} subject={FERRET} />,
    );
    expect(text(reading.container)).toContain('Reading the transcript…');
    await reading.unmount();

    const partial = await open(() => timeAnalysis({ status: 'partial', cut: ['time'], note: 'stopped after 20 s' }));
    expect(text(partial.view.container)).toContain('Only the first 2 h 5 min were read. The rest is not counted yet.');
    expect(text(partial.view.container)).toContain('stopped after 20 s');
    expect(text(partial.view.container)).toContain('went on builds');
    // The range does not claim to be all of it.
    expect(partial.view.container.querySelector('[data-flame-axis]')?.textContent).toContain('Read so far: 9:00 AM');
    expect(partial.view.container.querySelector('[data-flame-axis]')?.textContent).not.toContain('All of it');
    await partial.view.unmount();

    const unreadable = await open(() =>
      timeAnalysis({ status: 'unreadable', note: 'this harness keeps no transcript' }),
    );
    expect(text(unreadable.view.container)).toContain(
      'Time cannot be read for this ferret: this harness keeps no transcript',
    );
    expect(unreadable.view.container.querySelector('[data-timeline]')).toBeNull();
    await unreadable.view.unmount();

    const empty = await open(() =>
      timeAnalysis({
        startedAt: null,
        wallMs: 0,
        main: [],
        beside: [],
        besideTotal: 0,
        totals: [],
        longestWaits: [],
        window: { from: 0, to: 0 },
      }),
    );
    expect(text(empty.view.container)).toContain('No events yet');
    await empty.view.unmount();

    const refused = await mount(
      <TimePanel client={refusingClient(403, 'forbidden', 'This device may not read time.')} subject={FERRET} />,
    );
    await pause(20);
    expect(text(refused.container)).toContain('This device may not read time.');
    expect(refused.container.querySelector('[role="alert"] button')?.textContent).toBe('Try again');
    await refused.unmount();

    const busy = await mount(
      <TimePanel client={refusingClient(409, 'time_busy', 'time read in progress')} subject={FERRET} />,
    );
    await pause(20);
    expect(text(busy.container)).toContain('The machine is busy reading another ferret. Try again in a moment.');
    expect(text(busy.container)).not.toContain('could not be read');
    await busy.unmount();

    // A refusal whose body carried no code is still a sentence, never a throw in the page.
    const codeless = await mount(
      <TimePanel
        client={refusingClient(502, undefined as unknown as string, 'The daemon could not answer.')}
        subject={FERRET}
      />,
    );
    await pause(20);
    expect(text(codeless.container)).toContain('The daemon could not answer.');
    await codeless.unmount();
  });
});
