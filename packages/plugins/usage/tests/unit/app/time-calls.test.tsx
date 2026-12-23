import { beforeEach, describe, expect, it } from 'bun:test';
import { forgetFoldStores } from '@ferretry/app/ui';
import { interact, mount } from '@ferretry/app/testing';
import {
  callCells,
  callNotes,
  callTime,
  callsHeadline,
  heaviestList,
  toolCells,
  toolName,
} from '../../../app/features/time/calls-model.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient, refusingClient } from './support/client.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import type { CallRow } from '../../../contract/index.ts';
import { pageClock } from './support/page-clock.ts';
import { openAllSections, startClosed } from './support/folds.ts';
import { RUNS, TREE, timeCalls } from './support/time-calls.ts';

import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
const clock = pageClock();
startClosed();
// Added up is the first view; these tests are of the other one, so each starts from "in order" and "lanes".
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});
const pause = (ms: number) => clock.wait(ms);
const choose = async (container: HTMLElement, word: string) =>
  interact(() =>
    (
      [...container.querySelectorAll('[role="radio"], button')].find(each => each.textContent === word) as HTMLElement
    ).click(),
  );
const nbsp = (text: string | null | undefined) => (text ?? '').replaceAll('\u00a0', ' ');
const opened = async (calls: unknown, extra: Record<string, unknown> = {}) => {
  const client = fakeClient({
    // each read is a new one: the zoom waits for a read made AFTER the tap
    'GET /v1/ferrets/:ferretId/time': () => timeAnalysis({ computedAt: new Date(Date.now()).toISOString() as never }),
    'GET /v1/ferrets/:ferretId/time/calls': () => calls,
    ...extra,
  });
  const view = await mount(<TimePanel client={client} subject={FERRET} />);
  await pause(20);
  await choose(view.container, 'Calls');
  await pause(20);
  await openAllSections(view.container);
  return { client, view };
};

describe('usage#0 Time: the calls', () => {
  it('says the slowest call, lists biggest first, and the table adds up the same runs', () => {
    const calls = timeCalls();
    expect(nbsp(callsHeadline(calls))).toBe('The slowest call took 12 min: a test run.');
    expect(nbsp(callsHeadline(timeCalls({ status: 'partial' })))).toBe(
      'Read so far: the slowest call took 12 min: a test run.',
    );
    expect(calls.tools.map(tool => tool.tool)).toEqual(['Bash', 'mcp__tracker__issue_read', 'Read']);
    const bash = calls.tools.find(tool => tool.tool === 'Bash');
    expect(bash?.totalMs).toBe(calls.slowest.filter(row => row.tool === 'Bash').reduce((sum, row) => sum + row.ms, 0));
  });

  it('heaviest is biggest first by CPU, or by memory, and every cell has a number or a word, never a blank', () => {
    const calls = timeCalls();
    expect(heaviestList(calls, 'cpu').map(row => row.group)).toEqual(['test', 'typecheck']);
    expect(heaviestList(calls, 'memory').map(row => row.group)).toEqual(['typecheck', 'test']);
    const by = (group: string) => calls.slowest.find(row => row.group === group) as CallRow;
    expect(callCells(by('test'))).toEqual({ cpu: 'at least 40 min', memory: 'at least 1.2 GB' });
    expect(callCells(by('build'))).toEqual({ cpu: 'shared', memory: 'shared' });
    expect(callCells(by('mcp')).cpu).toBe('–');
    const none = { how: 'none', cpuMs: null, peakBytes: null, why: 'short' } as const;
    expect(callCells({ ...by('build'), reading: none }).cpu).toBe('too short');
    expect(callCells({ ...by('build'), reading: null }).cpu).toBe('not measured');
    const bash = calls.tools.find(row => row.tool === 'Bash') as never as Parameters<typeof toolCells>[0];
    expect(toolCells(bash).cpu).toBe('at least 49 min');
    expect(toolCells({ ...bash, cpuMs: null, peakBytes: null }).cpu).toBe('not measured');
    expect(toolName('mcp__tracker__issue_read')).toBe('tracker: issue_read');
  });

  it('the notes name only what the page shows', () => {
    const words = (calls: ReturnType<typeof timeCalls>) => callNotes(calls).join(' ');
    // numbers, a shared cell and a call that runs no command are all on the page
    expect(words(timeCalls())).toContain('CPU time adds up all cores');
    expect(words(timeCalls())).toContain('Shared: other work ran beside it, so its own use cannot be told.');
    expect(words(timeCalls())).toContain('Only commands have CPU and memory.');
    // a page of commands that were all measured says nothing about the others
    const measured = timeCalls(
      {},
      RUNS.filter(run => run.reading?.how === 'seen'),
    );
    expect(words(measured)).not.toMatch(/Shared|too short|Only commands/u);
    expect(callNotes(timeCalls({ meter: { state: 'off', why: 'No readings right now.' } }))).toEqual([
      'No readings right now.',
    ]);
  });

  it('a call under a second says so, never 0 s', () => {
    expect([callTime(0), callTime(400), callTime(999), callTime(1_000)]).toEqual([
      'under 1 s',
      'under 1 s',
      'under 1 s',
      '1 s',
    ]);
  });

  it('shows the hint, the lists and the table, no switch, and a tap goes back to the timeline zoomed to the call', async () => {
    const { client, view } = await opened(timeCalls());
    expect(view.container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Calls');
    expect(nbsp(view.container.querySelector('[data-time-say]')?.textContent)).toBe(
      'The slowest call took 12 min: a test run.',
    );
    expect(view.container.textContent).toContain('Tap a call to see it on the timeline.');
    expect(view.container.textContent).toContain('Waits for CI, sleep or other ferrets are under This ferret.');
    expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(view.container.querySelectorAll('[data-calls-list="slowest"] tbody tr')).toHaveLength(6);
    expect(view.container.querySelectorAll('[data-calls-tools] tbody tr')).toHaveLength(3);
    await interact(() => (view.container.querySelector('[data-calls-list="slowest"] button') as HTMLElement).click());
    await pause(500);
    const zoom = client.calls.find(call => call.route.endsWith('/time') && call.query?.from !== undefined);
    expect(Number(zoom?.query?.from)).toBeLessThanOrEqual(600_000);
    expect(Number(zoom?.query?.to)).toBeGreaterThanOrEqual(600_000 + 12 * 60_000);
    await view.unmount();
  });

  it('a call tapped in Calls goes to its bar when the device shows Added up: the page switches to In order and zooms to it', async () => {
    timeHow.write('added');
    const { view } = await opened(timeCalls());
    await interact(() => (view.container.querySelector('[data-calls-list="slowest"] button') as HTMLElement).click());
    await pause(1_000);
    expect(view.container.querySelector('[data-segment="order"]')?.getAttribute('aria-checked')).toBe('true');
    // the zoom followed the tap: the way back is there and the range says so
    expect(view.container.querySelector('[data-flame-axis]')?.textContent).toMatch(/^Zoomed in/);
    await view.unmount();
  });

  it('a tapped call opens the Timeline first, even when the Timeline was hidden and the page was never opened', async () => {
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/time': () => timeAnalysis({ computedAt: new Date(Date.now()).toISOString() as never }),
      'GET /v1/ferrets/:ferretId/time/calls': () => timeCalls(),
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    const q = (selector: string) => view.container.querySelector(selector) as HTMLElement | null;
    // Hide the Timeline from the Show or hide menu, then go to Calls: nothing of Time is open.
    await interact(() => (q('[data-fold-show]') as HTMLElement).click());
    await interact(() => (q('[data-fold-tick="timeline"]') as HTMLElement).click());
    expect(q('[data-fold="timeline"]')).toBeNull();
    await choose(view.container, 'Calls');
    await pause(20);
    await openAllSections(view.container);
    await interact(() => (q('[data-calls-list="slowest"] button') as HTMLElement).click());
    await pause(500);
    expect(q('[data-fold="timeline"]')?.hasAttribute('data-open')).toBe(true);
    expect(q('[data-frame]')).not.toBeNull();
    await view.unmount();
  });

  it('a daemon with no meter has no CPU or memory column and says why once; no calls is one sentence and nothing else', async () => {
    const why = 'This daemon has no call meter (it measures on Linux only), so CPU and memory are not measured here.';
    const off = timeCalls({ meter: { state: 'off', why }, heaviest: [] });
    const first = await opened({ ...off, slowest: off.slowest.map(row => ({ ...row, reading: null })) });
    expect(first.view.container.querySelector('[data-calls-notes]')?.textContent).toContain(why);
    expect(first.view.container.querySelector('[data-label="CPU"]')).toBeNull();
    expect(first.view.container.querySelector('[data-calls-list="heaviest"]')).toBeNull();
    await first.view.unmount();
    const waiting = await opened(timeCalls({ waited: 3 }, []));
    expect(waiting.view.container.querySelector('[data-time-state]')?.textContent).toBe('Only waiting so far.');
    await waiting.view.unmount();
    const empty = await opened(timeCalls({}, []));
    expect(empty.view.container.querySelector('[data-time-state]')?.textContent).toBe(
      'No calls yet. They show up here as the ferret works.',
    );
    expect(empty.view.container.querySelector('h2')).toBeNull();
    await empty.view.unmount();
  });

  it('a refused read says so and offers another try', async () => {
    const view = await mount(
      <TimePanel
        client={{
          call: (async (route: string) => {
            if (route.endsWith('/calls')) return await refusingClient(403, 'forbidden', 'no').call(route as never);
            return timeAnalysis();
          }) as never,
        }}
        subject={FERRET}
      />,
    );
    await pause(20);
    await choose(view.container, 'Calls');
    await pause(20);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Try again');
    await view.unmount();
  });
});

describe('usage#0 Time: the command tree', () => {
  /** The fold remembers open or closed on this device: every case starts from a device that remembers nothing. */
  const fresh = (): void => {
    window.localStorage.clear();
    forgetFoldStores();
  };
  /** The calls page with every section closed, as a person finds it (the other suites open them all first). */
  const closedPage = async (calls: unknown) => {
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/time': () => timeAnalysis({ computedAt: new Date(Date.now()).toISOString() as never }),
      'GET /v1/ferrets/:ferretId/time/calls': () => calls,
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    await choose(view.container, 'Calls');
    await pause(20);
    return { client, view };
  };
  type Held = { container: HTMLElement };
  const toggle = (view: Held) =>
    interact(() =>
      (
        [...view.container.querySelectorAll('[data-fold-toggle]')].find(each =>
          each.textContent?.includes('Command tree'),
        ) as HTMLElement
      ).click(),
    );
  const rowIds = (view: Held): string[] =>
    [...view.container.querySelectorAll('[data-tree-row]')].map(each => each.getAttribute('data-tree-row') ?? '');
  const row = (view: Held, id: string): HTMLElement =>
    view.container.querySelector(`[data-tree-row="${id}"]`) as HTMLElement;
  const opener = (view: Held, id: string): HTMLElement => row(view, id).querySelector('button') as HTMLElement;
  const type = (view: Held, value: string) =>
    interact(() => {
      const input = view.container.querySelector('[data-tree-filter] input') as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const say = (view: Held): string => nbsp(view.container.querySelector('[data-tree-say]')?.textContent);
  const panel = (view: Held) =>
    interact(() => (view.container.querySelector('[data-tree-filter-toggle]') as HTMLElement).click());
  const tick = (view: Held, kind: string) =>
    interact(() =>
      (
        [...view.container.querySelectorAll('[data-tree-filter] button')].find(
          each => each.textContent === kind,
        ) as HTMLElement
      ).click(),
    );
  const toggleText = (view: Held): string | undefined =>
    view.container.querySelector('[data-tree-filter-toggle]')?.textContent ?? undefined;

  it('starts closed with one line that says the answer, and mounts nothing of the tree', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    const fold = view.container.querySelector('[data-fold="command-tree"]') as HTMLElement;
    expect(fold.querySelector('[data-fold-toggle]')?.getAttribute('aria-expanded')).toBe('false');
    expect(nbsp(fold.querySelector('[data-fold-summary]')?.textContent)).toBe(
      '12 measured type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min.',
    );
    expect(view.container.querySelector('[data-command-tree]')).toBeNull();
    await view.unmount();
  });

  it('opens to one table: the biggest kind open one level, the sentence, the outside-work words and a legend, with no "at least" in the heads', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    await toggle(view);
    expect(say(view)).toBe('12 measured type checks took 48 min: bun itself about 31 min, nix 8 min, direnv 4 min.');
    expect(view.container.querySelectorAll('[data-tree-table]')).toHaveLength(1);
    expect(rowIds(view)).toEqual(['kind:typecheck', 'typecheck|direnv', 'typecheck|#told', 'kind:test']);
    expect([...view.container.querySelectorAll('[data-tree-table] th')].map(each => each.textContent)).toEqual([
      'Kind of work',
      'Time',
      'Itself',
      'Processor',
      'Memory',
      'Runs',
    ]);
    expect(view.container.querySelector('[data-tree-away-line]')?.textContent).toBe(
      'nix, docker, ssh and aws can have work done outside the ferret (12 of 17 runs used one of them). That part is not measured.',
    );
    expect(view.container.querySelector('[data-tree-away]')).toBeNull(); // never an alarm on a row
    expect(nbsp(row(view, 'typecheck|direnv').querySelector('[data-tree-line]')?.textContent)).toContain(
      'processor 2 s',
    );
    expect(view.container.querySelector('[data-tree-filter]')).toBeNull(); // the filter is closed at first
    expect(toggleText(view)).toBe('Filter');
    expect(nbsp(view.container.querySelector('[data-tree-key]')?.textContent)).toBe('ItselfWhat it started'); // two swatches above the table
    const table = view.container.querySelector('[data-tree-table]') as Element;
    const legend = view.container.querySelector('[data-tree-legend]') as Element;
    expect(legend.textContent).toContain('Itself: about the time');
    expect(table.compareDocumentPosition(legend) & 4).toBeTruthy(); // the small print is under the table
    expect(opener(view, 'kind:typecheck').getAttribute('aria-expanded')).toBe('true');
    expect(opener(view, 'kind:test').getAttribute('aria-expanded')).toBe('false');
    expect(row(view, 'typecheck|#told').querySelector('button')).toBeNull();
    expect(row(view, 'kind:typecheck').querySelector('.tm-bar-own')).not.toBeNull();
    await view.unmount();
  });

  it('opens a row on a tap on its name, shows what it started, and closes it again', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    await toggle(view);
    await interact(() => opener(view, 'typecheck|direnv').click());
    expect(rowIds(view)).toContain('typecheck|direnv>bash');
    expect(opener(view, 'typecheck|direnv').getAttribute('aria-expanded')).toBe('true');
    expect(row(view, 'typecheck|direnv').hasAttribute('data-open')).toBe(true);
    await interact(() => opener(view, 'typecheck|direnv').click());
    expect(rowIds(view)).not.toContain('typecheck|direnv>bash');
    await interact(() => opener(view, 'kind:test').click());
    expect(rowIds(view)).toContain('test|bash');
    await interact(() => opener(view, 'kind:typecheck').click());
    expect(rowIds(view)).not.toContain('typecheck|direnv');
    expect(row(view, 'kind:test').querySelector('button')).not.toBeNull();
    await view.unmount();
  });

  it('sorts by processor time, and the legend and the bars follow', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    await toggle(view);
    await choose(view.container, 'By processor');
    expect(rowIds(view).filter(id => id.startsWith('kind:'))).toEqual(['kind:test', 'kind:typecheck']);
    expect(view.container.querySelector('[data-tree-legend]')?.textContent).toStartWith('Itself: processor time');
    await view.unmount();
  });

  it('shows one row per program over all kinds, with no time column, and opens to the kinds', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    await toggle(view);
    await choose(view.container, 'By program');
    expect(rowIds(view)[0]).toBe('word:bun');
    expect(
      [...view.container.querySelectorAll('[data-tree-table="program"] th')].map(each => each.textContent),
    ).toEqual(['Program', 'Itself', 'Processor', 'Memory', 'Runs']);
    await interact(() => opener(view, 'word:bun').click());
    expect(rowIds(view).slice(0, 3)).toEqual(['word:bun', 'word:bun|typecheck', 'word:bun|test']);
    expect(view.container.querySelector('[data-tree-legend]')?.textContent).toContain('over all kinds of work');
    await view.unmount();
  });

  it('filters by kind and by program; the sentence and the totals follow and say so, a hit stays under the rows above it, and it clears', async () => {
    fresh();
    const { view } = await closedPage(timeCalls({ tree: TREE }));
    await toggle(view);
    await panel(view);
    expect(
      [...view.container.querySelectorAll('[data-tree-filter] button')].map(each => each.getAttribute('aria-pressed')),
    ).toEqual(['true', 'true']); // every kind starts on
    await tick(view, 'Type checks'); // switched off: tests are what is left
    expect(say(view)).toStartWith('5 measured tests took 21 min');
    expect(toggleText(view)).toBe('Filter: tests');
    expect(rowIds(view).filter(id => id.startsWith('kind:'))).toEqual(['kind:test']);
    expect(view.container.querySelector('[data-tree-away-line]')).toBeNull();
    await tick(view, 'Tests'); // the last one on stays on
    expect(rowIds(view).filter(id => id.startsWith('kind:'))).toEqual(['kind:test']);
    await tick(view, 'Type checks'); // all on again: no filter
    expect(toggleText(view)).toBe('Filter');
    await type(view, 'nix');
    expect(rowIds(view)).toEqual([
      'kind:typecheck',
      'typecheck|direnv',
      'typecheck|direnv>bash',
      'typecheck|direnv>bash>nix',
    ]);
    expect(toggleText(view)).toBe('Filter: nix');
    expect(say(view)).toBe('nix itself: about 8 min of the 48 min type checks took.');
    // the rows above the hit are open and have no button; the hit opens and shows what runs UNDER it
    expect(row(view, 'typecheck|direnv').querySelector('button')).toBeNull();
    expect(row(view, 'kind:typecheck').querySelector('button')).toBeNull();
    expect(rowIds(view)).not.toContain('typecheck|direnv>bash>nix>bun');
    await interact(() => opener(view, 'typecheck|direnv>bash>nix').click());
    expect(rowIds(view)).toContain('typecheck|direnv>bash>nix>bun');
    await interact(() => opener(view, 'typecheck|direnv>bash>nix').click());
    expect(rowIds(view)).not.toContain('typecheck|direnv>bash>nix>bun');
    await type(view, 'zzz');
    expect(view.container.querySelector('[data-tree-none]')?.textContent).toContain('Nothing matches this filter.');
    await interact(() => (view.container.querySelector('.tm-clear') as HTMLElement).click());
    expect(rowIds(view)).toContain('kind:test');
    await view.unmount();
  });

  it('says one thing, closed and open, when there is nothing to show: why the meter is off, measured from now on, or nothing for a stopped ferret', async () => {
    fresh();
    const summary = (held: Held): string | null | undefined =>
      held.container.querySelector('[data-fold="command-tree"] [data-fold-summary]')?.textContent;
    const off = await closedPage(timeCalls({ meter: { state: 'off', why: 'none here' } }));
    expect(summary(off.view)).toBe('none here');
    await toggle(off.view);
    expect(off.view.container.querySelector('[data-tree-say]')?.textContent).toBe('none here');
    await off.view.unmount();
    fresh();
    const stopped = await closedPage(timeCalls({ tree: { groups: [], unmeasured: 4, leftOut: 1, noEnd: 2 } }));
    expect(summary(stopped.view)).toBe('Nothing was measured for this ferret.');
    await toggle(stopped.view);
    expect(stopped.view.container.querySelector('[data-tree-say]')?.textContent).toBe(
      'Nothing was measured for this ferret.',
    );
    expect(stopped.view.container.textContent).toContain('4 shell runs have no tree');
    expect(stopped.view.container.textContent).toContain('2 shell runs have no known end');
    expect(stopped.view.container.querySelector('[data-tree-table]')).toBeNull();
    await stopped.view.unmount();
    fresh();
    const live = await closedPage(timeCalls({ live: true }));
    const text = 'Measured from now on. Commands show up here as the ferret works.';
    expect(summary(live.view)).toBe(text);
    await toggle(live.view);
    expect(live.view.container.querySelector('[data-tree-say]')?.textContent).toBe(text);
    await live.view.unmount();
  });
});
