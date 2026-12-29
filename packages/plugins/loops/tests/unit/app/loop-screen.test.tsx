/** One loop's page (`loop/:loop`), where a `~L4` in a text leads: the loop, when it runs next, and its last runs with their ferrets. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import {
  ensureDom,
  interact,
  mount,
  type Mounted,
  noteClientDaemon,
  RouterProvider,
  ShellContext,
} from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createLoopScreen } from '../../../../rounds/app/views/loop-screen.tsx';
import { loopClient, loopRow, runRow } from '../../support/loop-page-world.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const spin = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
};
const draw = async (client: ReturnType<typeof loopClient>['client'], loop: string | null = 'L4', shell?: unknown) => {
  noteClientDaemon(client, 'd1');
  const Screen = createLoopScreen(client);
  const page = (
    <ScreenHrefProvider href={(daemon, _plugin, screen, params) => `/d/${daemon}/${screen}/${params?.ferret ?? ''}`}>
      <Screen {...({ params: loop === null ? {} : { loop } } as unknown as ScreenProps)} />
    </ScreenHrefProvider>
  );
  mounted = await mount(
    <RouterProvider>
      {shell === undefined ? page : <ShellContext.Provider value={shell as never}>{page}</ShellContext.Provider>}
    </RouterProvider>,
  );
  await spin();
  return mounted.container as HTMLElement;
};
const press = async (root: HTMLElement, words: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(each => each.textContent === words);
  if (button === undefined) throw new Error(`no button ${words}`);
  await interact(() => button.click());
  await spin();
};

describe('the page of a loop', () => {
  it('says what it is for, its state, when it runs, and shows its last runs with their reports', async () => {
    const { client } = loopClient(
      [loopRow({ nextAt: '2099-12-10T17:00:00.000Z' as never })],
      [
        runRow(3, { state: 'running', outcome: null, endedAt: null, report: null }),
        runRow(2),
        runRow(1, { state: 'failed', outcome: null, reasonClass: 'timeout', report: null }),
      ],
    );
    const root = await draw(client);
    expect(root.querySelector('h1')?.textContent).toBe('Look at the boat prices ~L4');
    expect(root.querySelector('[data-loop-state]')?.textContent).toBe('On');
    // The goal is a text like every other: its marks are drawn, not shown.
    expect(root.querySelector('strong')?.textContent).toBe('harbour');
    const facts = [...root.querySelectorAll('dl > div')].map(each => each.textContent);
    expect(facts[0]).toStartWith('RunsEvery day at 9:00 AM');
    expect(facts[1]).toStartWith('NextThu, Dec 10,');
    const runs = [...root.querySelectorAll('[data-loop-run]')];
    expect(runs.map(run => run.querySelector('.kt-badge')?.textContent)).toEqual([
      'Running',
      'Changed something',
      'Failed',
    ]);
    expect(runs[2]?.textContent).toContain('It took too long.');
    expect(runs[1]?.textContent).toContain('Two prices were old.');
    expect(runs[1]?.querySelector('a')?.getAttribute('href')).toBe('/d/d1/chat/f-abc123');
  });

  it('its own words are read as the machine’s, a report as the words of the ferret that wrote it', async () => {
    const asked: unknown[] = [];
    const reader = {
      render: ({ ferret, children }: { readonly ferret?: string; readonly children: unknown }) => {
        asked.push(ferret);
        return children;
      },
    };
    const runtime = {
      surfaces: [],
      listedSurfaces: () => [],
      version: () => 0,
      pluginOff: () => false,
      waiting: () => false,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      deviceSync: () => undefined,
      standing: () => ({ state: 'allowed' }),
      subscribe: () => () => undefined,
      appHook: (_daemon: string, name: string) => (name === 'ferrets.text-reader' ? reader : undefined),
    };
    const { client } = loopClient([loopRow()], [runRow(2, { report: null }), runRow(1)]);
    const root = await draw(client, 'L4', {
      runtime,
      plan: { panels: () => [], named: () => undefined },
      views: { screens: new Map() },
    });
    expect(root.textContent).toContain('Two prices were old.');
    expect(new Set(asked)).toEqual(new Set([undefined, 'f-abc123']));
  });

  it('a loop that is not on names no next time; one that stopped by itself says why; its task is named', async () => {
    const card = { ...loopRow().definition, card: '&F12' } as never;
    const { client } = loopClient([
      loopRow({ state: 'halted', failClass: 'timeout', failStreak: 3, definition: card }),
    ]);
    const root = await draw(client);
    expect(root.textContent).toContain('The last 3 runs failed: it took too long.');
    expect([...root.querySelectorAll('dt')].map(each => each.textContent)).toEqual(['Runs', 'Task']);
    expect(root.textContent).toContain('It has not run yet.');
  });

  it('a run that is due says Now, and a run with no ferret and no time offers neither', async () => {
    const { client } = loopClient(
      [loopRow({ nextAt: '2020-01-01T00:00:00.000Z' as never })],
      [runRow(3, { state: 'queued', outcome: null, ferret: null, startedAt: null, endedAt: null, report: null })],
    );
    const root = await draw(client);
    expect(root.textContent).toContain('NextNow');
    expect(root.querySelector('[data-loop-run] a')).toBeNull();
    expect(root.querySelector('[data-loop-run] time')).toBeNull();
  });

  it('says that there is no such loop, for one that is not here and for an address that is none', async () => {
    for (const loop of ['L9', 'nonsense', null]) {
      const { client } = loopClient([loopRow()]);
      const root = await draw(client, loop);
      expect(root.textContent).toContain('This machine has no such loop.');
      await press(root, 'Go to this machine');
      expect(window.location.pathname).toBe('/d/d1');
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('a read that fails can be tried again', async () => {
    const { client, world } = loopClient([loopRow()]);
    world.failing = 500;
    const root = await draw(client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The loop could not be read.');
    world.failing = undefined;
    await press(root, 'Try again');
    expect(root.querySelector('h1')?.textContent).toContain('Look at the boat prices');
  });
});
