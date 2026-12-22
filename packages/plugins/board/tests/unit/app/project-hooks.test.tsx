import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ScreenHrefProvider, type ScreenHrefOf } from '@ferretry/app';
import {
  interact,
  type Mounted,
  mount,
  WithAppHooks,
  installManualClock,
  type ManualClock,
} from '@ferretry/app/testing';
import { useCallback, useState } from 'react';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { BoardChanged, type ProjectNeeds } from '../../../contract/index.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { NEEDS_DEBOUNCE_MS, projectHooks } from '../../../app/views/project-hooks.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, flush, PROJECT, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A scripted daemon: the answers to the one needs read (in order, the last repeating), and the events it can send. */
interface Daemon {
  readonly calls: { route: string; params?: unknown }[];
  readonly emit: (event: unknown) => void;
}

const needs = (over: Partial<ProjectNeeds> = {}): ProjectNeeds => ({
  projectId: PROJECT as never,
  tasks: { count: 0 },
  asks: { count: 0 },
  ...over,
});

const runtimeWith = (answers: readonly unknown[]): { runtime: BoardRuntime; daemon: Daemon } => {
  const port = fakePort({
    ...servedBoard(async () => boardAnswer([boardTask('F1')], { projectId: PROJECT })),
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: null }],
  });
  const calls: Daemon['calls'] = [];
  const listeners = new Map<unknown, Set<(event: unknown) => void>>();
  let at = 0;
  const runtime: BoardRuntime = {
    client: {
      call: (async (route: string, init?: { params?: unknown }) => {
        calls.push({ route, params: init?.params });
        if (route !== 'GET /v1/board/projects/:projectId/needs') throw new Error(`unexpected ${route}`);
        const answer = answers[Math.min(at, answers.length - 1)];
        at += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      }) as never,
      subscribe: ((event: unknown, handler: (event: unknown) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(handler);
        listeners.set(event, set);
        return () => set.delete(handler);
      }) as never,
    },
    store: new DaemonBoardStore(port, fakeEnvironment()),
    ferrets: async () => [{ id: 'ferret-1', name: 'hayden' }],
    onChanged: () => () => {},
  };
  const emit = (event: unknown): void => {
    for (const handler of listeners.get(event) ?? []) handler({});
  };
  return { runtime, daemon: { calls, emit } };
};

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${plugin}/${screen}${params.ask === undefined ? '' : `/${params.ferret}/${params.ask}`}`;

/** The page's timers are a manual clock in every test here: `pause(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(() => {
  pageClock?.restore();
  pageClock = null;
});
const pause = async (ms: number): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      pageClock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
};

describe('what Board gives a project’s page: what waits on the owner', () => {
  const run = async (answers: readonly unknown[], address: ScreenHrefOf = href) => {
    const seen: unknown[] = [];
    const { runtime, daemon } = runtimeWith(answers);
    const { source: Source } = projectHooks(runtime).needsAsks;
    view = await mount(
      <ScreenHrefProvider href={address}>
        <Source daemon="box" project={PROJECT} report={need => seen.push(need)} />
      </ScreenHrefProvider>,
    );
    await interact(() => flush());
    await interact(() => flush());
    return { seen, daemon };
  };

  test('asks the daemon once for the whole count, and reads no roster and no agenda', async () => {
    const { seen, daemon } = await run([needs()]);
    expect(daemon.calls.map(call => call.route)).toEqual(['GET /v1/board/projects/:projectId/needs']);
    expect(daemon.calls[0]?.params).toEqual({ projectId: PROJECT });
    expect(seen[0]).toEqual({ state: 'loading' });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 0, to: `/d/box/board/${PROJECT}` } });
  });

  test('shows the daemon’s count of tasks and asks together, and a tap opens the single task', async () => {
    const task = await run([needs({ tasks: { count: 1, only: 'F1' as never, lane: 'proving' as never } })]);
    expect(task.seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/task/F1' } });
    await view?.unmount();
    const both = await run([needs({ tasks: { count: 120, lane: 'proving' as never }, asks: { count: 3 } })]);
    expect(both.seen.at(-1)).toEqual({ state: 'ready', need: { count: 123, to: '/d/box/agenda/agenda' } });
  });

  test('opens the single ask, or the project’s board at the lane that holds the waiting tasks', async () => {
    const ask = await run([needs({ asks: { count: 1, only: { ferret: 'ferret-1' as never, id: 'A1' as never } } })]);
    expect(ask.seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/agenda/agenda-ask/ferret-1/A1' } });
    await view?.unmount();
    const lane = await run([needs({ tasks: { count: 2, lane: 'proving' as never } })]);
    expect(lane.seen.at(-1)).toEqual({
      state: 'ready',
      need: { count: 2, to: `/d/box/board/${PROJECT}?lane=proving` },
    });
  });

  test('counts and links the tasks alone when the Agenda screen is not offered on this machine', async () => {
    const noAgenda = (daemon: string, plugin: string, screen: string, params?: Readonly<Record<string, string>>) =>
      plugin === 'agenda' ? undefined : href(daemon, plugin, screen, params);
    const both = await run(
      [
        needs({
          tasks: { count: 1, only: 'F1' as never },
          asks: { count: 1, only: { ferret: 'ferret-1' as never, id: 'A1' as never } },
        }),
      ],
      noAgenda,
    );
    expect(both.seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/task/F1' } });
    await view?.unmount();
    const askOnly = await run([needs({ asks: { count: 2 } })], noAgenda);
    expect(askOnly.seen.at(-1)).toEqual({ state: 'ready', need: { count: 0, to: `/d/box/board/${PROJECT}` } });
  });

  test('counts the tasks alone when the daemon left the asks out for this caller', async () => {
    const left = await run([needs({ tasks: { count: 2, lane: 'proving' as never }, asks: null })]);
    expect(left.seen.at(-1)).toEqual({
      state: 'ready',
      need: { count: 2, to: `/d/box/board/${PROJECT}?lane=proving` },
    });
  });

  test('says nothing new when the daemon is asked again and answers the same (plain values, no loop)', async () => {
    const { seen, daemon } = await run([needs({ tasks: { count: 2 } })]);
    const before = seen.length;
    daemon.emit(BoardChanged);
    await pause(NEEDS_DEBOUNCE_MS + 150);
    expect(daemon.calls).toHaveLength(2);
    // The same value again: what was reported is by value the same reading.
    expect(seen.slice(before).every(each => JSON.stringify(each) === JSON.stringify(seen.at(-1)))).toBe(true);
  });

  test('reads again once for a burst of board and ask changes, then shows the new count', async () => {
    const { seen, daemon } = await run([needs({ tasks: { count: 1 } }), needs({ tasks: { count: 4 } })]);
    daemon.emit(BoardChanged);
    daemon.emit(AsksChangedV2);
    daemon.emit(BoardChanged);
    await pause(NEEDS_DEBOUNCE_MS + 150);
    expect(daemon.calls).toHaveLength(2);
    expect(seen.at(-1)).toMatchObject({ state: 'ready', need: { count: 4 } });
  });

  test('says failed beside the last count when a read fails, and never zero', async () => {
    const first = await run([new Error('unreachable')]);
    expect(first.seen.at(-1)).toEqual({ state: 'failed' });
    await view?.unmount();
    const after = await run([needs({ tasks: { count: 3 } }), new Error('unreachable')]);
    after.daemon.emit(BoardChanged);
    await pause(NEEDS_DEBOUNCE_MS + 150);
    expect(after.seen.at(-1)).toEqual({ state: 'failed', last: { count: 3, to: `/d/box/board/${PROJECT}` } });
  });

  test('a refusal hides the source and forgets what it knew, first read or after good ones', async () => {
    const refusal = Object.assign(new Error('no'), { status: 403 });
    const first = await run([refusal]);
    expect(first.seen.at(-1)).toEqual({ state: 'hidden' });
    await view?.unmount();
    const after = await run([needs({ tasks: { count: 3 } }), refusal]);
    expect(after.seen.at(-1)).toMatchObject({ state: 'ready' });
    after.daemon.emit(AsksChangedV2);
    await pause(NEEDS_DEBOUNCE_MS + 150);
    expect(after.seen.at(-1)).toEqual({ state: 'hidden' });
    // A refresh that fails later does not bring the old count back.
    expect(JSON.stringify(after.seen.slice(-1))).not.toContain('last');
  });

  test('settles under a real shell, whose address function is new on every draw, with a parent that keeps every report as state', async () => {
    // `WithAppHooks` is a shell: `useScreenHref` answers a NEW function on every draw there, as in the app. The strip keeps each
    // report as state, so a source that reported on every draw would draw its parent, which would draw the source, forever.
    const { runtime } = runtimeWith([needs({ tasks: { count: 2 } })]);
    const { source: Source } = projectHooks(runtime).needsAsks;
    let reports = 0;
    let draws = 0;
    function Parent() {
      const [, keep] = useState<unknown>(null);
      // Stable, as the strip's own report is (a `useCallback`): the loop under test is the source's, not the parent's.
      const report = useCallback((need: unknown) => {
        reports += 1;
        keep({ need });
      }, []);
      draws += 1;
      return <Source daemon="box" project={PROJECT} report={report} />;
    }
    view = await mount(
      <WithAppHooks provided={{}}>
        <Parent />
      </WithAppHooks>,
    );
    await interact(() => flush());
    await interact(() => flush());
    await pause(150);
    // loading, then ready: two reports, and a handful of draws, not one per draw.
    expect(reports).toBeLessThanOrEqual(3);
    expect(draws).toBeLessThan(8);
  });

  test('says failed, not ready, when the answer is not the shape the daemon promised', async () => {
    const { seen } = await run([{ tasks: 'many' }]);
    expect(seen.at(-1)).toEqual({ state: 'failed' });
  });
});

describe('what Board gives a project’s page: the Board tab', () => {
  test('draws the board narrowed to the project and leaves the address bar to the project page', async () => {
    window.history.replaceState(null, '', `/d/box/projects/${PROJECT}?tab=board`);
    const { panel: Panel } = projectHooks(runtimeWith([needs()]).runtime).board;
    view = await mount(<Panel daemon="box" project={PROJECT} />);
    await interact(() => flush());
    await interact(() => flush());
    expect(view.container.querySelector('[class*="fy-board"]')).not.toBeNull();
    expect(window.location.search).toBe('?tab=board');
    // The tab names its project again when the page moves to another project on the same daemon.
    await view.render(<Panel daemon="box" project="00000000-0000-4000-8000-000000000002" />);
    await interact(() => flush());
    expect(view.container.querySelector('[class*="fy-board"]')).not.toBeNull();
  });
});
