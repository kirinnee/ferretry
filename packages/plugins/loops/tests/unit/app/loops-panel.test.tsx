/** THE LOOPS BESIDE A CHAT: the list is the panel's own tab, and a loop pressed in it or in a text gets a tab of its own, named by its title. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import {
  ensureDom,
  interact,
  mount,
  type Mounted,
  noteClientDaemon,
  RouterProvider,
  settleUntil,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import type { PanelIntent, PanelProps } from '@ferretry/kernel/manifest';
import { createLoopsPanel } from '../../../../rounds/app/views/loops-panel.tsx';
import { loopClient, loopRow } from '../../support/loop-page-world.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const PANEL = 'rounds.loops';
const world = (loops = [loopRow(), loopRow({ id: 'L7' as never, title: 'Count the boats', state: 'paused' })]) => {
  const held = loopClient(loops);
  noteClientDaemon(held.client, 'd1');
  const Panel = createLoopsPanel(held.client);
  const scene = (store: WorkspaceInstances | undefined, intent?: PanelIntent) => {
    const panel = <Panel {...({ subject: 'zoe', ...(intent === undefined ? {} : { intent }) } as PanelProps)} />;
    return (
      <RouterProvider>
        <ScreenHrefProvider href={(daemon, _plugin, screen, params) => `/d/${daemon}/${screen}/${params?.loop ?? ''}`}>
          {store === undefined ? panel : <WorkspaceInstancesProvider store={store}>{panel}</WorkspaceInstancesProvider>}
        </ScreenHrefProvider>
      </RouterProvider>
    );
  };
  return { ...held, scene };
};
const root = (): HTMLElement => mounted?.container as HTMLElement;
const see = async (words: string): Promise<void> =>
  await settleUntil(() => root().textContent?.includes(words) === true, words, interact);
/** The shell chooses the tab and hands the panel the request, as `ferret-workspace` does for a pressed loop. */
const asked = (store: WorkspaceInstances, id: number, loop: string): PanelIntent => {
  store.select(`${PANEL}:${loop}`);
  return { id, action: 'show-loop', target: loop };
};

describe('the loops panel', () => {
  it('lists the loops with their state; a press where there is no column goes to the loop’s page', async () => {
    const { scene } = world();
    mounted = await mount(scene(undefined));
    await see('Count the boats');
    const rows = [...root().querySelectorAll('button')];
    expect(rows.map(row => row.textContent)).toEqual(['Look at the boat prices~L4On', 'Count the boats~L7Paused']);
    await interact(() => rows[1]?.click());
    expect(window.location.pathname).toBe('/d/d1/loop/L7');
  });

  it('a loop asked for gets a tab named by its title, asked twice it is the same tab, and its X closes it', async () => {
    const { scene } = world();
    const store = new WorkspaceInstances();
    store.select(PANEL);
    mounted = await mount(scene(store));
    await see('Count the boats');
    await mounted.render(scene(store, asked(store, 1, 'L4')));
    await see('Every price on the site');
    expect(store.list().map(tab => [tab.key, tab.label])).toEqual([[`${PANEL}:L4`, 'Look at the boat prices']]);
    await mounted.render(scene(store, asked(store, 2, 'L4')));
    await mounted.render(scene(store, asked(store, 3, 'nonsense')));
    expect(store.list()).toHaveLength(1);
    await interact(async () => await store.close(`${PANEL}:L4`));
    store.select(PANEL);
    expect(store.list()).toHaveLength(0);
    await see('Count the boats');
  });

  it('says that all loops are stopped, when they are', async () => {
    const { scene, world: held } = world();
    held.halted = { at: 1, by: 'owner' };
    mounted = await mount(scene(undefined));
    await see('All loops are stopped right now.');
  });

  it('says that there are none, and lets a read that failed be tried again', async () => {
    const { scene, world: held } = world([]);
    held.failing = 500;
    mounted = await mount(scene(undefined));
    await see('The loops could not be read.');
    held.failing = undefined;
    await interact(() => root().querySelector('button')?.click());
    await see('This machine has no loops yet.');
  });
});
