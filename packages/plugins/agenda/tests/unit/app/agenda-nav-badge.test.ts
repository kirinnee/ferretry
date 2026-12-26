/**
 * THE AGENDA DOOR'S COUNT: this machine's share of the number on the nav entry — the asks on the owner's turn, from ONE Find
 * page, never counted from a page this device only holds, and kept across a fresh read.
 */
import { describe, expect, it } from 'bun:test';
import { inboxBadgeOf } from '../../../app/lib/agenda-nav-badge.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';

const immediate = {
  now: () => Date.now(),
  schedule: (run: () => void) => {
    setTimeout(run, 0);
    return () => undefined;
  },
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const scripted = (body: (requests: string | undefined) => ReturnType<typeof page>, feed = true) => {
  const listeners = new Set<(payload: unknown) => void>();
  const client = {
    ...askWorld().client(),
    conditional: async (
      _route: string,
      _params: unknown,
      init?: { readonly query?: Readonly<Record<string, string>> },
    ) => ({
      status: 200,
      etag: `"${Math.random()}"`,
      body: body(init?.query?.requests),
    }),
    ...(feed
      ? {
          subscribe: ((_event: unknown, listener: (payload: unknown) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          }) as never,
        }
      : { subscribe: undefined }),
  } as never;
  return {
    client,
    listeners,
    announce: () => {
      for (const listener of listeners) listener({});
    },
  };
};

describe('the Agenda door’s count', () => {
  it('reads nothing until the shell subscribes, and says 0 meanwhile', () => {
    const daemon = scripted(() => page([row(1)]));
    const badge = inboxBadgeOf(daemon.client, immediate);
    expect(badge.count()).toBe(0);
    expect(daemon.listeners.size).toBe(0);
  });

  it('counts the Requests that wait too, each once, from a list of their own: a sign-in that ended is a notice and still counts', async () => {
    const daemon = scripted(requests =>
      requests === 'only'
        ? page(
            [
              row(7, { type: 'notice', request: 'own', requestKey: 'a'.repeat(16) }),
              row(8, { request: 'twin', requestKey: 'a'.repeat(16) }),
              row(9, { type: 'input', request: 'own' }),
            ],
            'more',
          )
        : page([row(1)], null),
    );
    const badge = inboxBadgeOf(daemon.client, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect(badge.count()).toBe(3);
    expect(badge.partial(), 'more Requests wait than were read').toBe(true);
    stop();
  });

  it('counts the asks on the owner’s turn, not a notice or an ask resting on its ferret', async () => {
    const daemon = scripted(() =>
      page([row(1), row(2), row(3, { type: 'notice' }), row(4, { waiting: 'ferret' })], null),
    );
    const badge = inboxBadgeOf(daemon.client, immediate);
    let heard = 0;
    const stop = badge.subscribe(() => (heard += 1));
    await settle();
    expect(badge.count()).toBe(2);
    expect(heard).toBeGreaterThan(0);
    stop();
  });

  it('is 0 with only a topic open, whoever its row says it waits on: the number on the menu and on its icon', async () => {
    const daemon = scripted(() => page([row(1, { type: 'topic', waiting: 'ferret' }), row(2, { type: 'topic' })]));
    const badge = inboxBadgeOf(daemon.client, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect(badge.count()).toBe(0);
    stop();
  });

  it('takes the machine’s own exact count when its page gives one', async () => {
    const daemon = scripted(() => page([row(1)], 'c2', { total: { n: 40, exact: true } } as never));
    const badge = inboxBadgeOf(daemon.client, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    // A first page with more behind it is not "the whole": only a page that ends, or the machine's own count, is counted.
    expect(badge.count()).toBe(40);
    stop();
  });

  it('says a count is a floor when more pages wait and the machine gave no exact count, and exact once it ends', async () => {
    let more: string | null = 'c2';
    const daemon = scripted(() => page([row(1), row(2)], more));
    const badge = inboxBadgeOf(daemon.client, immediate);
    expect(badge.partial()).toBe(false);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect([badge.count(), badge.partial()]).toEqual([2, true]);
    more = null;
    daemon.announce();
    await settle();
    expect([badge.count(), badge.partial()]).toEqual([2, false]);
    stop();
  });

  it('counts a notice that waits for a Got it, and reads on past rows that do not count, so the number is exact', async () => {
    const client = {
      ...askWorld().client(),
      conditional: async (_route: string, _params: unknown, init?: { query?: Record<string, string> }) => {
        const body =
          init?.query?.requests === 'only'
            ? page([], null)
            : init?.query?.cursor === undefined
              ? page(
                  [row(1, { type: 'notice', noticeAs: 'counts' }), row(2, { type: 'notice', noticeAs: 'old' })],
                  'c2',
                )
              : page([row(3), row(4, { type: 'notice', noticeAs: 'told' })], null);
        return { status: 200, etag: JSON.stringify(init?.query ?? {}), body };
      },
    };
    const badge = inboxBadgeOf(client as never, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect([badge.count(), badge.partial()]).toEqual([2, false]);
    stop();
  });

  it('reads a few more pages when the first holds nobody on the owner’s turn, so a notice-only page is not a false nothing', async () => {
    const asked: (string | undefined)[] = [];
    const client = {
      ...askWorld().client(),
      conditional: async (_route: string, _params: unknown, init?: { query?: Record<string, string> }) => {
        // The Requests are a read of their own, and there are none.
        if (init?.query?.requests === 'only') return { status: 200, etag: '"none"', body: page([], null) };
        asked.push(init?.query?.cursor);
        const cursor = init?.query?.cursor;
        const body =
          cursor === undefined
            ? page([row(1, { type: 'notice' })], 'c2')
            : cursor === 'c2'
              ? page([row(2, { type: 'notice' })], 'c3')
              : page([row(3)], null);
        return { status: 200, etag: `"${cursor}"`, body };
      },
    } as never;
    const badge = inboxBadgeOf(client, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect(asked).toEqual([undefined, 'c2', 'c3']);
    expect([badge.count(), badge.partial()]).toEqual([1, false]);
    stop();
  });

  it('keeps the last whole count while a fresh read is made, and reads again when an ask changes', async () => {
    let rows = [row(1), row(2)];
    const daemon = scripted(() => page(rows, null));
    const badge = inboxBadgeOf(daemon.client, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect(badge.count()).toBe(2);
    stop();
    rows = [row(1)];
    const again = badge.subscribe(() => undefined);
    expect(badge.count()).toBe(2);
    daemon.announce();
    await settle();
    expect(badge.count()).toBe(1);
    again();
  });

  it('shares one read between its subscribers and lets go when the last one does, once', async () => {
    const daemon = scripted(() => page([row(1)], null));
    const badge = inboxBadgeOf(daemon.client, immediate);
    const a = badge.subscribe(() => undefined);
    const b = badge.subscribe(() => undefined);
    await settle();
    expect(daemon.listeners.size).toBe(1);
    a();
    a();
    expect(daemon.listeners.size).toBe(1);
    b();
    expect(daemon.listeners.size).toBe(0);
  });

  it('counts with no event feed at all, and never counts a page that failed', async () => {
    const quiet = inboxBadgeOf(scripted(() => page([row(1)], null), false).client, immediate);
    const stopQuiet = quiet.subscribe(() => undefined);
    await settle();
    expect(quiet.count()).toBe(1);
    stopQuiet();
    const failing = inboxBadgeOf(
      {
        ...askWorld().client(),
        conditional: async () => {
          throw new Error('down');
        },
      } as never,
      immediate,
    );
    const stop = failing.subscribe(() => undefined);
    await settle();
    expect(failing.count()).toBe(0);
    stop();
  });
});
