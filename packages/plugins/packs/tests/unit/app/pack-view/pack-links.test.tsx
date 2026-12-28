import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { PUSH_TAP_SCREENS, ScreenHrefProvider, UnsavedChangesGuard, routeTable, useReportUnsaved } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing';
import { act, type ComponentType, type ReactNode } from 'react';
import type { PackTable } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockupEvents, PACK_NOW, mockupPack } from '../../support/pack-fixtures.ts';
import { showList } from '../../support/pack-list.ts';
import { steeredClock } from '../../support/timers.ts';
import { mockUi, sidePanelRequests, testClock } from '../../support/ui-doubles.tsx';

mockUi();
const { createPanel } = await import('../../../../app/views/pack-panel.tsx');

/**
 * WHERE "OPEN CHAT" AND "REPLY" LAND. The address comes from the shell's own route table, built here from the screens the
 * shell registers for a push tap (`PUSH_TAP_SCREENS`: Conversation's `chat` is `ferrets/:ferret/chat`, pinned beside the
 * manifest), and what a tap opens is parsed back through that same table — so a path the app does not register fails here.
 */
const routes = routeTable(PUSH_TAP_SCREENS);
const hrefOf = (daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) => {
  const ref = PUSH_TAP_SCREENS.find(candidate => candidate.plugin === plugin && candidate.id === screen);
  return ref === undefined ? undefined : routes.href(ref, params, daemon);
};

const Shell = ({ children, screens = true }: { readonly children: ReactNode; readonly screens?: boolean }) => (
  <RouterProvider screens={PUSH_TAP_SCREENS}>
    <ScreenHrefProvider href={screens ? hrefOf : () => undefined}>{children}</ScreenHrefProvider>
  </RouterProvider>
);

const client = (daemon: string, table: PackTable = mockupPack()) => ({
  daemon,
  call: async (route: string) => (route.endsWith('/pack/events') ? mockupEvents() : table),
});

const withWidth = async (width: number, run: () => Promise<void>): Promise<void> => {
  const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  try {
    await run();
  } finally {
    restoreRect();
  }
};
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};
const click = async (element: Element | null | undefined): Promise<void> => {
  await act(async () => {
    (element as HTMLElement).click();
  });
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
  window.history.pushState({}, '', '/');
});

const draw = (daemon: string, screens = true) => {
  const Panel = createPanel(client(daemon) as never) as unknown as ComponentType<{ subject?: string }>;
  return (
    <Shell screens={screens}>
      <Panel subject="f-mara" />
    </Shell>
  );
};
/** What the address bar holds, read back through the shell's route table. */
const landed = () => routes.parse(window.location.pathname);
const chatOf = (daemon: string, ferret: string) => ({
  kind: 'screen',
  daemon,
  params: { ferret },
  screen: { plugin: 'conversation', id: 'chat' },
});

describe('Open chat and Reply open the registered Conversation page of the machine the Pack was read from', () => {
  it('opens /d/<machine>/ferrets/<id>/chat from the graph', async () => {
    view = await mount(draw('laptop'));
    await settle();
    await click(view.container.querySelector('[data-pack-open="f-tobi"]'));
    expect(window.location.pathname).toBe('/d/laptop/ferrets/f-tobi/chat');
    expect(landed()).toMatchObject(chatOf('laptop', 'f-tobi'));
  });
  it('opens it from the ledger on the same machine', async () => {
    view = await mount(draw('laptop'));
    await settle();
    await click(view.container.querySelector('[data-pack-row="f-ines"] .fy-pk-link'));
    expect(landed()).toMatchObject(chatOf('laptop', 'f-ines'));
  });
  it('opens it from the list, Reply included, and from the last-report sheet, on a SECOND machine', async () => {
    await withWidth(390, async () => {
      view = await mount(draw('desktop-2'));
      await settle();
      await showList((view as Mounted).container);
      await click(view.container.querySelector('[data-pack-fold="f-tobi"]'));
      await click(
        [...view.container.querySelectorAll('[data-node="f-wren"] button')].find(node => node.textContent === 'Reply'),
      );
      expect(window.location.pathname).toBe('/d/desktop-2/ferrets/f-wren/chat');
      expect(landed()).toMatchObject(chatOf('desktop-2', 'f-wren'));
      window.history.pushState({}, '', '/');
      await click(view.container.querySelector('[data-pack-said="f-wren"]'));
      const sheet = view.container.querySelector('[data-pack-sheet="f-wren"]');
      const buttons = [...(sheet?.querySelectorAll('button') ?? [])];
      await click(buttons.find(node => node.textContent === 'Reply'));
      expect(landed()).toMatchObject(chatOf('desktop-2', 'f-wren'));
      window.history.pushState({}, '', '/');
      // Opening the chat closes the sheet, so it is opened again for the second button.
      expect(view.container.querySelector('[data-pack-sheet]')).toBeNull();
      await click(view.container.querySelector('[data-pack-said="f-wren"]'));
      const again = [...(view.container.querySelector('[data-pack-sheet="f-wren"]')?.querySelectorAll('button') ?? [])];
      await click(again.find(node => node.textContent === 'Open chat'));
      expect(landed()).toMatchObject(chatOf('desktop-2', 'f-wren'));
    });
  });
  it('asks the shell to take the side column back to the chat when the chat opened is this same ferret’s', async () => {
    sidePanelRequests.length = 0;
    view = await mount(draw('laptop'));
    await settle();
    await click(view.container.querySelector('[data-pack-open="f-tobi"]'));
    expect(sidePanelRequests).toEqual([]);
    await click(view.container.querySelector('[data-pack-open="f-mara"]'));
    expect(sidePanelRequests).toEqual([{ daemon: 'laptop', ferret: 'f-mara', panelId: 'chat' }]);
  });
  it('says so, and goes nowhere, when no installed plugin declares a chat page', async () => {
    view = await mount(draw('laptop', false));
    await settle();
    await showList((view as Mounted).container);
    // With no page to go to a name is plain text, not a link that opens nothing; Reply is where the press lands.
    expect(view.container.querySelector('[data-pack-open]')).toBeNull();
    await click(view.container.querySelector('[data-pack-fold="f-tobi"]'));
    await click(
      [...view.container.querySelectorAll('[data-node="f-wren"] button')].find(node => node.textContent === 'Reply'),
    );
    expect(window.location.pathname).toBe('/');
    expect(view.container.querySelector('[data-pack-unlinked]')?.textContent).toContain('no chat page');
  });
  it('clears that sentence once a chat opens', async () => {
    let installed = false;
    const Panel = createPanel(client('laptop') as never) as unknown as ComponentType<{ subject?: string }>;
    const toggling = (on: boolean) => (
      <RouterProvider screens={PUSH_TAP_SCREENS}>
        <ScreenHrefProvider href={on ? hrefOf : () => undefined}>
          <Panel subject="f-mara" />
        </ScreenHrefProvider>
      </RouterProvider>
    );
    const reply = () =>
      [...(view?.container.querySelectorAll('[data-node="f-wren"] button') ?? [])].find(
        node => node.textContent === 'Reply',
      );
    view = await mount(toggling(installed));
    await settle();
    await showList((view as Mounted).container);
    await click(view.container.querySelector('[data-pack-fold="f-tobi"]'));
    await click(reply());
    expect(view.container.querySelector('[data-pack-unlinked]')).not.toBeNull();
    installed = true;
    await view.render(toggling(installed));
    await click(reply());
    expect(view.container.querySelector('[data-pack-unlinked]')).toBeNull();
    expect(landed()).toMatchObject(chatOf('laptop', 'f-wren'));
  });
});

describe('chatTarget', () => {
  it('has no address for a client the shell recorded no machine for', async () => {
    const { chatTarget } = await import('../../../../app/lib/chat-link.ts');
    expect(chatTarget(hrefOf, undefined, 'f-tobi')).toBeUndefined();
    expect(chatTarget(hrefOf, 'laptop', 'f t')).toBe('/d/laptop/ferrets/f%20t/chat');
  });
});

/** A form on the page that holds typed words: it reports itself unsaved, as the routing card does. */
function DirtyForm() {
  useReportUnsaved(true);
  return <p>typed words</p>;
}

describe('a ferret’s name on the Pack page', () => {
  it('goes to its chat through the router, and the page is NOT loaded again (a voice call goes on)', async () => {
    const reload = spyOn(window.location, 'assign').mockImplementation(() => undefined);
    const memory = window as unknown as { __kept?: string };
    memory.__kept = 'a call in progress';
    view = await mount(draw('laptop'));
    await settle();
    const link = view.container.querySelector('[data-pack-open="f-tobi"]');
    expect(link?.tagName).toBe('A');
    expect(link?.getAttribute('href')).toBe('/d/laptop/ferrets/f-tobi/chat');
    await click(link);
    expect(landed()).toMatchObject(chatOf('laptop', 'f-tobi'));
    expect(reload).not.toHaveBeenCalled();
    expect(memory.__kept).toBe('a call in progress');
    reload.mockRestore();
  });
  it('asks "Leave without saving?" before leaving unsaved words: Stay keeps the page, Leave goes', async () => {
    view = await mount(
      <UnsavedChangesGuard>
        <DirtyForm />
        {draw('laptop')}
      </UnsavedChangesGuard>,
    );
    await settle();
    await click(view.container.querySelector('[data-pack-open="f-tobi"]'));
    expect(document.body.textContent).toContain('Leave without saving?');
    expect(window.location.pathname, 'nothing left yet').toBe('/');
    const press = async (word: string) =>
      act(async () => {
        [...document.body.querySelectorAll<HTMLElement>('button')].find(button => button.textContent === word)?.click();
      });
    await press('Stay');
    expect(window.location.pathname).toBe('/');
    await click(view.container.querySelector('[data-pack-open="f-tobi"]'));
    await press('Leave');
    expect(window.location.pathname).toBe('/d/laptop/ferrets/f-tobi/chat');
  });
});
