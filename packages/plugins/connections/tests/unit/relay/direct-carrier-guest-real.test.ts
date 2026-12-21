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
  DIRECT_REFUSED_GUESTS_PER_PEER,
  DIRECT_UPGRADES_PER_PEER,
  type DirectSession,
  EVICTED_REASON,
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
  /** A real paired device (or member: the carrier cannot tell them apart before the proof). */
  const device = async (peer: string, carrier: string): Promise<Socket> => {
    const socket = await arrive(peer, carrier);
    await fx.proveDevice(socket.link(), socket.sessionId);
    return socket;
  };
  return { fx, route, arrive, guest, device };
}

const ADDRESSES = [
  { label: 'one NAT address', peer: () => '203.0.113.9', other: '198.51.100.7' },
  { label: 'one IPv6 /64', peer: (n: number) => `2001:db8:1:2::${n + 1}`, other: '2001:db8:1:3::1' },
] as const;

describe('real guests never take a device its address allows, on direct and tunnel', () => {
  for (const carrier of ['direct', 'tunnel'])
    for (const address of ADDRESSES)
      test(`${carrier}, ${address.label}: guests exhaust their OWN budget and the owner's device and a member still connect`, async () => {
        const { route, arrive, guest, device } = await rig();
        // The guests' own budget, spent by real claims; then guests the budget refuses (each refused claim is real).
        for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1) {
          const seated = await guest(address.peer(index), carrier);
          expect(seated.closed === undefined || seated.closed.reason === EVICTED_REASON).toBe(true);
        }
        for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1) {
          const refused = await guest(address.peer(index), carrier);
          expect(refused.closed).toEqual({ code: 4429, reason: EVICTED_REASON });
        }
        // The same address (and, for IPv6, the same /64): a paired device and a member still connect and prove — no 429.
        const owner = await device(address.peer(1), carrier);
        const member = await device(address.peer(2), carrier);
        expect(owner.closed).toBeUndefined();
        expect(member.closed).toBeUndefined();
        // A third arrival is still admitted too: the shared window holds only what unclassified and proved sockets spent.
        expect((await arrive(address.peer(3), carrier)).closed).toBeUndefined();
        // Another address was never involved.
        expect((await arrive(address.other, carrier)).closed).toBeUndefined();
        route.stop();
      });

  test('the cost of refused guest handshakes is still bounded: past its own refused budget an address is refused at the door', async () => {
    const { route, guest, arrive } = await rig();
    const nat = '203.0.113.9';
    for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1) await guest(nat, 'direct');
    for (let index = 0; index < DIRECT_REFUSED_GUESTS_PER_PEER; index += 1) await guest(nat, 'direct');
    await expect(arrive(nat, 'direct')).rejects.toMatchObject({ status: 429 });
    // The tunnel keeps its own counters.
    expect((await arrive(nat, 'tunnel')).closed).toBeUndefined();
    await settle();
    route.stop();
  });
});
