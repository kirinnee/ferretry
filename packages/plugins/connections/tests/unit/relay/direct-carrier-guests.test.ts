/**
 * What a public-registry GUEST may hold on the direct and tunnel carriers, and what it may not take from a device or a
 * member behind the same address. The upgrade knows no mode, so no guest budget is ever applied to it; a guest is bounded
 * only once the kernel reports its claim: it is held on its own per-address limits, a newcomer may end it to get in, and
 * a guest over budget is closed at its claim. These drive the carrier's own callback by hand; the REAL kernel claims are
 * in direct-carrier-guest-real.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SocketDownstream, SocketHandler } from '@ferretry/kernel/contract';
import { realSessionLayer } from '../../support/kernel-layer.ts';
import { openKernelSession } from '../../../daemon/index.ts';
import {
  DIRECT_GUESTS_PER_PEER,
  DIRECT_UPGRADES_PER_PEER,
  EVICTED_REASON,
  MAX_DIRECT_GUESTS_PER_PEER,
  MAX_DIRECT_UNPROVEN_SESSIONS,
  MAX_DIRECT_UNPROVEN_PER_PEER,
} from '../../../daemon/lib/relay/direct-carrier.ts';
import { directCarrierSocketRoute } from '../../../daemon/lib/runtime/mounts/direct-carrier.ts';

class Socket {
  closed: { code: number; reason: string } | undefined;
  handler: SocketHandler | undefined;
  /** What the kernel would call once it has read this socket's guest claim. */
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

    test(`${carrier}: a guest is charged to the upgrade window as any arrival is, and a guest budget never refuses an upgrade`, async () => {
      const { route, arrive, guestFrom } = await rig();
      const nat = '203.0.113.9';
      for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1) await guestFrom(nat, carrier);
      // The guest window is spent: every further guest is arrived (its upgrade admitted) and refused at its claim.
      for (let index = DIRECT_GUESTS_PER_PEER; index < DIRECT_UPGRADES_PER_PEER; index += 1) {
        const over = await arrive(nat, carrier);
        expect(over.closed).toBeUndefined();
        expect(over.becomeGuest?.()).toBe(false);
        expect(over.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
      }
      // Only the upgrade window that was always there refuses the next arrival of any kind.
      await expect(arrive(nat, carrier)).rejects.toMatchObject({ status: 429 });
      route.stop();
    });

    test(`${carrier}: a full pending pool ends the oldest guest for a newcomer instead of refusing it`, async () => {
      const { route, arrive, guestFrom } = await rig();
      const guests = [];
      for (let index = 0; index < MAX_DIRECT_UNPROVEN_SESSIONS; index += 1)
        guests.push(await guestFrom(`198.51.100.${index}`, carrier));
      const device = await arrive('192.0.2.1', carrier);
      expect(device.closed).toBeUndefined();
      expect(guests[0]!.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
      expect(guests.slice(1).every(socket => socket.closed === undefined)).toBe(true);
      route.stop();
    });
  }

  test('the guest budget is decided at the claim: an over-budget guest is refused after its upgrade and displaces nobody', async () => {
    const { route, arrive, guestFrom } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1)
      expect((await arrive(nat)).becomeGuest?.()).toBe(true);
    // A guest from elsewhere is seated; the over-budget newcomer must not end it.
    const seated = await guestFrom('198.51.100.7');
    const over = await arrive(nat);
    expect(over.closed).toBeUndefined();
    expect(over.becomeGuest?.()).toBe(false);
    expect(over.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
    expect(seated.closed).toBeUndefined();
    route.stop();
  });

  test('one IPv6 /64 is one address for the guest bounds only; the upgrade bounds still key by the address itself', async () => {
    const { route, arrive } = await rig();
    // Guests from a /64's many addresses share one guest window ...
    for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1)
      expect((await arrive(`2001:db8:1:2::${index + 1}`)).becomeGuest?.()).toBe(true);
    const over = await arrive('2001:db8:1:2:ffff::9');
    expect(over.becomeGuest?.()).toBe(false);
    // ... another /64 has its own ...
    expect((await arrive('2001:db8:1:3::1')).becomeGuest?.()).toBe(true);
    // ... and the per-address unproven cap is exactly what it was: it counts the address, not its network.
    for (let index = 0; index < MAX_DIRECT_UNPROVEN_PER_PEER; index += 1)
      expect((await arrive('2001:db8:1:4::1')).closed).toBeUndefined();
    await expect(arrive('2001:db8:1:4::1')).rejects.toMatchObject({ status: 429 });
    expect((await arrive('2001:db8:1:4::2')).closed).toBeUndefined();
    route.stop();
  });
});
