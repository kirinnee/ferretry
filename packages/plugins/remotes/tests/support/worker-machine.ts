import { onTestFinished } from 'bun:test';
import {
  type ApiRequest,
  type CarrierKey,
  type HolderId,
  type Log,
  type ModeRedeemed,
  errorResponse,
} from '@ferretry/kernel/contract';
import type { ModeRedemption, SessionMode } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import { fixedClock, MemoryStateFolder } from '@ferretry/kernel/testing';
import { z } from 'zod';
import { createIdentitySigner } from '../../../../core/kernel/host/session/signer.ts';
import { StatePairingRepository } from '../../../access/daemon/adapters/pairing/state-pairing-repository.ts';
import { AuditedPairingService, PairingDeviceRegistry } from '../../../access/daemon/lib/pairing/index.ts';
import { type DaemonId, DevicesFile } from '../../../access/daemon/lib/wire.ts';
import { RELAY_ORIGIN, RendezvousBridge } from '../../../connections/tests/support/rendezvous-bridge.ts';
import { LINK_CLOSES } from '../../contract/index.ts';
import { acceptLink } from '../../daemon/lib/accept.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { daemonIdentity, sessionCrypto } from './session-client.ts';

/** Where the rendezvous is, as a worker dials it. */
export { RELAY_ORIGIN };
const LINK = '/v1/remotes/link';
const log: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
const PairRecord = z.object({ code: z.string(), deviceName: z.string(), deviceKey: z.string() });

/**
 * A REAL DAEMON'S PAIRING, A REAL RENDEZVOUS, A REAL KERNEL SESSION: Access's own pairing service over a real devices file (in
 * memory) answers the sealed `pair` record, its devices answer the `device` proof, and the remotes plugin's own link accepts
 * the stream; only the sockets (a bridge to the real rendezvous Durable Object) and the clock are scripted.
 */
export async function workerMachine(older: { readonly refusesHello?: (hello: string) => string | undefined } = {}) {
  const identity = await daemonIdentity();
  const daemonId = identity.daemonId as DaemonId;
  const now = { ms: Date.parse('2026-12-19T09:00:00.000Z') };
  const folder = new MemoryStateFolder();
  const repository = new StatePairingRepository(folder.port([DevicesFile]));
  const opened = await repository.open({ daemonId, daemonName: 'workstation' });
  const credentials = new PairingDeviceRegistry(daemonId, opened.devices);
  const lines: { event: string }[] = [];
  let sequence = 0;
  const nextDeviceId = (): string => {
    sequence += 1;
    return `fy_device_id_${String(sequence).padStart(22, 'w')}`;
  };
  const service = new AuditedPairingService(
    {
      daemonId,
      daemonName: 'workstation',
      reach: () => ({
        advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
      }),
      carriers: { current: () => [{ kind: 'direct', url: 'https://workstation.example.test' }] },
      clock: { now: () => now.ms },
      cryptography: {
        pairingCode: () => '7F3K-Q2ND',
        pairingId: () => `fy_pair_${'b'.repeat(22)}`,
        deviceId: nextDeviceId,
      },
      devices: repository,
      credentials,
    },
    {
      log: async draft => void lines.push(draft as never),
      alert: { newDevicePaired: async () => undefined },
      failures: () => undefined,
    },
  );

  const pair: SessionMode = {
    principalKind: 'none',
    redeem: async (attempt: ModeRedemption): Promise<ModeRedeemed | 'refused'> => {
      const record = PairRecord.safeParse(attempt.proof.body);
      if (!record.success) return 'refused';
      const result = await service.redeemInSession({ ...record.data, prove: attempt.prove }, { kind: 'relay' });
      return result.kind === 'paired' ? { outcome: 'paired', fields: { response: result.response } } : 'refused';
    },
  };
  const device: SessionMode = {
    principalKind: 'device',
    holder: async proof => {
      const deviceId = (proof.body as { deviceId?: string }).deviceId ?? '';
      const key = await service.deviceKey(deviceId);
      return key === undefined ? undefined : { holder: deviceId as HolderId, key };
    },
    watch: () => () => undefined,
  };
  const clock = fixedClock('2026-12-19T09:00:00.000Z');
  const registry = new WorkerRegistry();
  const link = acceptLink({ registry, clock, log });
  /** The link as it is or, for a daemon of an earlier release, with that release's own refusal of a hello in front of it. */
  const accept: typeof link = async call => {
    const attach = await link(call);
    return async downstream => {
      const handler = await attach(downstream);
      const { refusesHello } = older;
      if (refusesHello === undefined) return handler;
      return {
        open: async () => await handler.open(),
        fromClient: frame => {
          const sentence = typeof frame === 'string' ? refusesHello(frame) : undefined;
          if (sentence === undefined) handler.fromClient(frame);
          else downstream.close(LINK_CLOSES.badHello.code, sentence);
        },
        close: ended => handler.close(ended),
      };
    };
  };
  const layer = session.createSessionLayer({
    crypto: sessionCrypto,
    identity,
    modes: key => (key === 'device' ? device : key === 'pair' ? pair : undefined),
    dispatch: async () => errorResponse(404, 'no routes here', 'not_found'),
    sockets: {
      upgrade: async (request: ApiRequest) =>
        request.path === LINK
          ? { outcome: 'accepted', attach: await accept({ request, params: new Map() }) }
          : { outcome: 'unclaimed' },
      reauthorize: () => true,
    },
    clock,
  });
  const bridge = new RendezvousBridge();
  const admission = {
    daemonId,
    clock: clock as never,
    layer,
    signer: { daemonId, sign: createIdentitySigner(identity).sign },
  } as unknown as Parameters<RendezvousBridge['admitDaemon']>[0];
  await bridge.admitDaemon(admission);
  onTestFinished(() => {
    layer.close();
    bridge.dispose();
  });
  return {
    identity,
    daemonId,
    service,
    registry,
    bridge,
    lines,
    now,
    link: LINK,
    carrier: 'relay' as CarrierKey,
    /** The rendezvous goes away under every session (they hear `4404`), and comes back: the same daemon admitted again. */
    rendezvous: {
      goesAway: async () => await bridge.daemonLeaves(),
      returns: async () => void (await bridge.admitDaemon(admission)),
    },
    /** The owner removes the machine in the app: the record is revoked and the registry ends its link with the real close. */
    revoke: async (deviceId: string) => {
      await service.revokeDevice(deviceId);
      registry.end(deviceId, LINK_CLOSES.revoked);
    },
  };
}
