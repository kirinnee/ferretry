/**
 * Who gets a place of the per-address upgrade window back, on the direct and tunnel carriers, driven through the REAL
 * Kernel session layer: only an arrival whose device signature the kernel checked. Every record here is really signed.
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
import { type RealSessionLayer, realSessionLayer } from '../../support/kernel-layer.ts';
import { openKernelSession } from '../../../daemon/index.ts';
import { DIRECT_UPGRADES_PER_PEER, type DirectSession } from '../../../daemon/lib/relay/direct-carrier.ts';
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
  /** An arrival that then presents what `how` says, and leaves. Returns the close the daemon gave, if any. */
  const visit = async (
    peer: string,
    carrier: string,
    how: 'device' | 'member' | 'wrong-key' | 'unknown-device' | 'guest' | 'silent',
  ) => {
    const socket = await arrive(peer, carrier);
    if (how === 'device') await fx.proveDevice(socket.link(), socket.sessionId);
    else if (how === 'member') await fx.proveMember(socket.link(), socket.sessionId);
    else if (how === 'guest') await fx.claimGuest(socket.link(), socket.sessionId);
    else if (how !== 'silent') {
      await fx.failDevice(socket.link(), socket.sessionId, how);
      // The refusal is sealed with real crypto before the socket is closed: wait for the close, not for a number of turns.
      for (let turn = 0; turn < 2_000 && socket.closed === undefined; turn += 1)
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    const closed = socket.closed;
    socket.handler?.close();
    return closed;
  };
  return { route, visit, refusal: () => fx.layer.report().lastRefusal };
}

const HOME = '203.0.113.9';

describe('a place of the upgrade window goes back only for a checked device signature', () => {
  for (const carrier of ['direct', 'tunnel']) {
    test(`${carrier}: a paired browser and a member open far more than the window holds`, async () => {
      const { route, visit } = await rig();
      for (let index = 0; index < DIRECT_UPGRADES_PER_PEER + 5; index += 1)
        expect(await visit(HOME, carrier, index % 2 === 0 ? 'device' : 'member')).toBeUndefined();
      route.stop();
    });

    for (const how of ['wrong-key', 'unknown-device', 'silent', 'guest'] as const)
      test(`${carrier}: ${how} arrivals keep their places, also beside a busy owner at the same address`, async () => {
        const { route, visit, refusal } = await rig();
        for (let index = 0; index < DIRECT_UPGRADES_PER_PEER; index += 1) {
          const closed = await visit(HOME, carrier, how);
          // The kernel judged the credential and ended the session (its `4403` travels sealed, inside the session).
          if (how === 'wrong-key' || how === 'unknown-device') {
            expect(closed).toBeDefined();
            expect(refusal()).toBe('session 4403: unknown device credential');
          }
          if (index % 6 === 0) await visit(HOME, carrier, 'device');
        }
        await expect(visit(HOME, carrier, how)).rejects.toMatchObject({ status: 429 });
        expect(await visit('198.51.100.7', carrier, 'device')).toBeUndefined();
        route.stop();
      });
  }
});
