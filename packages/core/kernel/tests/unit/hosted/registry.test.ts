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

describe('a plugin that joins a hosted process it does not own', () => {
  const JOINER = 'mcp' as PluginId;
  type Peer = BusPeer<never> & {
    call(id: string, method: string, body: null): Promise<{ ok: boolean; error?: { code: string } }>;
    onEvent(topic: string, listener: (body: unknown) => void): () => void;
    open(topic: string, from: unknown, listener: (event: { kind: string }) => void): () => void;
  };

  test('reaches the process as itself, by its own names only: another name is refused before anything is sent', async () => {
    const registry = new HostedRegistry();
    const { subject, asked } = supervisor();
    registry.register(KIND, OWNER, subject);
    const peer = registry.portFor(JOINER, 'tails').peer('tails') as Peer | undefined;
    expect(peer).toBeDefined();
    expect(registry.portFor(JOINER, 'tails').peer('tails')).toBe(peer);
    expect((await peer?.call('r1', 'mcp.wrapper.start', null))?.ok).toBe(true);
    for (const method of ['tails.send', 'mcpx.start', 'mcp'])
      expect((await peer?.call('r2', method, null))?.error?.code).toBe('not-granted');
    expect(asked).toEqual([{ caller: JOINER, principal: { kind: 'owner' } }]);
  });

  test('hears its own events and streams and nothing of the owner, over a restart', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    const peer = registry.portFor(JOINER, 'tails').peer('tails') as Peer;
    const heard: unknown[] = [];
    peer.onEvent('mcp.wrapper.exit', body => heard.push(body));
    expect(peer.onEvent('tails.registers', body => heard.push(body))).toBeInstanceOf(Function);
    const ended: string[] = [];
    peer.open('tails.feed', null, event => ended.push(event.kind));
    peer.open('mcp.feed', null, event => ended.push(event.kind));
    fake.up(registry);
    expect(fake.peers[0]?.events.has('tails.registers')).toBe(false);
    fake.peers[0]?.events.get('mcp.wrapper.exit')?.(1);
    fake.down(registry);
    fake.up(registry);
    fake.peers[1]?.events.get('mcp.wrapper.exit')?.(2);
    expect(heard).toEqual([1, 2]);
    expect(ended).toEqual(['end', 'end']);
  });

  test('is told the state at once and at each change, as the owner is', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor('starting').subject);
    const heard: ProcessState[] = [];
    registry.portFor(JOINER, 'tails').onState('tails', state => heard.push(state));
    registry.notify(KIND, 'up');
    expect(heard).toEqual(['starting', 'up']);
  });

  test('a plugin that did not declare the join, or a kind it would own, or one that is not there, gets nothing', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor().subject);
    expect(registry.portFor(JOINER).peer('tails')).toBeUndefined();
    expect(registry.portFor(JOINER, 'work').peer('tails')).toBeUndefined();
    expect(registry.portFor(JOINER, 'work').peer('work')).toBeUndefined();
    const heard: ProcessState[] = [];
    registry.portFor(JOINER).onState('tails', state => heard.push(state));
    // The owner that names its own kind as a join still gets only its own, unconfined peer.
    const owner = registry.portFor(OWNER, 'tails').peer('tails') as Peer;
    expect(owner).toBeDefined();
    expect(heard).toEqual([]);
  });

  test('with a Tail host linked from another machine registered beside it, a joiner reaches this machine’s host only, and never the linked one', async () => {
    const registry = new HostedRegistry();
    const local = supervisor();
    const linked = supervisor();
    registry.register(KIND, OWNER, local.subject);
    registry.register('tails@h1' as ProcessKind, OWNER, linked.subject);
    for (const joins of ['tails', 'tails@h1', undefined]) {
      const port = registry.portFor(JOINER, joins);
      expect(port.peer('tails@h1')).toBeUndefined();
      expect(port.peer('tails@h2')).toBeUndefined();
    }
    // The joiner's one way to a Tail host is the local one: it is the only peer it can be given.
    const peer = registry.portFor(JOINER, 'tails').peer('tails') as Peer;
    expect((await peer.call('r1', 'mcp.wrapper.send', null)).ok).toBe(true);
    expect(local.asked).toHaveLength(1);
    expect(linked.asked).toEqual([]);
    // A plugin that would ask for the linked word as its join gets nothing, and the owner is the only one who owns it.
    expect(registry.portFor(JOINER, 'tails@h1').peer('tails@h1')).toBeUndefined();
  });

  test('a peer made while the process is already up is attached at once', () => {
    const registry = new HostedRegistry();
    const fake = restartable();
    registry.register(KIND, OWNER, fake.subject);
    fake.up(registry);
    const late = new HostedRegistry();
    late.register(KIND, OWNER, fake.subject);
    const peer = late.portFor(JOINER, 'tails').peer('tails') as Peer;
    const heard: unknown[] = [];
    peer.onEvent('mcp.x', body => heard.push(body));
    expect(fake.peers.length).toBe(1);
  });
});
