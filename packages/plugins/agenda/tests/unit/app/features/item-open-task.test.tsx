/**
 * "Open task" in an item (`item/open-task.tsx`): on a window with room for the side column, an item over its own ferret's chat stays, and the task
 * opens as a tab of that column, as a pressed `&F1` does, whichever ferret's chat the item lies over; on a phone it goes to the chat with the task open, one step on.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspace } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { OverlayOwnChatProvider, PageCoveredProvider, RouterProvider } from '@ferretry/app/testing/router';
import type { ReactNode } from 'react';
import { OpenTask } from '../../../../app/features/agenda/item/open-task.tsx';

ensureDom();

const DAEMON = 'd1';
const ITEM = `/d/${DAEMON}/agenda/zoe/A3`;
const usual = window.innerWidth;
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  setWidth(usual);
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
/** Sets the window's width the way the page hears of it. */
const setWidth = (to: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width: to });
/** The addresses `run` went to, one step of the history each: the chat that is there acts on its address at once and may change it again. */
const wentTo = async (run: () => Promise<void>): Promise<string[]> => {
  const went: string[] = [];
  const push = window.history.pushState;
  window.history.pushState = function (this: History, state: unknown, title: string, to?: string | URL | null) {
    went.push(String(to));
    push.call(this, state, title, to);
  };
  try {
    await run();
  } finally {
    window.history.pushState = push;
  }
  return went;
};

/** An item of `zoe` over the chat of `chat`, pressed `times`: what that chat's side column was asked to show, and where the page went. */
const press = async ({ chat = 'zoe', width = 1280, times = 1, stacked = false }) => {
  const asked: string[] = [];
  const Tasks = ({ intent }: Record<string, unknown>) => {
    const got = intent as { action?: string; target?: string } | undefined;
    if (got?.action === 'show-task') asked.push(got.target ?? '');
    return null;
  };
  setWidth(width);
  window.history.pushState(null, '', ITEM);
  mounted = await mount(
    <RouterProvider>
      <Shell panel={Tasks}>
        <PageCoveredProvider value={true}>
          <FerretWorkspace
            chat={
              <OverlayOwnChatProvider value={chat === 'zoe' ? `${DAEMON}/zoe` : null}>
                <OpenTask daemon={DAEMON} ferret="zoe" tab="spec" task="F12" />
              </OverlayOwnChatProvider>
            }
            daemon={DAEMON}
            subject={chat}
          />
        </PageCoveredProvider>
      </Shell>
    </RouterProvider>,
  );
  await settle();
  const { container } = mounted;
  if (stacked) container.querySelector<HTMLElement>('.fy-ferret-row')?.style.setProperty('flex-direction', 'column');
  const button = container.querySelector<HTMLElement>('[data-open-task]');
  if (button === null) throw new Error('no Open task button');
  const went = await wentTo(async () => {
    for (let turn = 0; turn < times; turn += 1) {
      await interact(() => button.click());
      await settle();
    }
  });
  return { asked: [...new Set(asked)], went };
};

describe('"Open task" in an item over a chat', () => {
  const inTheChat = [`/d/${DAEMON}/ferrets/zoe/chat?task=F12&tab=spec`];

  it('opens the task as a tab of the side column on a window with room for it, also pressed twice: the item and its address stay', async () => {
    expect(await press({ times: 2 })).toEqual({ asked: ['F12/spec'], went: [] });
    expect(here()).toBe(ITEM);
  });

  it('opens it beside another ferret’s chat too, when the item lies over that one: the task is the same', async () => {
    expect(await press({ chat: 'kai' })).toEqual({ asked: ['F12/spec'], went: [] });
    expect(here()).toBe(ITEM);
  });

  it('is an icon that says its words to a screen reader and under the mouse', async () => {
    await press({});
    const button = mounted?.container.querySelector('[data-open-task]');
    expect(button?.textContent).toBe('');
    expect(button?.querySelector('svg')).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toBe('Open task');
    expect(button?.getAttribute('title')).toBe('Open task');
  });

  it('goes to the chat with the task open, one step on, on a phone, so Back is the item', async () => {
    expect((await press({ width: 390 })).went).toEqual(inTheChat);
  });

  it('does the same on a narrow window, where the column stands below the chat and the item could cover it', async () => {
    expect((await press({ width: 800, stacked: true })).went).toEqual(inTheChat);
  });
});
