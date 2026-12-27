/** The three hooks a screen reads asks through: one list, one ask, and what waits on the owner across machines. */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { renderToString } from 'react-dom/server';
import { IDLE_PAGES, useAskList } from '../../../app/hooks/use-ask-list.ts';
import { useAsk } from '../../../app/hooks/use-ask.ts';
import { useNextItem } from '../../../app/hooks/use-next-item.ts';
import { type MachineNeeds, useNeedsYou } from '../../../app/hooks/use-needs-you.ts';
import { AGENDA_QUERY, ferretQuery, ME_QUERY } from '../../../app/lib/ask-find.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';
import { listRequests, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** A read the test releases by hand. */
const deferred = () => {
  let release: () => void = () => undefined;
  const promise = new Promise<void>(resolve => (release = resolve));
  return { promise, release };
};

const D2 = 'fy_daemon_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('useAskList', () => {
  const probe = (runtime: AgendaRuntime, options?: { names?: boolean }, query = AGENDA_QUERY) => {
    const seen: { current: ReturnType<typeof useAskList> | undefined } = { current: undefined };
    const Probe = () => {
      seen.current = useAskList(runtime, query, options);
      return null;
    };
    return { seen, Probe };
  };

  it('reads the first page, then the idle walk, then the ferret names, each after the one before', async () => {
    const world = askWorld({ '': page([row(1)], 'c1'), c1: page([row(2)]) });
    const table = tableOf(world);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const { seen, Probe } = probe(table.runtime);
    mounted = await mount(<Probe />);
    await spin();
    expect(seen.current?.list.rows.map(r => String(r.id))).toEqual(['A1', 'A2']);
    expect(seen.current?.names.get('ferret-1')?.callsign).toBe('Ms-98');
    expect(table.routes).toEqual(['GET /v1/agenda/asks', 'GET /v1/agenda/asks', 'GET /v1/ferrets']);
    expect(IDLE_PAGES).toBe(3);
  });

  it('does not read the names for a view that asks for none', async () => {
    const table = tableOf(askWorld({ '': page([row(1)]) }));
    const { Probe } = probe(table.runtime, { names: false });
    mounted = await mount(<Probe />);
    await spin();
    expect(table.routes).not.toContain('GET /v1/ferrets');
  });

  it('reads a list again for a different query, but not for a new object of the same query', async () => {
    const table = tableOf(askWorld({ '': page([row(1)]) }));
    const { seen, Probe } = probe(table.runtime, { names: false });
    mounted = await mount(<Probe />);
    await spin();
    expect(listRequests(table)).toBe(1);
    await mounted.render(<Probe />);
    await spin();
    expect(listRequests(table)).toBe(1);
    const other = probe(table.runtime, { names: false }, ferretQuery('ferret-1'));
    await mounted.render(<other.Probe />);
    await spin();
    expect(listRequests(table)).toBe(2);
    expect(other.seen.current?.list.rows.map(r => String(r.id))).toEqual(['A1']);
    expect(seen.current).toBeDefined();
  });

  it('“more” reads one more page on demand', async () => {
    const world = askWorld({
      '': page([row(1)], 'c1'),
      c1: page([row(2)], 'c2'),
      c2: page([row(3)], 'c3'),
      c3: page([row(4)], 'c4'),
      c4: page([row(5)]),
    });
    const table = tableOf(world);
    const { seen, Probe } = probe(table.runtime, { names: false });
    mounted = await mount(<Probe />);
    await spin();
    expect(listRequests(table)).toBe(1 + IDLE_PAGES);
    await interact(() => seen.current?.more());
    await spin();
    expect(seen.current?.list.rows).toHaveLength(5);
  });

  it('draws the held page without a request for the server snapshot', () => {
    const table = tableOf(askWorld({ '': page([row(1)]) }));
    const { seen, Probe } = probe(table.runtime);
    renderToString(<Probe />);
    expect(seen.current?.list.rows).toEqual([]);
    expect(seen.current?.names.size).toBe(0);
  });

  it('swallows a failed read, and does nothing more once the screen is gone', async () => {
    const table = tableOf(askWorld({ '': page([row(1)], 'c1'), c1: page([row(2)]) }));
    const gate = deferred();
    (table.runtime.store as { read: unknown }).read = async () => await gate.promise;
    const { Probe } = probe(table.runtime);
    mounted = await mount(<Probe />);
    await mounted.unmount();
    mounted = null;
    gate.release();
    await spin();
    // No walk and no names read for a screen that has unmounted.
    expect(listRequests(table)).toBe(0);
    expect(table.routes).not.toContain('GET /v1/ferrets');

    const failing = tableOf(askWorld({ '': page([row(1)]) }));
    (failing.runtime.store as { read: unknown }).read = async () => {
      throw new Error('store broke');
    };
    const again = probe(failing.runtime);
    mounted = await mount(<again.Probe />);
    await spin();
    expect(again.seen.current?.list.rows).toEqual([]);
  });
});

describe('useNextItem', () => {
  it('reads ahead the next item of the chat’s ferret, never one of another ferret', async () => {
    // A1 and A3 are ferret-1's, A2 is ferret-2's: after A1 the Inbox goes on to A2, a chat of ferret-1 to A3.
    const rows = [row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' }), row(3, { from: 'ferret-1' })];
    const world = askWorld({ '': page(rows) });
    for (const n of [1, 2, 3]) world.daemon.asks[`A${n}`] = full(n);
    const table = tableOf(world);
    const seen: { current: (() => { id: string } | undefined) | undefined } = { current: undefined };
    const Probe = ({ ferret }: { readonly ferret?: string }) => {
      seen.current = useNextItem(table.runtime, 'A1', ferret) as never;
      return null;
    };
    mounted = await mount(<Probe ferret="ferret-1" />);
    await spin();
    const readAhead = () =>
      table.world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks/:ask').map(each => each.params?.ask);
    expect(readAhead()).toEqual(['A3']);
    expect(String(seen.current?.()?.id)).toBe('A3');
    // Opened from the Inbox too (the owner, 2026-12-26: "clicking enter should NOT go to another agenda of another ferret"): the next one of the
    // ferret of the item just answered. Only Answer quickly goes across ferrets.
    await mounted.render(<Probe />);
    await spin();
    expect(String(seen.current?.()?.id)).toBe('A3');
    expect(readAhead()).toEqual(['A3']);
  });

  it('never goes to another ferret: an item that is not in the open list has no next item, and one that left it is remembered', async () => {
    const rows = [row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' }), row(3, { from: 'ferret-1' })];
    const world = askWorld({ '': page(rows) });
    for (const n of [1, 2, 3]) world.daemon.asks[`A${n}`] = full(n);
    const table = tableOf(world);
    const seen: { current: (() => { id: string } | undefined) | undefined } = { current: undefined };
    const Probe = ({ current }: { readonly current: string }) => {
      seen.current = useNextItem(table.runtime, current) as never;
      return null;
    };
    // Not in the list (a link opened before the list was read, an item past the first rows): nobody known, so no next item, never another ferret's.
    mounted = await mount(<Probe current="A9" />);
    await spin();
    expect(seen.current?.()).toBeUndefined();
    // In the list: the next one of its own ferret. Then it leaves the list (a yes on a card closes it): the ferret is remembered.
    await mounted.render(<Probe current="A1" />);
    await spin();
    expect(String(seen.current?.()?.id)).toBe('A3');
    (table.runtime.store as { list: unknown }).list = () => ({ rows: [rows[1], rows[2]] });
    expect(String(seen.current?.()?.id)).toBe('A3');
  });
});

describe('useAsk', () => {
  const probe = (runtime: AgendaRuntime, id: string) => {
    const seen: { current: ReturnType<typeof useAsk> | undefined } = { current: undefined };
    const Probe = () => {
      seen.current = useAsk(runtime, id);
      return null;
    };
    return { seen, Probe };
  };

  it('is reading, then the whole ask; the held row draws before it', async () => {
    const world = askWorld({ '': page([row(1, { title: 'Held' })]) });
    world.daemon.asks.A1 = full(1, { title: 'Whole' });
    const table = tableOf(world);
    await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
    const { seen, Probe } = probe(table.runtime, 'A1');
    mounted = await mount(<Probe />);
    await spin();
    expect(seen.current?.row?.title).toBe('Held');
    expect(seen.current?.read.kind).toBe('ready');
  });

  it('is gone for an ask the machine does not have, failed for a read that failed otherwise', async () => {
    const world = askWorld();
    const table = tableOf(world);
    const gone = probe(table.runtime, 'A7');
    mounted = await mount(<gone.Probe />);
    await spin();
    expect(gone.seen.current?.read.kind).toBe('gone');
    expect(gone.seen.current?.row).toBeUndefined();
    world.daemon.asks.A8 = { not: 'an ask' } as never;
    const failed = probe(table.runtime, 'A8');
    await mounted.render(<failed.Probe />);
    await spin();
    expect(failed.seen.current?.read.kind).toBe('failed');
  });

  it('reads the whole ask again on reload, and when its row moves', async () => {
    const world = askWorld({ '': page([row(1)]) });
    world.daemon.asks.A1 = full(1);
    const table = tableOf(world);
    const { seen, Probe } = probe(table.runtime, 'A1');
    const asks = () => world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks/:ask').length;
    mounted = await mount(<Probe />);
    await spin();
    expect(asks()).toBe(1);
    await interact(() => seen.current?.reload());
    await spin();
    expect(asks()).toBe(2);
    // The list says the ask was re-worded: the page reads it whole again.
    world.daemon.pages[''] = page([row(1, { title: 'Re-worded' })]);
    await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
    await table.store.refresh(table.runtime.connection.daemonId, table.runtime.client);
    await spin();
    expect(asks()).toBe(3);
  });

  it('does not set a read that finished after the page left', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1);
    const table = tableOf(world);
    const gate = deferred();
    const call = table.runtime.client.call;
    (table.runtime.client as { call: unknown }).call = async (...args: unknown[]) => {
      await gate.promise;
      return await (call as (...a: unknown[]) => Promise<unknown>)(...args);
    };
    const { seen, Probe } = probe(table.runtime, 'A1');
    mounted = await mount(<Probe />);
    await mounted.unmount();
    mounted = null;
    gate.release();
    await spin();
    expect(seen.current?.read.kind).toBe('reading');
  });

  it('draws the held row, and reads, for the server snapshot', () => {
    const table = tableOf(askWorld());
    const { seen, Probe } = probe(table.runtime, 'A1');
    renderToString(<Probe />);
    expect(seen.current?.row).toBeUndefined();
    expect(seen.current?.read.kind).toBe('reading');
  });
});

describe('useNeedsYou', () => {
  const probe = (runtimes: readonly AgendaRuntime[]) => {
    const seen: { current: readonly MachineNeeds[] | undefined; renders: number } = { current: undefined, renders: 0 };
    const Probe = () => {
      seen.current = useNeedsYou(runtimes);
      seen.renders += 1;
      return null;
    };
    return { seen, Probe };
  };

  it('reads each machine’s own two “me” lists once, the held pages first, then its ferret names', async () => {
    const a = tableOf(askWorld({ '': page([row(1)]) }));
    const b = tableOf(askWorld({ '': page([row(2)]) }), D2);
    a.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const runtimes = [a.runtime, b.runtime];
    const { seen, Probe } = probe(runtimes);
    mounted = await mount(<Probe />);
    await spin();
    expect(seen.current?.map(n => n.runtime)).toEqual(runtimes);
    expect(seen.current?.map(n => n.list.rows.map(r => String(r.id)))).toEqual([['A1'], ['A2']]);
    expect(seen.current?.[0]?.names.get('ferret-1')?.callsign).toBe('Ms-98');
    const query = (t: typeof a) => t.world.daemon.asked.find(each => each.route === 'GET /v1/agenda/asks')?.query;
    expect(query(a)).toEqual({ in: 'me', limit: '25', requests: 'none', sort: '-at', state: 'open' });
    expect(ME_QUERY.in).toBe('me');
    expect(listRequests(a)).toBe(2);
    expect(listRequests(b)).toBe(2);
  });

  it('answers the same value while no machine’s list or names moved, so a panel does not redraw', async () => {
    const a = tableOf(askWorld({ '': page([row(1)]) }));
    const { seen, Probe } = probe([a.runtime]);
    mounted = await mount(<Probe />);
    await spin();
    const settled = seen.current;
    const renders = seen.renders;
    await mounted.render(<Probe />);
    await spin();
    expect(seen.current).toBe(settled);
    expect(seen.renders).toBe(renders + 1);
    // A machine's list moving is a new answer.
    await a.store.refresh(a.runtime.connection.daemonId, a.runtime.client);
    await spin();
    expect(seen.current).not.toBe(settled);
  });

  it('swallows a machine whose read fails, and reads no names for a panel that is gone', async () => {
    const a = tableOf(askWorld({ '': page([row(1)]) }));
    const gate = deferred();
    (a.runtime.store as { read: unknown }).read = async () => await gate.promise;
    const { Probe } = probe([a.runtime]);
    mounted = await mount(<Probe />);
    await mounted.unmount();
    mounted = null;
    gate.release();
    await spin();
    expect(a.routes).not.toContain('GET /v1/ferrets');

    const b = tableOf(askWorld({ '': page([row(1)]) }));
    (b.runtime.store as { read: unknown }).read = async () => {
      throw new Error('store broke');
    };
    const again = probe([b.runtime]);
    mounted = await mount(<again.Probe />);
    await spin();
    expect(again.seen.current?.[0]?.list.rows).toEqual([]);
  });

  it('answers the empty list for no machines, on the server too', () => {
    const { seen, Probe } = probe([]);
    renderToString(<Probe />);
    expect(seen.current).toEqual([]);
  });
});
