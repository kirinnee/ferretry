import { beforeEach, describe, expect, it } from 'bun:test';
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
import { RUNS, timeCalls } from './support/time-calls.ts';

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
