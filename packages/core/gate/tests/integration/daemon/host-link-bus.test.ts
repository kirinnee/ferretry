import { describe, expect, test } from 'bun:test';
import type { Redaction } from '@ferretry/kernel/contract';
import { BUS_PROTOCOL, type BuildHash, type BusRequestId } from '@ferretry/kernel/contract/bus';
import { bus, hosted, link, session } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import type { AuditDraft, LinkedHost } from '../../../contract/index.ts';
import { linkAdmission } from '../../../daemon/lib/hosts/admit.ts';
import { linkMode } from '../../../daemon/lib/hosts/link-mode.ts';
import { type HostList, HostRegistry, type HostStore } from '../../../daemon/lib/hosts/registry.ts';
import { makeRig, newHostKey, until } from '../../support/link-rig.ts';

const NOW = '2026-12-20T00:00:00.000Z' as Instant;
const BUILD = 'd'.repeat(64) as BuildHash;
const appSession = (): string => session.toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

/** Gate's real host registry and admission, under the kernel's real per-link bus. */
async function world() {
  let stored: HostList = { hosts: [], revoked: [] };
  const store: HostStore = {
    read: async () => stored,
    write: async list => {
      stored = list;
    },
  };
  const audit: AuditDraft[] = [];
  let ids = 0;
  const nextId = (): string => {
    ids += 1;
    return `host-${ids}`;
  };
  const registry = new HostRegistry({
    store,
    clock: { now: () => NOW, nowMs: () => Date.parse(NOW) },
    newId: nextId,
    audit: async draft => void audit.push(draft),
  });
  const peers = new hosted.HostedRegistry();
  peers.register('tails' as never, 'ferrets' as never, {
    peer: (() => undefined) as never,
    status: () => ({ state: 'up' }),
  });
  const redaction: Redaction = {
    read: async fn => await fn({ text: (text: string) => text.replaceAll('secret', '***') } as never),
  };
  const links = link.createHostLinks({
    admitter: () => ({ admission: options => linkAdmission({ registry, ...options }) }),
    build: BUILD,
    clock: fixedClock(),
    redaction,
    registry: peers,
  });
  const key = await newHostKey();
  const enrolled = await registry.enroll({ name: 'build box', key: key.spki });
  if (!enrolled.ok) throw new Error('not paired');
  const rig = await makeRig(
    linkMode(registry),
    open => linkAdmission({ registry, build: () => BUILD, welcome: link.linkWelcome }).admit(open),
    links.dispatch,
  );
  return { registry, peers, rig, key, hostId: enrolled.host.id, audit };
}

/** A Tail host's process end on a link opened under `hostId`. */
async function connect(w: Awaited<ReturnType<typeof world>>, hostId = w.hostId, build = BUILD) {
  const { client } = await w.rig.client();
  const opened = await link.openHostLink(client, { linkId: hostId, sign: w.key.sign }, appSession());
  if (!opened.ok) throw new Error(`the link did not open: ${opened.reason}`);
  const engine = new bus.BusEngine({
    side: 'process',
    transport: new bus.FramedTransport(opened.link, 1024 * 1024) as never,
    clock: fixedClock(),
    hello: {
      t: 'hello',
      protocol: BUS_PROTOCOL,
      build,
      identity: { kind: 'tails', owner: 'ferrets', instance: hostId, epoch: 1 } as never,
    },
  });
  engine.start();
  return engine;
}

describe("a linked host under Gate's registry and the kernel's per-link bus", () => {
  test('is welcomed with its one grant, masks for the daemon, and is refused every other host method', async () => {
    // Arrange
    const w = await world();
    const engine = await connect(w);

    // Act
    const welcome = await engine.ready;
    const call = (id: string, method: string, body: unknown) =>
      engine.peer({ caller: 'ferrets' as never }).call(id as BusRequestId, method as never, body as never);
    const masked = await call('m1', 'redaction.mask', { ferret: 'f', texts: ['a secret'] });
    const fetched = await call('m2', 'fetch', { url: 'https://example.com' });

    // Assert
    expect(welcome?.hostMethods).toEqual(['redaction.mask']);
    expect(welcome?.grants).toEqual({ roots: [], masks: false, state: [] });
    expect(masked).toMatchObject({ ok: true, value: { masked: ['a ***'] } });
    expect(fetched).toMatchObject({ ok: false, error: { code: 'not-granted' } });
    expect(String(w.peers.ownerOf(link.linkedKind(w.hostId)))).toBe('ferrets');
  });

  test('a host on another build is told to update that machine, and has no peer', async () => {
    // Arrange
    const w = await world();

    // Act
    const engine = await connect(w, w.hostId, 'e'.repeat(64) as BuildHash);
    await until(() => engine.state === 'closed', 'the refusal');

    // Assert
    expect(w.peers.ownerOf(link.linkedKind(w.hostId))).toBeUndefined();
  });

  test('revoking the host ends its link at once and drops its peer; the audit says so', async () => {
    // Arrange
    const w = await world();
    const engine = await connect(w);
    await engine.ready;
    const heard: string[] = [];
    w.peers.portFor('ferrets' as never).onState(link.linkedKind(w.hostId), state => heard.push(state));

    // Act
    const outcome = await w.registry.revoke(w.hostId, { kind: 'host' });
    await until(() => heard.includes('stopped'), 'the host being heard as stopped');
    const peer = w.peers.portFor('ferrets' as never).peer<never>(link.linkedKind(w.hostId)) as never as {
      call(id: BusRequestId, method: string, body: unknown): Promise<unknown>;
    };
    const late = await peer.call('late' as BusRequestId, 'tails.ping', {});

    // Assert
    expect(outcome).toBe('revoked');
    expect(heard).toEqual(['up', 'stopped']);
    expect(late).toMatchObject({ ok: false, error: { code: 'closed' } });
    await until(() => engine.state === 'closed', 'the host side of the link closing');
    expect(w.audit.map(row => String(row.event))).toEqual(['host.paired', 'host.linked', 'host.revoked']);
  });
});
