/**
 * THE AGENDA'S RUNTIME FOR ONE MACHINE: its identity from the client the shell built, the lists it re-reads when Asks says
 * something changed or the event feed comes back, and what it lets go of when it is disposed.
 */
import { describe, expect, test } from 'bun:test';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { noteClientDaemon } from '@ferretry/app/testing';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { createAgendaRuntime, type RuntimeClient } from '../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import { AGENDA_QUERY } from '../../../app/lib/ask-find.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { putAside } from '../../../app/lib/put-aside.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { flush } from '../../support/app/outbox-harness.ts';

const D = 'daemon-a' as never;

/** A client over the ask world with the transport a runtime listens to. */
const build = (withFeed = true) => {
  const world = askWorld({ '': page([row(1)]) });
  const handlers: { event: unknown; run: () => void }[] = [];
  const released: unknown[] = [];
  const listeners = new Set<(live: boolean) => void>();
  let live = false;
  const client: RuntimeClient = {
    ...world.client(),
    subscribe: ((event: unknown, run: () => void) => {
      handlers.push({ event, run });
      return () => void released.push(event);
    }) as never,
    ...(withFeed
      ? {
          feed: {
            isLive: () => live,
            subscribeLive: (listener: (live: boolean) => void) => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          } as never,
        }
      : {}),
  };
  noteClientDaemon(client, 'daemon-a');
  let clock = 0;
  const environment = { now: () => (clock += 5_000), schedule: () => () => undefined };
  const store = new AskStore();
  const answers = new AgendaAnswers(
    store,
    () => client,
    () => undefined,
    {
      backend: new MemoryAgendaOutboxBackend(),
      locks: null,
    },
  );
  const runtime = createAgendaRuntime(client, store, answers, environment);
  const lists = () => world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks').length;
  const goLive = (next: boolean) => {
    live = next;
    for (const listener of listeners) listener(next);
  };
  return { world, client, runtime, store, handlers, released, listeners, lists, goLive, answers };
};

describe('a runtime', () => {
  test('is for the machine its client was made for, and for “this machine” when the shell did not make the client', () => {
    const t = build();
    expect(t.runtime.connection.daemonId as string).toBe('daemon-a');
    expect(t.runtime.client).toBe(t.client);
    expect(t.runtime.store).toBe(t.store);
    expect(t.runtime.answers).toBe(t.answers);
    expect(t.runtime.name).toBe('This machine');
    const bare = createAgendaRuntime({ ...askWorld().client() }, t.store, t.answers);
    expect(bare.connection.daemonId as string).toBe('this');
    bare.dispose();
    t.runtime.dispose();
    t.answers.outbox.stop();
  });

  test('takes the items of a ferret that is being stopped off its lists, and reads them again once that is over', async () => {
    const t = build();
    const shown = () => t.store.list(D, AGENDA_QUERY).rows.length;
    const release = t.store.retain(D, AGENDA_QUERY);
    await t.store.read(D, t.client, AGENDA_QUERY);
    expect(shown()).toBe(1);
    // Another machine's ferret of the same id changes nothing here.
    putAside.put('daemon-b' as never, 'ferret-1')(false);
    const end = putAside.put(D, 'ferret-1');
    expect(shown()).toBe(0);
    const before = t.lists();
    end(false);
    await flush();
    expect(t.lists()).toBe(before + 1);
    expect(shown()).toBe(1);
    release();
    t.runtime.dispose();
    putAside.put(D, 'ferret-1')(false);
    await flush();
    expect(t.lists()).toBe(before + 1);
    t.answers.outbox.stop();
  });

  test('reaches the machine’s own client through its clear port, and no other machine’s', () => {
    const t = build();
    expect(t.runtime.clearPort.clientFor({ daemonId: D } as never)).toBe(t.client);
    expect(t.runtime.clearPort.clientFor({ daemonId: 'elsewhere' } as never)).toBeUndefined();
    t.runtime.dispose();
  });
});

describe('what it re-reads', () => {
  test('every list of the machine when Asks says something changed', async () => {
    const t = build();
    await t.store.read(D, t.client, AGENDA_QUERY);
    expect(t.handlers.map(each => each.event)).toEqual([AsksChangedV2]);
    const before = t.lists();
    t.handlers[0]?.run();
    await flush();
    expect(t.lists()).toBe(before + 1);
    t.runtime.refresh();
    await flush();
    expect(t.lists()).toBe(before + 2);
    t.runtime.dispose();
  });

  test('every list when the event feed comes live after being away, and not when it never left', async () => {
    const t = build();
    await t.store.read(D, t.client, AGENDA_QUERY);
    const before = t.lists();
    t.goLive(true);
    await flush();
    expect(t.lists()).toBe(before + 1);
    t.goLive(true);
    await flush();
    expect(t.lists()).toBe(before + 1);
    t.goLive(false);
    t.goLive(true);
    await flush();
    expect(t.lists()).toBe(before + 2);
    t.runtime.dispose();
  });

  test('a feed already live when the runtime was made has not been away', async () => {
    const t = build();
    t.runtime.dispose();
    const world = askWorld({ '': page([row(1)]) });
    const listeners = new Set<(live: boolean) => void>();
    const client: RuntimeClient = {
      ...world.client(),
      feed: {
        isLive: () => true,
        subscribeLive: (listener: (live: boolean) => void) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      } as never,
    };
    const store = new AskStore();
    const runtime = createAgendaRuntime(client, store, t.answers, { now: () => 1e9, schedule: () => () => undefined });
    await store.read(D, client, AGENDA_QUERY);
    const before = world.daemon.asked.length;
    for (const listener of listeners) listener(true);
    await flush();
    expect(world.daemon.asked).toHaveLength(before);
    runtime.dispose();
  });

  test('works over a client with no events at all', async () => {
    const world = askWorld();
    const { subscribe: _gone, ...quiet } = world.client();
    const t = build(false);
    const runtime = createAgendaRuntime(quiet, t.store, t.answers);
    runtime.dispose();
    t.runtime.dispose();
  });
});

describe('disposing', () => {
  test('lets go of the transport events and the feed, and reads nothing after', async () => {
    const t = build();
    await t.store.read(D, t.client, AGENDA_QUERY);
    expect(t.listeners.size).toBe(1);
    t.runtime.dispose();
    expect(t.released).toEqual([AsksChangedV2]);
    expect(t.listeners.size).toBe(0);
    const before = t.lists();
    t.runtime.refresh();
    t.handlers[0]?.run();
    await flush();
    expect(t.lists()).toBe(before);
    t.runtime.dispose();
    expect(t.released).toEqual([AsksChangedV2]);
  });
});
