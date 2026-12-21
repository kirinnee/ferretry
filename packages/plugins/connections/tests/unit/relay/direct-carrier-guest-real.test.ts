/**
 * Guest isolation on the direct and tunnel carriers, driven through the REAL Kernel session layer: every guest here
 * sends a real sealed `guest` claim, so the budget callback the carrier hands the kernel is the one that runs, and every
 * device proves itself with a real signed `auth` record. Nothing calls the carrier's callback by hand.
 */
import { describe, expect, test } from 'bun:test';
import type {
  ApiRequest,
  CarrierLink,
  SealedFrame,
  SessionEnd,
  SocketDownstream,
  SocketHandler,
} from '@ferretry/kernel/contract';
import { decodeFrame, FRAME_KINDS } from '@ferretry/kernel/wire';
import { type RealSessionLayer, realSessionLayer, settle } from '../../support/kernel-layer.ts';
import { openKernelSession } from '../../../daemon/index.ts';
import {
  DIRECT_GUESTS_PER_PEER,
  type DirectSession,
  EVICTED_REASON,
  MAX_DIRECT_GUESTS_PER_PEER,
  MAX_DIRECT_UNPROVEN_PER_PEER,
  MAX_DIRECT_UNPROVEN_SESSIONS,
} from '../../../daemon/lib/relay/direct-carrier.ts';
import { directCarrierSocketRoute } from '../../../daemon/lib/runtime/mounts/direct-carrier.ts';

class Socket {
  readonly frames: Uint8Array[] = [];
  closed: { code: number; reason: string } | undefined;
  handler: SocketHandler | undefined;
  readonly downstream: SocketDownstream = {
    send: bytes => {
      if (typeof bytes !== 'string') this.frames.push(bytes);
      return 0;
    },
    close: (code, reason) => {
      this.closed ??= { code, reason };
    },
    bufferedBytes: () => 0,
  };
  link(): CarrierLink {
    return {
      inbound: bytes => this.handler?.fromClient(bytes),
      closed: () => undefined,
      outbound: {
        next: (): SealedFrame | SessionEnd | undefined => {
          for (;;) {
            const bytes = this.frames.shift();
            if (bytes === undefined) return this.closed;
            const decoded = decodeFrame(bytes);
            if (decoded.ok && decoded.frame.kind === FRAME_KINDS.control) continue;
            return { sequence: decoded.ok ? decoded.frame.sequence : 0, bytes };
          }
        },
        onReady: () => () => undefined,
      },
    };
  }
  get sessionId() {
    return (this.handler as DirectSession).sessionId;
  }
}

async function rig() {
  const fx: RealSessionLayer = await realSessionLayer();
  const route = directCarrierSocketRoute({
    identity: { daemonId: fx.daemonId },
    clock: { now: () => Date.parse('2026-11-07T09:00:00.000Z') },
    scheduler: { after: () => ({ cancel: () => undefined }) },
    randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
    sessions: () => fx.layer,
    openSession: openKernelSession,
  });
  const arrive = async (peer: string, carrier: string): Promise<Socket> => {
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
    socket.handler = await attach(socket.downstream);
    await socket.handler.open();
    return socket;
  };
  /** A real guest: arrives, then sends the sealed claim. Returns the socket for inspection. */
  const guest = async (peer: string, carrier: string): Promise<Socket> => {
    const socket = await arrive(peer, carrier);
    await fx.claimGuest(socket.link(), socket.sessionId);
    return socket;
  };
  /** A socket that has arrived and then sends its guest claim. */
  const claim = (socket: Socket) => fx.claimGuest(socket.link(), socket.sessionId);
  /** A real paired device (or member: the carrier cannot tell them apart before the proof). */
  const device = async (peer: string, carrier: string): Promise<Socket> => {
    const socket = await arrive(peer, carrier);
    await fx.proveDevice(socket.link(), socket.sessionId);
    return socket;
  };
  /** A real member: signs a `member` record, which a carrier cannot tell from a device's. */
  const member = async (peer: string, carrier: string): Promise<Socket> => {
    const socket = await arrive(peer, carrier);
    await fx.proveMember(socket.link(), socket.sessionId);
    return socket;
  };
  return { fx, route, arrive, guest, device, member, claim };
}

const ADDRESSES = [
  { label: 'one NAT address', peer: () => '203.0.113.9', other: '198.51.100.7' },
  { label: 'one IPv6 /64', peer: (n: number) => `2001:db8:1:2::${n + 1}`, other: '2001:db8:1:3::1' },
] as const;

describe('real guests never cost a device or a member its upgrade, on direct and tunnel', () => {
  for (const carrier of ['direct', 'tunnel'])
    for (const address of ADDRESSES)
      test(`${carrier}, ${address.label}: with the guest window full and guests refused, a device and a member still connect and work`, async () => {
        const { route, guest, device, member } = await rig();
        // The guest window, spent by real claims; the seated guests may be ended by newer ones (the per-address pool).
        for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1) {
          const seated = await guest(address.peer(index), carrier);
          expect(seated.closed === undefined || seated.closed.reason === EVICTED_REASON).toBe(true);
        }
        // Then guests the window refuses: each ARRIVED (its upgrade was admitted) and is closed at its first record.
        for (let index = DIRECT_GUESTS_PER_PEER; index < 2 * DIRECT_GUESTS_PER_PEER; index += 1) {
          const refused = await guest(address.peer(index), carrier);
          expect(refused.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
        }
        // The same address (for IPv6, the same /64): a paired device and a member upgrade, prove and are served.
        const owner = await device(address.peer(100), carrier);
        const peer = await member(address.peer(101), carrier);
        expect(owner.closed).toBeUndefined();
        expect(peer.closed).toBeUndefined();
        // Another address was never involved.
        expect((await device(address.other, carrier)).closed).toBeUndefined();
        route.stop();
      });

  test('a guest the budget refuses arrived first: the refusal comes with its first record, never at the upgrade', async () => {
    const { route, arrive, guest, claim } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1) await guest(nat, 'direct');
    const over = await arrive(nat, 'direct');
    expect(over.closed).toBeUndefined();
    await claim(over);
    expect(over.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
    route.stop();
  });

  test('refused guests never hold more than the per-address socket cap', async () => {
    const { route, arrive, guest, claim } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_GUESTS_PER_PEER; index += 1) await guest(nat, 'direct');
    // Two sockets that have not yet said what they are fill the address; a third is stopped by the cap that was always there.
    const first = await arrive(nat, 'direct');
    await arrive(nat, 'direct');
    await expect(arrive(nat, 'direct')).rejects.toMatchObject({ status: 429 });
    // The first turns out a refused guest: its socket closes and the slot comes back.
    await claim(first);
    expect(first.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
    expect((await arrive(nat, 'direct')).closed).toBeUndefined();
    await settle();
    route.stop();
  });

  test('both caps full: guests are inside the global pending-socket cap, so no socket is held beyond it', async () => {
    const { route, arrive, guest } = await rig();
    const sockets: Socket[] = [];
    const open = (): number => sockets.filter(socket => socket.closed === undefined).length;
    // The per-address guest cap full on two addresses (MAX_DIRECT_GUESTS_PER_PEER each): four real guests, which the
    // kernel's own pool of four holds. Each guest leaves its address's unproven count.
    for (const nat of ['203.0.113.1', '203.0.113.2'])
      for (let held = 0; held < MAX_DIRECT_GUESTS_PER_PEER; held += 1) sockets.push(await guest(nat, 'direct'));
    expect(open()).toBe(2 * MAX_DIRECT_GUESTS_PER_PEER);
    // The per-address unproven cap full on every address that follows, until the global cap is full too.
    const addresses = MAX_DIRECT_UNPROVEN_SESSIONS / MAX_DIRECT_UNPROVEN_PER_PEER;
    for (let address = 0; address < addresses; address += 1)
      for (let held = 0; held < MAX_DIRECT_UNPROVEN_PER_PEER; held += 1) {
        sockets.push(await arrive(`198.51.100.${address + 1}`, 'direct'));
        expect(open()).toBeLessThanOrEqual(MAX_DIRECT_UNPROVEN_SESSIONS);
      }
    expect(open()).toBe(MAX_DIRECT_UNPROVEN_SESSIONS);
    // Guests were the oldest, so they gave way; every newcomer was seated.
    expect(
      sockets.slice(0, 2 * MAX_DIRECT_GUESTS_PER_PEER).every(socket => socket.closed?.reason === EVICTED_REASON),
    ).toBe(true);
    // A guest from an address already at its guest cap: seated, and still nothing beyond the global cap.
    sockets.push(await guest('203.0.113.1', 'direct'));
    expect(open()).toBeLessThanOrEqual(MAX_DIRECT_UNPROVEN_SESSIONS);
    route.stop();
  });
});
