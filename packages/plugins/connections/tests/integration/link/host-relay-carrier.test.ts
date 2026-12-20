/**
 * A HOST LINKS OVER THE RELAY, end to end (docs/relay-protocol.md §18): the whole `fyd tails link` command, the REAL
 * rendezvous Durable Object, the daemon's REAL relay link and session layer, and its REAL host-side bus. Only the sockets
 * are in process (`rendezvous-bridge.ts`), and Gate is played: a pair mode that registers the host's key, the `link` mode
 * over that table, and its admission. No test here reaches a hosted relay.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BuildHash, HostedProgramFactory } from '@ferretry/kernel/contract/bus';
import type { ApiRequest, HolderId, HolderWatch, ModeProof, SessionMode } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import { systemClock } from '../../../../../core/kernel/host/adapters/clock.ts';
import { HostedRegistry } from '../../../../../core/kernel/host/hosted/lib/registry.ts';
import { dialRendezvous, type DirectSocket } from '../../../../../core/kernel/host/link/adapters/direct-carrier.ts';
import { createHostLinks, linkedKind } from '../../../../../core/kernel/host/link/lib/link-bus.ts';
import { openHostLink } from '../../../../../core/kernel/host/link/lib/open-link.ts';
import {
  runTailsLink,
  type TailsLinkKey,
  type TailsLinkPorts,
} from '../../../../../core/kernel/host/link/lib/tails-link.ts';
import { SessionClient, recordBytes } from '../../../../../core/kernel/host/session/client/lib/client.ts';
import { createIdentitySigner } from '../../../../../core/kernel/host/session/signer.ts';
import type { KernelFixture } from '../../support/kernel-session.ts';
import { RELAY_ORIGIN, RendezvousBridge } from '../../support/rendezvous-bridge.ts';

const relayCrypto = new session.WebCryptoSessionCrypto();
const BUILD = 'c'.repeat(64) as BuildHash;
const OWNER = 'ferrets' as never;

const until = async (check: () => boolean, what: string): Promise<void> => {
  for (let turn = 0; turn < 2_000; turn += 1) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`never happened: ${what}`);
};

async function ed25519() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  return {
    spki: session.toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))),
    pkcs8: new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
    sign: async (message: Uint8Array) =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
  };
}

/** The daemon: its session layer and host links, behind a rendezvous it claimed. */
async function daemon() {
  const der = (await ed25519()).pkcs8;
  const identity = await relayCrypto.importDaemonIdentity(
    `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))
      .match(/.{1,64}/gu)
      ?.join('\n')}\n-----END PRIVATE KEY-----\n`,
  );
  const keys = new Map<string, string>();
  const watches: HolderWatch[] = [];
  const carriers: { readonly mode: string; readonly carrier: string }[] = [];
  const requests: ApiRequest[] = [];
  const pairing: SessionMode = {
    principalKind: 'none',
    redeem: async attempt => {
      const body = attempt.proof.body as { code: string; deviceKey: string };
      carriers.push({ mode: 'pair', carrier: attempt.carrier });
      if (body.code !== 'GOOD' || !(await attempt.prove())) return 'refused';
      keys.set('host-1', body.deviceKey);
      return { outcome: 'paired', fields: { response: { deviceId: 'host-1' } } };
    },
  };
  const linking: SessionMode = {
    principalKind: 'link',
    holder: async (proof: ModeProof) => {
      const id = (proof.body as { linkId: string }).linkId;
      const key = keys.get(id);
      return key === undefined ? undefined : { holder: id as HolderId, key };
    },
    watch: (_holder, watch) => {
      watches.push(watch);
      return () => undefined;
    },
  };
  const registry = new HostedRegistry();
  registry.register('tails' as never, OWNER, { peer: (() => undefined) as never, status: () => ({ state: 'up' }) });
  const links = createHostLinks({
    admitter: () => ({
      admission: options => ({
        admit: async open => {
          carriers.push({ mode: 'link', carrier: open.carrier });
          return keys.has(open.linkId);
        },
        hello: async (open, hello) =>
          hello.build === options.build()
            ? { ok: true, welcome: options.welcome(open.linkId), principal: { kind: 'host', hostId: open.linkId } }
            : { ok: false, code: 'host-build-mismatch' },
      }),
    }),
    build: BUILD,
    clock: systemClock(),
    redaction: { read: async fn => await fn({ text: (text: string) => text } as never) },
    registry,
  });
  const layer = session.createSessionLayer({
    crypto: relayCrypto,
    identity: { ...identity, sign: session.signingKey(relayCrypto, identity).sign },
    clock: systemClock(),
    modes: key => (key === 'pair' ? pairing : undefined),
    linkMode: () => linking,
    links: links.dispatch,
    dispatch: async request => {
      requests.push(request);
      throw new Error('a host link dispatches no request');
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
  });
  const bridge = new RendezvousBridge();
  const fixture = {
    layer,
    daemonId: identity.daemonId,
    signer: {
      daemonId: identity.daemonId,
      sign: createIdentitySigner(session.signingKey(relayCrypto, identity)).sign,
    },
  } as unknown as KernelFixture;
  let relayLink = await bridge.admitDaemon(fixture);
  /** Whether the daemon hears the host as up right now. A host is registered at its first link, so it is asked afresh. */
  const linked = (): boolean => {
    let up = false;
    registry.portFor(OWNER).onState(linkedKind('host-1'), state => (up = state === 'up'))();
    return up;
  };
  const socket = (url: string): DirectSocket => bridge.openSocket(url) as unknown as DirectSocket;
  return {
    daemonId: identity.daemonId,
    bridge,
    requests,
    carriers,
    socket,
    linked,
    /** The daemon's own socket to the relay drops; `back` claims the rendezvous again. */
    leaves: async () => {
      await bridge.daemonLeaves();
      relayLink.close();
    },
    back: async () => {
      relayLink = await bridge.admitDaemon(fixture);
    },
    /** What Gate does on a revoke: the record goes, then every open link of the host is ended at once. */
    revoke: () => {
      keys.delete('host-1');
      for (const watch of watches.splice(0)) watch.revoked();
    },
    stop: () => {
      links.stop();
      bridge.dispose();
    },
  };
}

/** The host machine: the real command over in-memory files, a recording Tail program, and only the relay to dial. */
async function machine(far: Awaited<ReturnType<typeof daemon>>) {
  const host = await ed25519();
  const files = new Map<string, string>();
  const make = (hostId: string | undefined): TailsLinkKey => ({
    spki: host.spki,
    hostId,
    sign: host.sign,
    paired: async id => make(id),
    signer: () => ({ linkId: hostId as string, sign: host.sign }),
  });
  const events: string[] = [];
  let context: Parameters<HostedProgramFactory['build']>[0] | undefined;
  const program: HostedProgramFactory = {
    word: 'tails',
    owner: 'ferrets',
    build: async built => {
      context = built;
      return {
        methods: {},
        handlers: {},
        start: () => void events.push('start'),
        stop: async () => void events.push('stop'),
      };
    },
  };
  const said: string[] = [];
  let stop: () => void = () => undefined;
  const stopped = new Promise<void>(resolve => (stop = resolve));
  const ports: TailsLinkPorts = {
    args: ['GOOD', '--fingerprint', far.daemonId, '--name', 'build box'],
    home: '/home/box/.ferretry',
    machineName: 'build-box',
    transcriptRoots: [],
    files: {
      key: async () => make(undefined),
      read: async path => files.get(path),
      write: async (path, text) => void files.set(path, text),
      makeStateFolder: async () => undefined,
    },
    dial: async () => {
      throw new Error('no direct address was given');
    },
    dialRelay: (url, daemonId, signal, ended) => dialRendezvous(url, daemonId, far.socket, { signal, ended }),
    relayDirectory: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
    crypto: relayCrypto,
    clock: systemClock(),
    say: line => void said.push(line),
    programs: [program],
    halves: [],
    build: BUILD,
    stopped: () => stopped,
  };
  return { ports, said, events, stop: () => stop(), context: () => context, host };
}

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

async function world() {
  const far = await daemon();
  const near = await machine(far);
  running.push(near.stop, far.stop);
  return { far, near };
}

describe('a host linked over the relay', () => {
  test('pairs, links, is dropped, links again, and a revoke ends it', async () => {
    // Arrange
    const { far, near } = await world();

    // Act: pair and link.
    const command = runTailsLink(near.ports);
    await until(() => far.linked() && near.events.includes('start'), 'the first link');

    // Assert: the code and the link both crossed the relay, and nothing reached the daemon's routes.
    expect(near.said).toContain('Paired. This machine is now a linked host of that daemon.');
    expect(near.said).toContain('linked to the daemon (relay)');
    expect(far.carriers).toEqual([
      { mode: 'pair', carrier: 'relay' },
      { mode: 'link', carrier: 'relay' },
    ]);
    expect(far.requests).toEqual([]);

    // Act: the daemon's socket to the relay drops.
    await far.leaves();
    await until(() => near.said.some(line => line.includes('not on this relay')), 'the host saying why');
    await far.back();
    await until(
      () => near.said.filter(line => line === 'linked to the daemon (relay)').length === 2,
      'the second link',
    );

    // Assert: one program, not restarted.
    expect(far.linked()).toBe(true);
    expect(near.events).toEqual(['start']);

    // Act: the owner revokes the host.
    const opened = far.carriers.length;
    far.revoke();
    await until(() => !far.linked(), 'the link ending');
    await new Promise(resolve => setTimeout(resolve, 1_800));

    // Assert: it keeps asking and is never linked again.
    expect(far.linked()).toBe(false);
    expect(far.carriers.length).toBe(opened);
    expect(near.said.filter(line => line === 'linked to the daemon (relay)')).toHaveLength(2);
    near.stop();
    expect(await command).toBe(0);
    expect(far.requests).toEqual([]);
  }, 60_000);

  test('a relayed link reaches the one host method of its grant, and no route', async () => {
    // Arrange
    const { far, near } = await world();
    const command = runTailsLink(near.ports);
    await until(() => far.linked() && near.events.includes('start'), 'the link');
    const context = near.context();

    // Act
    const masked = await context?.host('mask-1' as never, 'redaction.mask', { ferret: 'f', texts: ['x'] } as never);
    const other = await context?.host('log-1' as never, 'state.read' as 'redaction.mask', {} as never);

    // Assert
    expect(masked?.ok).toBe(true);
    expect(other?.ok).toBe(false);
    near.stop();
    expect(await command).toBe(0);
  }, 60_000);

  test('a request sent down a link session ends it, and is never dispatched', async () => {
    // Arrange: a paired host, then a second session of it by hand.
    const { far, near } = await world();
    const command = runTailsLink(near.ports);
    await until(() => far.linked(), 'the link');
    near.stop();
    await command;
    const carrier = await dialRendezvous(RELAY_ORIGIN, far.daemonId, far.socket);
    if (carrier === undefined) throw new Error('no carrier');
    const client = new SessionClient({ crypto: relayCrypto, daemonId: far.daemonId, carrier });
    expect((await client.handshake()).ok).toBe(true);
    const opened = await openHostLink(
      client,
      { linkId: 'host-1', sign: near.host.sign },
      session.toBase64Url(relayCrypto.randomBytes(16)),
    );
    expect(opened.ok).toBe(true);
    let ended = false;
    client.onEnd(() => (ended = true));

    // Act
    client.send(
      recordBytes({ t: 'request', protocol: session.SESSION_PROTOCOL_ID, id: '1', method: 'GET', path: '/v1/ferrets' }),
    );
    await until(() => ended, 'the session ending');

    // Assert
    expect(far.requests).toEqual([]);
  }, 60_000);
});
