/**
 * What a public-registry GUEST may hold on the direct and tunnel carriers, and what it may not take from a device or a
 * member behind the same address. A guest is an admitted socket that stays evictable, so it is counted on its own
 * per-peer limit, it never spends the shared upgrade budget, and a newcomer may end it to get in.
 */
import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SocketDownstream, SocketHandler } from '@ferretry/kernel/contract';
import { realSessionLayer } from '../../support/kernel-layer.ts';
import { openKernelSession } from '../../../daemon/index.ts';
import {
  DIRECT_REFUSED_GUESTS_PER_PEER,
  DIRECT_UPGRADES_PER_PEER,
  EVICTED_REASON,
  MAX_DIRECT_GUESTS_PER_PEER,
  MAX_DIRECT_SESSIONS,
  MAX_DIRECT_UNPROVEN_PER_PEER,
} from '../../../daemon/lib/relay/direct-carrier.ts';
import { directCarrierSocketRoute } from '../../../daemon/lib/runtime/mounts/direct-carrier.ts';

class Socket {
  closed: { code: number; reason: string } | undefined;
  handler: SocketHandler | undefined;
  /** What the kernel would call once it has admitted this socket as a guest. */
  becomeGuest: (() => boolean) | undefined;
  readonly downstream: SocketDownstream = {
    send: () => 0,
    close: (code, reason) => {
      this.closed ??= { code, reason };
    },
    bufferedBytes: () => 0,
  };
}

async function rig() {
  const fx = await realSessionLayer();
  const opened: Socket[] = [];
  const route = directCarrierSocketRoute({
    identity: { daemonId: fx.daemonId },
    clock: { now: () => Date.parse('2026-11-07T09:00:00.000Z') },
    scheduler: { after: () => ({ cancel: () => undefined }) },
    randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
    sessions: () => fx.layer,
    openSession: (layer, key, peer, proved, guest) => {
      const socket = opened.at(-1);
      if (socket !== undefined) socket.becomeGuest = guest;
      return openKernelSession(layer, key, peer, proved, guest);
    },
  });
  const arrive = async (peer: string, carrier = 'direct'): Promise<Socket> => {
    const request: ApiRequest = {
      method: 'GET',
      path: `/v1/rendezvous/${fx.daemonId}/client`,
      query: new Map(),
      headers: new Map(),
      clientAddress: peer,
      arrival: { kind: 'carried', carrier: carrier as never },
      text: async () => '',
    };
    const attach = await route.accept({ request, params: new Map([['daemonId', fx.daemonId]]) } as never);
    const socket = new Socket();
    opened.push(socket);
    socket.handler = await attach(socket.downstream);
    await socket.handler.open();
    return socket;
  };
  /** A socket from `peer` that the kernel then admits as a guest. */
  const guestFrom = async (peer: string, carrier = 'direct'): Promise<Socket> => {
    const socket = await arrive(peer, carrier);
    socket.becomeGuest?.();
    return socket;
  };
  return { route, arrive, guestFrom };
}

describe('guests on the direct and tunnel carriers', () => {
  for (const carrier of ['direct', 'tunnel']) {
    test(`${carrier}: admitted guests never fill the per-address allowance of a device behind the same address`, async () => {
      const { route, arrive, guestFrom } = await rig();
      const nat = '203.0.113.9';
      for (let index = 0; index < MAX_DIRECT_GUESTS_PER_PEER; index += 1) await guestFrom(nat, carrier);
      // Two more sockets still fit as unproven ones: a paired device and a member from the same NAT get in.
      for (let index = 0; index < MAX_DIRECT_UNPROVEN_PER_PEER; index += 1)
        expect((await arrive(nat, carrier)).closed).toBeUndefined();
      route.stop();
    });

    test(`${carrier}: a peer's guests are bounded on their own, and the oldest of them is the one that goes`, async () => {
      const { route, guestFrom } = await rig();
      const nat = '203.0.113.9';
      const guests = [];
      for (let index = 0; index < MAX_DIRECT_GUESTS_PER_PEER + 1; index += 1)
        guests.push(await guestFrom(nat, carrier));
      expect(guests[0]!.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
      expect(guests.slice(1).every(socket => socket.closed === undefined)).toBe(true);
      route.stop();
    });

    test(`${carrier}: guest churn never spends the upgrade budget a device behind the same address needs`, async () => {
      const { route, arrive, guestFrom } = await rig();
      const nat = '203.0.113.9';
      for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1)
        (await guestFrom(nat, carrier)).handler?.close();
      const device = await arrive(nat, carrier);
      expect(device.closed).toBeUndefined();
      // ... and the guests' own churn is still bounded: the next guest in the window is ended.
      device.handler?.close();
      const surplus = await guestFrom(nat, carrier);
      expect(surplus.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
      route.stop();
    });

    test(`${carrier}: a full carrier ends the oldest guest for a newcomer instead of refusing it`, async () => {
      const { route, arrive, guestFrom } = await rig();
      const guests = [];
      for (let index = 0; index < MAX_DIRECT_SESSIONS; index += 1)
        guests.push(await guestFrom(`198.51.100.${index}`, carrier));
      const device = await arrive('192.0.2.1', carrier);
      expect(device.closed).toBeUndefined();
      expect(guests[0]!.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
      expect(guests.slice(1).every(socket => socket.closed === undefined)).toBe(true);
      route.stop();
    });
  }

  test('the guest budget is decided before admission: an over-budget guest is refused, charged, and displaces nobody', async () => {
    const { route, arrive, guestFrom } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1)
      expect((await arrive(nat)).becomeGuest?.()).toBe(true);
    // A guest from elsewhere is seated; the over-budget newcomer must not end it.
    const seated = await guestFrom('198.51.100.7');
    const over = await arrive(nat);
    expect(over.becomeGuest?.()).toBe(false);
    expect(over.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
    expect(seated.closed).toBeUndefined();
    route.stop();
  });

  test('a refused guest gets the shared arrival charge back and pays a bounded refused-guest window instead', async () => {
    const { route, arrive } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1) (await arrive(nat)).becomeGuest?.();
    // Each of these is refused as a guest; the shared (device) window is left exactly as it was.
    for (let index = 0; index < DIRECT_REFUSED_GUESTS_PER_PEER; index += 1) {
      const over = await arrive(nat);
      expect(over.becomeGuest?.()).toBe(false);
      expect(over.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
    }
    // ... until the address's refused-guest budget is spent: then it is refused at the door, which is the bound.
    await expect(arrive(nat)).rejects.toMatchObject({ status: 429 });
    route.stop();
  });

  test('one IPv6 /64 is one address for every per-address bound', async () => {
    const { route, arrive } = await rig();
    for (let index = 0; index < MAX_DIRECT_UNPROVEN_PER_PEER; index += 1) await arrive(`2001:db8:1:2::${index + 1}`);
    await expect(arrive('2001:db8:1:2:ffff::9')).rejects.toMatchObject({ status: 429 });
    expect((await arrive('2001:db8:1:3::1')).closed).toBeUndefined();
    route.stop();
  });
});
