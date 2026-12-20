import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import {
  BUS_PROTOCOL,
  type BuildHash,
  type BusPayload,
  type BusRequestContext,
  type BusRequestId,
  type HostPrincipal,
  type ProcessEpoch,
  type ProcessInstance,
  type ProcessKind,
  type ProcessState,
} from '../../../contract/bus/index.ts';
import type { Redaction } from '../../../contract/bound.ts';
import type { HostLinkAdmitter, HostLinkHello } from '../../../contract/host-link.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { PortToken } from '../../../contract/define.ts';
import { BusEngine, FramedTransport, type RawHandler } from '../../../bus/index.ts';
import { HostedRegistry } from '../../../host/hosted/lib/registry.ts';
import { hostLinksAtBoot } from '../../../host/link/lib/boot.ts';
import {
  createHostLinks,
  LINK_HOST_METHODS,
  linkedKind,
  linkWelcome,
  REFUSAL_LINGER_MS,
} from '../../../host/link/lib/link-bus.ts';
import { openHostLink } from '../../../host/link/lib/open-link.ts';
import { SessionClient } from '../../../host/session/client/lib/client.ts';
import { toBase64Url } from '../../../host/session/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { hostKey, type LinkRig, makeLinkRig, until } from './rig.ts';

const OWNER = 'ferrets' as PluginId;
const BUILD = 'a'.repeat(64) as BuildHash;
const request = (id: string): BusRequestId => id as BusRequestId;

/** What the daemon's masking does here: the word `secret` becomes `***`. */
const masking = (reads: { count: number }): Redaction => ({
  read: async fn => {
    reads.count += 1;
    return await fn({ text: (text: string) => text.replaceAll('secret', '***') } as never);
  },
});

interface Verdicts {
  /** Hosts the fake Gate holds as live. */
  readonly live: Set<string>;
  /** What every hello is answered with instead of the usual welcome, when set. */
  hello?: (linkId: string) => HostLinkHello;
  /** `true`: Gate is off, so the kernel has no admitter. */
  gateOff: boolean;
}

/** Gate's two decisions over a table: a live host is admitted, and a hello gets the welcome the kernel gave. */
function fakeGate(verdicts: Verdicts): () => HostLinkAdmitter | undefined {
  return () =>
    verdicts.gateOff
      ? undefined
      : {
          admission: options => ({
            admit: async open => verdicts.live.has(open.linkId),
            hello: async (open, hello) => {
              if (verdicts.hello !== undefined) return verdicts.hello(open.linkId);
              if (hello.build !== options.build()) return { ok: false, code: 'host-build-mismatch' };
              return {
                ok: true,
                welcome: options.welcome(open.linkId),
                principal: { kind: 'host', hostId: open.linkId },
              };
            },
          }),
        };
}

async function world(options: { readonly owned?: boolean } = {}) {
  const verdicts: Verdicts = { live: new Set(), gateOff: false };
  const reads = { count: 0 };
  const registry = new HostedRegistry();
  if (options.owned !== false) {
    registry.register('tails' as ProcessKind, OWNER, {
      peer: (() => undefined) as never,
      status: () => ({ state: 'up' }),
    });
  }
  const clock = fixedClock();
  const links = createHostLinks({
    admitter: fakeGate(verdicts),
    build: BUILD,
    clock,
    redaction: masking(reads),
    registry,
  });
  const linked = await makeLinkRig({ dispatch: links.dispatch });
  return { verdicts, reads, registry, links, rig: linked, clock };
}

interface Host {
  readonly engine: BusEngine;
  readonly welcomed: () => boolean;
  readonly seen: { principal: HostPrincipal | undefined; id: string }[];
}

/** A Tail host's process end on a link opened as `linkId`: it says the hello and answers `tails.ping`. */
async function connectHost(
  rig: LinkRig,
  linkId: string,
  hello: {
    readonly kind?: string;
    readonly owner?: string;
    readonly instance?: string;
    readonly build?: BuildHash;
  } = {},
): Promise<Host | undefined> {
  const key = await hostKey(linkId);
  rig.mode.keys.set(linkId, key.spki);
  const conn = rig.connect();
  const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
  expect((await client.handshake()).ok).toBe(true);
  const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
  if (!opened.ok) return undefined;
  const seen: Host['seen'] = [];
  const ping: RawHandler = async (_body, context: BusRequestContext) => {
    seen.push({ principal: context.principal, id: context.id });
    return { ok: true, value: { pong: true } as BusPayload };
  };
  const engine = new BusEngine({
    side: 'process',
    transport: new FramedTransport(opened.link, 1024 * 1024) as never,
    clock: rig.clock,
    hello: {
      t: 'hello',
      protocol: BUS_PROTOCOL,
      build: hello.build ?? BUILD,
      identity: {
        kind: (hello.kind ?? 'tails') as ProcessKind,
        owner: (hello.owner ?? 'ferrets') as PluginId,
        instance: (hello.instance ?? linkId) as ProcessInstance,
        epoch: 1 as ProcessEpoch,
      },
    },
    methods: { 'tails.ping': { effect: 'none' } },
    handlers: { 'tails.ping': ping },
  });
  let welcomed = false;
  void engine.ready.then(welcome => (welcomed = welcome !== undefined));
  engine.start();
  return { engine, welcomed: () => welcomed, seen };
}

interface KeptPeer {
  call(id: BusRequestId, method: string, body: BusPayload): Promise<unknown>;
  cancel(id: BusRequestId): void;
  onEvent(topic: string, listener: (body: BusPayload) => void): () => void;
  open(topic: string, from: unknown, listener: (event: unknown) => void): () => void;
}

/** What a plugin's `kernel.hosted.peer` answers for a linked host. */
const keptPeer = (registry: HostedRegistry, hostId: string): KeptPeer =>
  registry.portFor(OWNER).peer(linkedKind(hostId)) as never;

/** The host's process end says one event. */
const emitOn = (host: Host | undefined, at: number): void => {
  if (host === undefined) throw new Error('no host');
  const emitter = host.engine.emitter() as never as { emit(topic: string, body: BusPayload): void };
  emitter.emit('tails.registers', { at });
};

const callFromHost = (host: Host, id: string, method: string, body: BusPayload) =>
  host.engine.peer({ caller: OWNER }).call(request(id), method as never, body as never);

describe('the per-link host bus', () => {
  test('welcomes a linked host with the one grant it holds and no more, and registers its peer as tails@<host>', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const heard: ProcessState[] = [];

    // Act
    const host = await connectHost(rig, 'host-a');
    await until(() => host?.welcomed() === true, 'the welcome');
    registry.portFor(OWNER).onState(linkedKind('host-a'), state => heard.push(state));

    // Assert
    expect(LINK_HOST_METHODS).toEqual(['redaction.mask']);
    expect(linkWelcome().grants).toEqual({ roots: [], masks: false, state: [] });
    expect(linkWelcome().hostMethods).toEqual(['redaction.mask']);
    expect(heard).toEqual(['up']);
    expect(registry.ownerOf(linkedKind('host-a'))).toBe(OWNER);
  });

  test('the daemon reaches the host through its registered peer, and the host is always acted for as itself', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const host = await connectHost(rig, 'host-a');
    await until(() => host?.welcomed() === true, 'the welcome');

    // Act
    const peer = registry.portFor(OWNER).peer<never>(linkedKind('host-a'));
    const answer = await (
      peer as never as { call(id: BusRequestId, method: string, body: BusPayload): Promise<unknown> }
    ).call(request('r1'), 'tails.ping', {});

    // Assert: the port asks as `owner`, and the bus still stamps the linked host.
    expect(answer).toEqual({ ok: true, value: { pong: true } });
    expect(host?.seen).toEqual([{ principal: { kind: 'host', hostId: 'host-a' }, id: 'r1' }]);
  });

  test('masks for the host, and answers every other host method not-granted without running anything', async () => {
    // Arrange
    const { verdicts, reads, rig } = await world();
    verdicts.live.add('host-a');
    const host = await connectHost(rig, 'host-a');
    await until(() => host?.welcomed() === true, 'the welcome');
    if (host === undefined) throw new Error('no host');

    // Act
    const masked = await callFromHost(host, 'm1', 'redaction.mask', { ferret: 'f1', texts: ['a secret'] });
    const readsAfterMask = reads.count;
    const fetched = await callFromHost(host, 'm2', 'fetch', { url: 'https://example.com' });
    const spawned = await callFromHost(host, 'm3', 'spawn', {});
    const stated = await callFromHost(host, 'm4', 'state.mutate', {});
    const unknown = await callFromHost(host, 'm5', 'tails.nothing', {});
    const readsBeforeRepeat = reads.count;
    // The same id again, after its answer: masked afresh, never replayed (a secret may have been added since).
    const again = await callFromHost(host, 'm1', 'redaction.mask', { ferret: 'f1', texts: ['a secret'] });

    // Assert
    expect(masked.ok).toBe(true);
    expect(again.ok).toBe(true);
    expect(readsAfterMask).toBe(1);
    expect(readsBeforeRepeat).toBe(1);
    for (const refusal of [fetched, spawned, stated])
      expect(refusal).toMatchObject({ ok: false, error: { code: 'not-granted' } });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'unknown-method' } });
    expect(reads.count).toBe(2);
  });

  test('refuses a link of a host Gate does not hold, and every link while Gate is off', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();

    // Act
    const stranger = await connectHost(rig, 'host-x');
    verdicts.live.add('host-b');
    verdicts.gateOff = true;
    const gateless = await connectHost(rig, 'host-b');

    // Assert
    expect(stranger).toBeUndefined();
    expect(gateless).toBeUndefined();
    expect(registry.ownerOf(linkedKind('host-x'))).toBeUndefined();
    expect(registry.ownerOf(linkedKind('host-b'))).toBeUndefined();
  });

  test('a refused host reads why before its link ends, and one that stays is closed after a moment', async () => {
    // Arrange: a host on another build that reads and never closes.
    const { verdicts, rig, clock } = await world();
    verdicts.live.add('host-a');
    const key = await hostKey('host-a');
    rig.mode.keys.set('host-a', key.spki);
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: rig.connect().carrier });
    await client.handshake();
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    const transport = new FramedTransport<unknown>(opened.link, 1024 * 1024);
    const heard: unknown[] = [];
    let ended = false;
    transport.onFrame(frame => heard.push(frame));
    transport.onClosed(() => (ended = true));

    // Act
    transport.send({
      t: 'hello',
      protocol: BUS_PROTOCOL,
      build: 'b'.repeat(64),
      identity: { kind: 'tails', owner: 'ferrets', instance: 'host-a', epoch: 1 },
    });
    await until(() => heard.length === 1, 'the refusal');
    const endedBefore = ended;
    await clock.advance(milliseconds(REFUSAL_LINGER_MS));
    await until(() => ended, 'the daemon closing');

    // Assert
    expect(heard[0]).toMatchObject({ t: 'refused', code: 'host-build-mismatch' });
    expect(endedBefore).toBe(false);
  });

  test('refuses a link when no plugin owns the Tail host, so there is nobody to hand its peer to', async () => {
    // Arrange
    const { verdicts, rig } = await world({ owned: false });
    verdicts.live.add('host-a');

    // Act / Assert
    expect(await connectHost(rig, 'host-a')).toBeUndefined();
  });

  const refusals: readonly (readonly [string, (v: Verdicts) => void, Parameters<typeof connectHost>[2]])[] = [
    [
      'a verdict that is no host principal',
      v => (v.hello = () => ({ ok: true, welcome: linkWelcome(), principal: { kind: 'owner' } as never })),
      {},
    ],
    [
      'a verdict for another host than the key proved',
      v => (v.hello = () => ({ ok: true, welcome: linkWelcome(), principal: { kind: 'host', hostId: 'host-z' } })),
      {},
    ],
    ['a hello of another kind', () => undefined, { kind: 'work' }],
    ['a hello of another owner', () => undefined, { owner: 'chat' }],
    ['a refusal Gate gave', v => (v.hello = () => ({ ok: false, code: 'host-build-mismatch' })), {}],
    ['a hello of another build', () => undefined, { build: 'b'.repeat(64) as BuildHash }],
  ];
  for (const [name, arrange, hello] of refusals)
    test(`refuses ${name}: no welcome, no peer`, async () => {
      // Arrange
      const { verdicts, registry, rig } = await world();
      verdicts.live.add('host-a');
      arrange(verdicts);

      // Act
      const host = await connectHost(rig, 'host-a', hello);
      await until(() => host?.engine.state === 'closed', 'the link ending');

      // Assert
      expect(host?.welcomed()).toBe(false);
      expect(registry.ownerOf(linkedKind('host-a'))).toBeUndefined();
    });

  test('a link that ends says the process stopped, and the peer a plugin kept refuses closed at once', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const host = await connectHost(rig, 'host-a');
    await until(() => host?.welcomed() === true, 'the welcome');
    const heard: ProcessState[] = [];
    registry.portFor(OWNER).onState(linkedKind('host-a'), state => heard.push(state));
    const peer = keptPeer(registry, 'host-a');
    const ends: unknown[] = [];

    // Act: the registry's revoke is Gate's `watch.revoked()`, which ends every open link of that host at once.
    rig.mode.watches[0]?.revoked();
    await until(() => heard.includes('stopped'), 'the host being heard as stopped');
    const refused = await peer.call(request('late'), 'tails.ping', {});
    peer.cancel(request('late'));
    peer.open('tails.log', { kind: 'now' }, event => ends.push(event))();

    // Assert
    expect(heard).toEqual(['up', 'stopped']);
    expect(refused).toMatchObject({ ok: false, error: { code: 'closed' } });
    expect(ends).toMatchObject([{ kind: 'end', error: { code: 'closed' } }]);
    expect(host?.seen).toHaveLength(0);
  });

  test("one peer for the daemon's life: after the host links again it speaks to the new link, and so do its listeners", async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const first = await connectHost(rig, 'host-a');
    await until(() => first?.welcomed() === true, 'the first welcome');
    const heard: ProcessState[] = [];
    registry.portFor(OWNER).onState(linkedKind('host-a'), state => heard.push(state));
    const peer = keptPeer(registry, 'host-a');
    const events: BusPayload[] = [];
    const dropped: BusPayload[] = [];
    peer.onEvent('tails.registers', body => events.push(body));
    peer.onEvent('tails.registers', body => dropped.push(body))();
    emitOn(first, 1);
    await until(() => events.length === 1, 'the first event');

    // Act
    first?.engine.close('ended');
    await until(() => heard.includes('stopped'), 'the drop');
    const second = await connectHost(rig, 'host-a');
    await until(() => heard.length === 3, 'the host being up again');
    emitOn(second, 2);
    await until(() => events.length === 2, 'the second event');
    const answer = await peer.call(request('again'), 'tails.ping', {});

    // Assert
    expect(heard).toEqual(['up', 'stopped', 'up']);
    expect(keptPeer(registry, 'host-a')).toBe(peer);
    expect(answer).toEqual({ ok: true, value: { pong: true } });
    expect(events).toEqual([{ at: 1 }, { at: 2 }]);
    expect(dropped).toEqual([]);
    expect(second?.seen).toHaveLength(1);
  });

  test('a peer listener added while the host is away hears the next link', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const first = await connectHost(rig, 'host-a');
    await until(() => first?.welcomed() === true, 'the welcome');
    const heard: ProcessState[] = [];
    registry.portFor(OWNER).onState(linkedKind('host-a'), state => heard.push(state));
    first?.engine.close('ended');
    await until(() => heard.includes('stopped'), 'the drop');
    const events: BusPayload[] = [];
    keptPeer(registry, 'host-a').onEvent('tails.registers', body => events.push(body));

    // Act
    const second = await connectHost(rig, 'host-a');
    await until(() => heard.length === 3, 'the host being up again');
    emitOn(second, 3);

    // Assert
    await until(() => events.length === 1, 'the event');
  });

  test('a host that links again replaces the link a drop left behind, and the old end cannot drop the new peer', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a');
    const first = await connectHost(rig, 'host-a');
    await until(() => first?.welcomed() === true, 'the first welcome');

    // Act
    const second = await connectHost(rig, 'host-a');
    await until(() => second?.welcomed() === true, 'the second welcome');
    await until(() => first?.engine.state === 'closed', 'the first link ending');
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    expect(registry.ownerOf(linkedKind('host-a'))).toBe(OWNER);
    const peer = registry.portFor(OWNER).peer(linkedKind('host-a')) as never as {
      call(id: BusRequestId, method: string, body: BusPayload): Promise<unknown>;
    };
    expect(await peer.call(request('again'), 'tails.ping', {})).toEqual({ ok: true, value: { pong: true } });
    expect(second?.seen).toHaveLength(1);
    expect(first?.seen).toHaveLength(0);
  });

  test('two linked hosts share nothing: the same request id on each runs on its own host', async () => {
    // Arrange
    const { verdicts, registry, rig } = await world();
    verdicts.live.add('host-a').add('host-b');
    const a = await connectHost(rig, 'host-a');
    const b = await connectHost(rig, 'host-b');
    await until(() => a?.welcomed() === true && b?.welcomed() === true, 'both welcomes');

    // Act
    const ask = (id: string) =>
      (
        registry.portFor(OWNER).peer(linkedKind(id)) as never as {
          call(id: BusRequestId, method: string, body: BusPayload): Promise<unknown>;
        }
      ).call(request('same-id'), 'tails.ping', {});
    await Promise.all([ask('host-a'), ask('host-b')]);

    // Assert
    expect(a?.seen).toHaveLength(1);
    expect(b?.seen).toHaveLength(1);
    expect(a?.seen[0]?.principal).toEqual({ kind: 'host', hostId: 'host-a' });
    expect(b?.seen[0]?.principal).toEqual({ kind: 'host', hostId: 'host-b' });
  });

  test('stopping ends every open link and drops every peer', async () => {
    // Arrange
    const { verdicts, registry, rig, links } = await world();
    verdicts.live.add('host-a').add('host-b');
    const a = await connectHost(rig, 'host-a');
    const b = await connectHost(rig, 'host-b');
    await until(() => a?.welcomed() === true && b?.welcomed() === true, 'both welcomes');

    const heard: string[] = [];
    for (const id of ['host-a', 'host-b'])
      registry.portFor(OWNER).onState(linkedKind(id), state => heard.push(`${id} ${state}`));

    // Act
    links.stop();
    await until(() => heard.length === 4, 'both hosts stopping');

    // Assert
    expect(heard.slice(2).sort()).toEqual(['host-a stopped', 'host-b stopped']);
    expect(await keptPeer(registry, 'host-a').call(request('after'), 'tails.ping', {})).toMatchObject({
      ok: false,
      error: { code: 'closed' },
    });
    expect(a?.seen).toHaveLength(0);
    expect(b?.seen).toHaveLength(0);
  });
});

describe('the host links at boot', () => {
  test('there are none without hosted adapters; with them a dispatch that reads Gate live and is stopped with the daemon', async () => {
    // Arrange
    const redaction = masking({ count: 0 });
    const registry = new HostedRegistry();
    registry.register('tails' as ProcessKind, OWNER, {
      peer: (() => undefined) as never,
      status: () => ({ state: 'up' }),
    });
    const adapters = { build: BUILD } as never;
    const owned: (() => void)[] = [];
    const asked: string[] = [];
    const bound = <T>(token: PortToken<T>): T | undefined => {
      asked.push(token.name);
      return undefined;
    };
    const own = (release: () => void): void => void owned.push(release);

    // Act
    const without = hostLinksAtBoot(undefined, registry, fixedClock(), redaction, bound, own);
    const withThem = hostLinksAtBoot(adapters, registry, fixedClock(), redaction, bound, own);
    const asLoaded = asked.length;
    const accepted = await withThem.links?.accept({ holder: 'host-a' } as never, {} as never);
    for (const release of owned) release();

    // Assert
    expect(without).toEqual({});
    expect(withThem.links).toBeDefined();
    expect(owned).toHaveLength(1);
    // Nothing is read at boot; a link asks for Gate then, and with none it is refused.
    expect(asLoaded).toBe(0);
    expect(asked).toEqual(['host-link']);
    expect(accepted).toBeUndefined();
  });
});
