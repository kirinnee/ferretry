import { describe, expect, it } from 'bun:test';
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
import { RUNS, TREE, timeCalls } from './support/time-calls.ts';

const clock = pageClock();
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
  const click = async (view: { container: HTMLElement }, find: (each: Element) => boolean, within = 'button') =>
    interact(() => ([...view.container.querySelectorAll(within)].find(find) as HTMLElement).click());
  const names = (view: { container: HTMLElement }, kind: string): string[] =>
    [...view.container.querySelectorAll(`[data-tree-table="${kind}"] [data-tree-row] .tm-tname`)].map(
      each => each.textContent ?? '',
    );

  it('starts closed with one line that says the answer, and mounts nothing of the tree', async () => {
    fresh();
    const { view } = await opened(timeCalls({ tree: TREE }));
    const fold = view.container.querySelector('[data-fold="command-tree"]') as HTMLElement;
    expect(fold.querySelector('[data-fold-toggle]')?.getAttribute('aria-expanded')).toBe('false');
    expect(nbsp(fold.querySelector('[data-fold-summary]')?.textContent)).toContain(
      'bun alone took at least 31 min of the 48 min spent on type checks.',
    );
    expect(view.container.querySelector('[data-command-tree]')).toBeNull();
    await view.unmount();
  });

  it('opens to the sentence and the kinds, programs first and one level deep; a twist shows what a program started', async () => {
    fresh();
    const { view } = await opened(timeCalls({ tree: TREE }));
    await click(
      view,
      each => each.hasAttribute('data-fold-toggle') && each.textContent?.includes('Command tree') === true,
    );
    expect(nbsp(view.container.querySelector('[data-tree-say]')?.textContent)).toContain(
      'bun alone took at least 31 min',
    );
    expect([...view.container.querySelectorAll('[data-tree-kind] h3')].map(each => each.textContent)).toEqual([
      'Type checks',
      'Tests',
    ]);
    expect(names(view, 'typecheck')).toEqual(['direnv']);
    expect(names(view, 'test')).toEqual(['bash']);
    expect(view.container.querySelector('[data-tree-away]')?.textContent).toContain(
      '3 of the 12 ran nix, docker, ssh or aws',
    );
    expect(view.container.querySelector('[data-tree-table="test"] [data-tree-away]')).toBeNull();
    expect(view.container.querySelector('[data-tree-row="not-told"]')).not.toBeNull();
    expect(view.container.querySelector('[data-tree-table="typecheck"] caption')?.textContent).toContain(
      'biggest time first',
    );
    const twist = view.container.querySelector('[data-tree-table="typecheck"] button[aria-expanded]') as HTMLElement;
    expect(twist.getAttribute('aria-label')).toBe('direnv: show what it started');
    await interact(() => twist.click());
    expect(names(view, 'typecheck')).toEqual(['direnv', 'bash']);
    expect(
      view.container
        .querySelector('[data-tree-table="typecheck"] button[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
    await interact(() =>
      (view.container.querySelector('[data-tree-table="typecheck"] button[aria-expanded]') as HTMLElement).click(),
    );
    expect(names(view, 'typecheck')).toEqual(['direnv']);
    await view.unmount();
  });

  it('sorts by time or by CPU, and the share it shows follows the sort', async () => {
    fresh();
    const two = {
      groups: [
        {
          group: 'build' as const,
          runs: 2,
          wallMs: 600_000,
          cpuMs: 60_000,
          away: 0,
          nodes: [
            { words: ['bash'] as const, cpuMs: 1_000, seenMs: 300_000, selfMs: 1_000, peakBytes: null, runs: 2 },
            { words: ['node'] as const, cpuMs: 50_000, seenMs: 60_000, selfMs: 60_000, peakBytes: 1_000_000, runs: 2 },
          ],
        },
      ],
      unmeasured: 0,
      leftOut: 0,
    };
    const { view } = await opened(timeCalls({ tree: two }));
    await click(
      view,
      each => each.hasAttribute('data-fold-toggle') && each.textContent?.includes('Command tree') === true,
    );
    expect(names(view, 'build')).toEqual(['bash', 'node']);
    expect(nbsp(view.container.querySelector('[data-tree-row="bash"] [data-label="Time"]')?.textContent)).toContain(
      '50%',
    );
    await choose(view.container, 'By CPU');
    expect(names(view, 'build')).toEqual(['node', 'bash']);
    expect(
      nbsp(view.container.querySelector('[data-tree-row="node"] [data-label="CPU, at least"]')?.textContent),
    ).toContain('83%');
    expect(view.container.querySelector('[data-tree-row="node"] [data-label="Time"] .tm-share')).toBeNull();
    await view.unmount();
  });

  it('says plainly when the meter is off or nothing was measured, and keeps the section closed by default', async () => {
    fresh();
    const off = await opened(timeCalls({ meter: { state: 'off', why: 'none here' } }));
    expect(off.view.container.querySelector('[data-fold="command-tree"] [data-fold-summary]')?.textContent).toBe(
      'Not measured here: the call meter is not running.',
    );
    await off.view.unmount();
    fresh();
    const none = await opened(timeCalls({ tree: { groups: [], unmeasured: 4, leftOut: 1 } }));
    expect(none.view.container.querySelector('[data-fold="command-tree"] [data-fold-summary]')?.textContent).toBe(
      'No command was measured yet.',
    );
    await click(
      none.view,
      each => each.hasAttribute('data-fold-toggle') && each.textContent?.includes('Command tree') === true,
    );
    expect(none.view.container.textContent).toContain('4 long shell runs have no tree');
    await none.view.unmount();
    fresh();
    const fresh = await opened(timeCalls({}));
    await click(
      fresh.view,
      each => each.hasAttribute('data-fold-toggle') && each.textContent?.includes('Command tree') === true,
    );
    expect(fresh.view.container.textContent).toContain('No command has been measured yet.');
    await fresh.view.unmount();
  });
});
