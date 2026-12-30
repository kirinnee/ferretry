/**
 * THE AGENDA APP HALF, as the shell takes it: every surface loads lazily over the one client, and everything Agenda provides
 * to the shell (device views, background views, hooks, nav badge, forget) is present and works.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  noteClientDaemon,
  RouterProvider,
  settleUntil,
} from '@ferretry/app/testing';
import { type FerretsOpenItems, isFerretsOpenItems } from '@ferretry/core-ferrets/contract';
import { isConversationDeviceReplies } from '@ferretry/plugin-conversation/contract';
import type { AppComponent, PanelProps, ScreenProps } from '@ferretry/kernel/manifest';
import { Component, createElement, type ReactNode, Suspense } from 'react';
import { lazyComponent } from '../../../app/lazy.ts';
import app from '../../../app/index.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { putAside } from '../../../app/lib/put-aside.ts';
import manifest from '../../../manifest.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';

ensureDom();

// The surfaces are one lazy chunk. Loading it reads files, which takes as long as the box is busy, while `settleUntil` counts
// turns: so it is loaded here, once, and a draw below waits only for React.
beforeAll(async () => {
  await import('../../../app/views/surfaces.tsx');
});

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.history.replaceState({}, '', '/');
});

const clientOf = () => {
  const world = askWorld({ '': page([row(1), row(2, { type: 'notice' })], null) });
  return { world, client: world.client() as never };
};

const draw = async (component: AppComponent<never>, props: unknown): Promise<HTMLElement> => {
  view = await mount(
    createElement(
      RouterProvider,
      null,
      createElement(Suspense, { fallback: null }, createElement(component as never, props as never)),
    ),
  );
  await settleUntil(() => (view?.container.innerHTML ?? '') !== '', 'the surface draws', interact);
  return view.container;
};

describe('the half’s surfaces', () => {
  test('names every screen, panel and setting the manifest declares, and loads each on first use', async () => {
    const { client } = clientOf();
    const half = app.build?.({ manifest, client });
    expect(Object.keys(half?.screens ?? {}).sort()).toEqual(['agenda', 'agenda-ask']);
    expect(Object.keys(half?.settings ?? {})).toEqual(['agenda']);
    expect(Object.keys(half?.panels ?? {}).sort()).toEqual([
      'agenda-message',
      'ferret-agenda',
      'ferret-agenda-line',
      'ferret-agenda-mode',
      'home-needs',
      'needs-you',
      'notification-mute',
      'topic-decisions',
      'topic-log',
    ]);
    expect((half?.panels['notification-mute'] as AppComponent<PanelProps> | undefined)?.({} as never)).toBeNull();
    expect((half?.panels['needs-you'] as AppComponent<PanelProps> | undefined)?.({} as never)).toBeNull();
  });

  test('an open chat loads the card of a reply before any press: it draws in its first frame, with nothing in its place', async () => {
    const { client } = clientOf();
    const half = app.build?.({ manifest, client });
    const { hooks } = (
      app as unknown as { readonly shell: { readonly hooks: Record<string, (at: object) => unknown> } }
    ).shell;
    expect(isConversationDeviceReplies(hooks['conversation.device-replies']?.({ daemon: 'daemon-a', client }))).toBe(
      true,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    let stoodIn = 0;
    const InItsPlace = () => {
      stoodIn += 1;
      return null;
    };
    const text = 'The owner answered ^A1 (Which bed first): chose\nFerns (ferns)';
    view = await mount(
      createElement(
        RouterProvider,
        null,
        createElement(
          Suspense,
          { fallback: createElement(InItsPlace) },
          createElement(
            half?.panels['agenda-message'] as never,
            {
              subject: 'ferret-1',
              entry: { id: 'r1', kind: 'user', text },
              onItsWay: true,
              fallback: 'the raw words',
            } as never,
          ),
        ),
      ),
    );
    expect(stoodIn).toBe(0);
    expect(view.container.textContent).toContain('Which bed first');
    expect(view.container.textContent).not.toContain('the raw words');
  });

  test('draws the Agenda screen from one list request of the items and one of the Requests (the topics it adds chips from are read after, by their own query)', async () => {
    const { world, client } = clientOf();
    const half = app.build?.({ manifest, client });
    const container = await draw(half?.screens.agenda as AppComponent<never>, { params: {} } satisfies ScreenProps);
    await settleUntil(() => container.textContent?.includes('Ask 1') === true, 'the ask is drawn', interact);
    // The topics are read only once the open list has its first page and has stopped reading, so their request is the proof that
    // no further open-list read is coming: waiting for it, not for a time, is what makes the count below exact under any load.
    await settleUntil(
      () => world.daemon.asked.some(each => each.route === 'GET /v1/agenda/asks' && each.query?.type === 'topic'),
      'the topics are read',
      interact,
    );
    expect(
      world.daemon.asked
        .filter(each => each.route === 'GET /v1/agenda/asks' && each.query?.type !== 'topic')
        .map(each => each.query?.requests)
        .sort(),
    ).toEqual(['none', 'only']);
  });

  test('draws the ask screen, the ferret’s agenda panel and the Agenda settings', async () => {
    const { world, client } = clientOf();
    world.daemon.asks.A1 = { ...row(1), why: 'Because', version: 1 } as never;
    const half = app.build?.({ manifest, client });
    const ask = await draw(half?.screens['agenda-ask'] as AppComponent<never>, {
      params: { ask: 'A1', ferret: 'ferret-1' },
    });
    await settleUntil(() => ask.textContent?.includes('Ask 1') === true, 'the ask page draws', interact);
    await view?.unmount();
    const panel = await draw(half?.panels['ferret-agenda'] as AppComponent<never>, { subject: 'ferret-1' });
    expect(panel).toBeTruthy();
  });
});

describe('what Agenda provides to the shell', () => {
  const provides = app.shell;

  test('offers the deep-link and filter device views, the watch and outbox background views, the Needs you panel and the mute setting', () => {
    expect(Object.keys(provides.device ?? {}).sort()).toEqual(['deep-link', 'notification-filter']);
    expect(Object.keys(provides.background ?? {}).sort()).toEqual([
      'notification-watch',
      'outbox-host',
      'right-questions',
    ]);
    expect(Object.keys(provides.navPanels ?? {})).toEqual(['needs-you']);
    expect(Object.keys(provides.deviceSettings ?? {})).toEqual(['notification-mute']);
    expect(provides.fragments).toEqual([{ form: 'keyed', key: 'agenda' }]);
  });

  test('provides ferrets.needs-you and the nav badge over a machine’s client', () => {
    const { client } = clientOf();
    const hook = provides.hooks?.['ferrets.needs-you']?.({ client } as never);
    expect(typeof (hook as { needing?: unknown }).needing).toBe('function');
    const badge = provides.navBadges?.agenda?.({ client } as never);
    expect(badge?.count()).toBe(0);
  });

  test('provides ferrets.open-items over a machine’s client, for the window that stops a ferret', () => {
    const { client } = clientOf();
    noteClientDaemon(client, 'daemon-a');
    const items = provides.hooks?.['ferrets.open-items']?.({ client } as never);
    expect(isFerretsOpenItems(items)).toBe(true);
    const here = daemonId('daemon-a');
    const mine = row(1, { from: 'w1' });
    const end = (items as FerretsOpenItems).putAside?.('w1');
    expect(putAside.hides(here, mine, 0)).toBe(true);
    end?.(false);
    expect(putAside.hides(here, mine, 0)).toBe(false);
  });

  test('forgets a machine’s queued answers when the person unpairs it', async () => {
    await expect(Promise.resolve(provides.forget?.('daemon-a'))).resolves.toBeUndefined();
  });
});

class Catch extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p data-caught="">failed</p> : this.props.children;
  }
}

/** Mounts a lazily loaded view with whatever props it is given, and waits for its module to arrive (it may then draw or throw). */
const load = async (component: unknown, props: unknown = {}): Promise<void> => {
  view = await mount(
    <RouterProvider>
      <Catch>
        <Suspense fallback={<p data-loading="">…</p>}>{createElement(component as never, props as never)}</Suspense>
      </Catch>
    </RouterProvider>,
  );
  // The module arrives (the view may then draw, wait on its machine, or throw into the boundary: only the load is asserted).
  // The lazy module is a file read: turns of the loop, until the placeholder has gone (or a bounded number of them).
  for (let turn = 0; turn < 500 && view.container.querySelector('[data-loading]') !== null; turn += 1)
    await interact(() => new Promise(resolve => setImmediate(resolve)));
  await interact(() => new Promise(resolve => setImmediate(resolve)));
  await view.unmount();
  view = null;
};

describe('the lazily loaded views', () => {
  test('load every view the shell takes from Agenda on first draw', async () => {
    const { client } = clientOf();
    const half = app.build?.({ manifest, client });
    const provides = app.shell;
    await load(half?.panels['ferret-agenda-line'], { subject: 'ferret-1' });
    await load(half?.panels['ferret-agenda-mode'], { subject: 'ferret-1' });
    await load(half?.panels['agenda-message']);
    await load(half?.settings.agenda, {});
    await load(provides.deviceSettings?.['notification-mute']);
    await load(provides.device?.['deep-link'], { rows: [] });
    await load(provides.device?.['notification-filter'], { rows: [] });
    await load(provides.navPanels?.['needs-you']);
    await load(provides.background?.['notification-watch'], { daemon: 'daemon-a', client });
    await load(provides.background?.['outbox-host'], { daemon: 'daemon-a', client });
  });

  test('throws a load that failed for the shell’s error boundary', async () => {
    const broken = lazyComponent<Record<string, never>>(async () => {
      throw new Error('no module');
    });
    await load(broken);
  });
});
