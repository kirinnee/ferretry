import { describe, expect, test } from 'bun:test';
import type { BusPeer, ProcessKind, ProcessState } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import { HostedRegistry, type RegisteredSupervisor } from '../../../host/hosted/lib/registry.ts';

const KIND = 'tails' as ProcessKind;
const OWNER = 'ferrets' as PluginId;
const OTHER = 'chat' as PluginId;

const supervisor = (state: ProcessState = 'up') => {
  const asked: unknown[] = [];
  const subject: RegisteredSupervisor = {
    peer: (who: unknown) => {
      asked.push(who);
      return { call: async () => ({ ok: true, value: null }) } as unknown as BusPeer<never>;
    },
    status: () => ({ state }) as never,
  };
  return { subject, asked };
};

describe('the hosted registry', () => {
  test('hands a plugin a peer only for the process it owns, made for that plugin as the owner', () => {
    const registry = new HostedRegistry();
    const { subject, asked } = supervisor();
    registry.register(KIND, OWNER, subject);
    const peer = registry.portFor(OWNER).peer('tails');
    expect(peer).toBeDefined();
    void peer?.call('r1' as never, 'x' as never, null as never);
    expect(asked).toEqual([{ caller: OWNER, principal: { kind: 'owner' } }]);
    expect(registry.portFor(OTHER).peer('tails')).toBeUndefined();
    expect(registry.portFor(OWNER).peer('work')).toBeUndefined();
  });

  test('tells a listener the state now and at each change, until it cancels; another plugin hears nothing', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor('starting').subject);
    const heard: ProcessState[] = [];
    const cancel = registry.portFor(OWNER).onState('tails', state => heard.push(state));
    registry.notify(KIND, 'up');
    cancel();
    registry.notify(KIND, 'draining');
    expect(heard).toEqual(['starting', 'up']);
    const stranger: ProcessState[] = [];
    registry.portFor(OTHER).onState('tails', state => stranger.push(state))();
    registry.portFor(OTHER).onState('tails', state => stranger.push(state));
    registry.notify(KIND, 'up');
    expect(stranger).toEqual([]);
  });

  test('a listener that throws does not stop the others; a kind nobody registered notifies nobody', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor().subject);
    const heard: ProcessState[] = [];
    const port = registry.portFor(OWNER);
    let first = true;
    port.onState('tails', () => {
      if (!first) throw new Error('listener bug');
      first = false;
    });
    port.onState('tails', state => heard.push(state));
    registry.notify(KIND, 'restarting');
    registry.notify('work' as ProcessKind, 'up');
    expect(heard).toEqual(['up', 'restarting']);
  });
});

describe('the hosted registry: who owns a kind', () => {
  test('names the owner of a registered kind, and nobody for one that is not', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor().subject);
    expect(registry.ownerOf(KIND)).toBe(OWNER);
    expect(registry.ownerOf('work' as ProcessKind)).toBeUndefined();
  });
});

/** A supervisor whose process can come and go: each `up` is a new engine-like peer that records what it was asked. */
function restartable() {
  const peers: Array<{
    calls: string[];
    events: Map<string, (body: unknown) => void>;
    opened: string[];
    cancelled: string[];
  }> = [];
  let current: BusPeer<never> | undefined;
  let state: ProcessState = 'stopped';
  const subject: RegisteredSupervisor = {
    peer: () => (state === 'up' && current !== undefined ? current : closed()),
    status: () => ({ state }) as never,
  };
  const closed = (): BusPeer<never> =>
    ({
      call: async () => ({ ok: false, error: { code: 'closed', sentence: 'closed' } }),
      cancel: () => undefined,
      onEvent: () => () => undefined,
      open: (_topic: string, _from: unknown, listener: (event: unknown) => void) => {
        listener({ kind: 'end', error: { code: 'closed', sentence: 'closed' } });
        return () => undefined;
      },
    }) as never;
  const up = (registry: HostedRegistry): number => {
    const seen = {
      calls: [] as string[],
      events: new Map<string, (body: unknown) => void>(),
      opened: [] as string[],
      cancelled: [] as string[],
    };
    peers.push(seen);
    current = {
      call: async (_id: string, method: string) => {
        seen.calls.push(method);
        return { ok: true, value: method };
      },
      cancel: (id: string) => seen.cancelled.push(id),
      onEvent: (topic: string, listener: (body: unknown) => void) => {
        seen.events.set(topic, listener);
        return () => void seen.events.delete(topic);
      },
      open: (topic: string) => {
        seen.opened.push(topic);
        return () => undefined;
      },
    } as never;
    state = 'up';
    registry.notify(KIND, 'up');
    return peers.length - 1;
  };
  const down = (registry: HostedRegistry, next: ProcessState = 'restarting'): void => {
    state = next;
    registry.notify(KIND, next);
  };
  return { subject, peers, up, down };
}

describe('the stable peer of a hosted process', () => {
  test('is one object for the whole life of the daemon: a call while the process is down is refused closed, never queued; after it comes back the same object reaches it', async () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const port = registry.portFor(OWNER);
    const peer = port.peer('tails') as BusPeer<never>;
    expect(port.peer('tails')).toBe(peer);
    const call = peer.call as unknown as (id: string, method: string, body: null) => Promise<{ ok: boolean }>;
    expect((await call('a', 'one', null)).ok).toBe(false);
    fake.up(registry);
    expect(port.peer('tails')).toBe(peer);
    expect((await call('b', 'two', null)).ok).toBe(true);
    fake.down(registry);
    expect((await call('c', 'three', null)).ok).toBe(false);
    fake.up(registry);
    expect((await call('d', 'four', null)).ok).toBe(true);
    expect(fake.peers.map(seen => seen.calls)).toEqual([['two'], ['four']]);
  });

  test('a stream opens on the process that is up now and ends, as a value, when it is not', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const peer = registry.portFor(OWNER).peer('tails') as BusPeer<never>;
    const heard: string[] = [];
    const open = peer.open as unknown as (
      topic: string,
      from: unknown,
      listener: (event: { kind: string }) => void,
    ) => () => void;
    open('s', 'none', event => heard.push(event.kind));
    expect(heard).toEqual(['end']);
    fake.up(registry);
    open('s', 'none', event => heard.push(event.kind));
    expect(fake.peers[0]?.opened).toEqual(['s']);
    expect(heard).toEqual(['end']);
  });

  test('an event listener keeps listening across a restart, and a cancelled one does not', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const peer = registry.portFor(OWNER).peer('tails') as BusPeer<never>;
    const heard: unknown[] = [];
    const onEvent = peer.onEvent as unknown as (topic: string, listener: (body: unknown) => void) => () => void;
    const keep = onEvent('t', body => heard.push(['keep', body]));
    const drop = onEvent('t', body => heard.push(['drop', body]));
    fake.up(registry);
    fake.peers[0]?.events.get('t')?.(1);
    drop();
    fake.peers[0]?.events.get('t')?.(2);
    fake.down(registry);
    expect(fake.peers[0]?.events.size).toBe(0);
    fake.up(registry);
    fake.peers[1]?.events.get('t')?.(3);
    keep();
    expect(fake.peers[1]?.events.get('t')).toBeUndefined();
    expect(heard).toEqual([
      ['keep', 1],
      ['drop', 1],
      ['keep', 2],
      ['keep', 3],
    ]);
  });

  test('a cancel reaches the process that is up; a listener of a topic registered while it is up is attached at once', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const peer = registry.portFor(OWNER).peer('tails') as BusPeer<never>;
    fake.up(registry);
    (peer.cancel as unknown as (id: string) => void)('x');
    expect(fake.peers[0]?.cancelled).toEqual(['x']);
    const heard: unknown[] = [];
    (peer.onEvent as unknown as (topic: string, listener: (body: unknown) => void) => () => void)('late', body =>
      heard.push(body),
    );
    fake.peers[0]?.events.get('late')?.('now');
    expect(heard).toEqual(['now']);
  });
});

describe('a state listener that throws at its first call', () => {
  test('is not kept: it never hears a later state', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor('starting').subject);
    let calls = 0;
    registry.portFor(OWNER).onState('tails', () => {
      calls += 1;
      throw new Error('bad listener');
    })();
    registry.notify(KIND, 'up');
    expect(calls).toBe(1);
  });

  test('one listener that throws does not stop the others, and cancelling twice is harmless', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const peer = registry.portFor(OWNER).peer('tails') as BusPeer<never>;
    const onEvent = peer.onEvent as unknown as (topic: string, listener: (body: unknown) => void) => () => void;
    const heard: unknown[] = [];
    const bad = onEvent('t', () => {
      throw new Error('listener bug');
    });
    onEvent('t', body => heard.push(body));
    fake.up(registry);
    fake.peers[0]?.events.get('t')?.(1);
    expect(heard).toEqual([1]);
    bad();
    bad();
  });
});
