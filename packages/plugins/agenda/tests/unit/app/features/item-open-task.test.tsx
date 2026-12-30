/**
 * "Open task" in an item (`item/open-task.tsx`): on a window with room for the side column, an item over its own ferret's chat stays, and the task
 * opens as a tab of that column, as a pressed `&F1` does; on a phone, and over another ferret's chat, it goes to the chat with the task open, one step on.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspace } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { OverlayOwnChatProvider, RouterProvider } from '@ferretry/app/testing/router';
import { type ReactNode } from 'react';
import { OpenTask } from '../../../../app/features/agenda/item/open-task.tsx';

ensureDom();

const DAEMON = 'd1';
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** The stand-in shell the workspace needs: the one panel Board gives the side column, and nothing else. */
const Shell = ({
  panel,
  children,
}: {
  readonly panel: (props: Record<string, unknown>) => ReactNode;
  readonly children: ReactNode;
}) => {
  const surfaces = [{ id: 'board' }, { id: 'agenda' }];
  const shell = {
    runtime: {
      surfaces,
      listedSurfaces: () => surfaces,
      standing: () => ({ state: 'allowed' }),
      appHook: (): unknown => undefined,
      deviceSync: (): undefined => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: (_daemon: string, plugin: string) => ({
        kind: 'ready',
        panels: plugin === 'board' ? { 'cards-of-ferret': panel } : {},
      }),
    },
    views: { screens: { get: (key: string) => ({ key }) } },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) =>
        slot === 'ferret.side' ? [{ plugin: 'board', id: 'cards-of-ferret', slot, order: 0 }] : [],
    },
  } as never;
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>;
};

const here = (): string => `${window.location.pathname}${window.location.search}`;
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
};
const withWidth = async (width: number, run: () => Promise<void>): Promise<void> => {
  const before = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  try {
    await run();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: before });
  }
};

/** An item over `over`'s chat, drawn in the chat of `zoe` with a side column that records what it is asked to show. */
const press = async (over: string, width: number): Promise<{ asked: string[]; steps: number }> => {
  const asked: string[] = [];
  const Tasks = ({ intent }: Record<string, unknown>) => {
    const got = intent as { action?: string; target?: string } | undefined;
    if (got?.action === 'show-task') asked.push(got.target ?? '');
    return null;
  };
  window.history.pushState(null, '', `/d/${DAEMON}/agenda/zoe/A3`);
  const steps = window.history.length;
  await withWidth(width, async () => {
    mounted = await mount(
      <RouterProvider>
        <Shell panel={Tasks}>
          <FerretWorkspace
            chat={
              <OverlayOwnChatProvider value={over}>
                <OpenTask daemon={DAEMON} ferret="zoe" tab="spec" task="F12" />
              </OverlayOwnChatProvider>
            }
            daemon={DAEMON}
            subject="zoe"
          />
        </Shell>
      </RouterProvider>,
    );
    await settle();
    const button = mounted.container.querySelector<HTMLElement>('[data-open-task]');
    if (button === null) throw new Error('no Open task button');
    await interact(() => button.click());
    await settle();
  });
  return { asked, steps };
};

describe('"Open task" in an item over its own ferret’s chat', () => {
  it('opens the task as a tab of the side column on a window with room for it: the item and its address stay', async () => {
    const { asked, steps } = await press(`${DAEMON}/zoe`, 1280);
    expect(new Set(asked)).toEqual(new Set(['F12/spec']));
    expect(here()).toBe(`/d/${DAEMON}/agenda/zoe/A3`);
    expect(window.history.length).toBe(steps);
  });

  it('goes to the chat with the task open, one step on, on a phone, so Back is the item', async () => {
    const { steps } = await press(`${DAEMON}/zoe`, 390);
    expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat?task=F12&tab=spec`);
    expect(window.history.length).toBe(steps + 1);
  });

  it('goes to the chat with the task open when the item stands over another ferret’s chat', async () => {
    await press(`${DAEMON}/other`, 1280);
    expect(here()).toBe(`/d/${DAEMON}/ferrets/zoe/chat?task=F12&tab=spec`);
  });
});
