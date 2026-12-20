import { directDial, SessionTransport, WebCryptoRelayCrypto, type SocketLike } from '@ferretry/app/pair-client';
import type { HostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import { type ByteLink, LaneMux, type RemoteCapability } from '../contract/index.ts';
import type { Advertisement } from './advertise.ts';
import { deviceKeyHandle } from './device-key.ts';
import { identityPath, KeyFileError, loadIdentity, type WorkerIdentity } from './key-file.ts';
import { openLink, type RunningLink } from './link.ts';
import { linkPipe } from './pipe.ts';
import { FileKeyRotation } from './rotate.ts';

/** What opening a session as this worker needs from the world (every dial, and a rotation of the key). */
export interface TransportConfig {
  readonly directory: string;
  /** The hosted relay's advertisement, read fresh each time (it may have moved while this machine was away). */
  readonly discoverRelay: () => Promise<HostedRelayFallback>;
  readonly openSocket: (url: string) => SocketLike;
  /** Fire-and-forget timer, as the carrier wants it. */
  readonly after: (delayMs: number, run: () => void) => void;
}

/**
 * The worker's session transport for `identity`: the hosted relay, the device key, and the key-file rotation port, so a key a
 * rotation left pending is tried once when the current one is refused. The caller closes it.
 */
export async function workerTransport(config: TransportConfig, identity: WorkerIdentity): Promise<SessionTransport> {
  const crypto = new WebCryptoRelayCrypto();
  const handleFor = (privateKey: string) => deviceKeyHandle(globalThis.crypto.subtle, crypto, privateKey);
  const relay = await config.discoverRelay();
  if (relay.kind !== 'available') throw new Error('the hosted relay could not be found');
  return new SessionTransport({
    crypto,
    daemonId: identity.daemonId,
    device: {
      deviceId: identity.deviceId,
      appSession: identity.appSession,
      key: await handleFor(identity.privateKey),
    },
    claim: async () => {
      const current = loadIdentity(config.directory);
      return current === undefined
        ? undefined
        : {
            deviceId: current.deviceId,
            appSession: current.appSession,
            key: await handleFor(current.privateKey),
          };
    },
    rotation: new FileKeyRotation(config.directory, handleFor),
    dial: directDial({
      address: relay.relayUrl,
      daemonId: identity.daemonId,
      openSocket: config.openSocket,
      after: config.after,
    }),
  });
}

/** What one dial needs from the world. `main.ts` names the real ones; the integration tests name a real rendezvous. */
export interface DialConfig extends TransportConfig {
  /** A timer that can be cancelled, as the link wants it. */
  readonly timer: (delayMs: number, run: () => void) => () => void;
  readonly name: string;
  readonly offers: readonly RemoteCapability[];
  /** When set, worked out at every dial and used in place of `offers` (phones come and go between links). */
  readonly advertise?: () => Promise<Advertisement>;
  readonly now: () => number;
  /** The daemon welcomed this worker: a line for the log, and the notes it sent (what it changed about the hello). */
  readonly onLinked?: (daemonName: string, notes: readonly string[]) => void;
  /** Serves what the daemon sends on the link's `processes` lane (channels). Returns what to call when the link ends. */
  readonly serve?: (lane: ByteLink, proxyGuard?: 2) => () => void;
}

/**
 * One dial: read the key (again, so a key a rotation promoted is the next link's key and a file made readable is refused NOW),
 * find the relay, open the link through the app's own session transport. The returned link's end also closes the transport.
 * An unusable key file throws {@link KeyFileError}, which the loop treats as final; anything else is a failed dial.
 */
export function linkDialer(config: DialConfig): () => Promise<RunningLink> {
  return async () => {
    const identity = loadIdentity(config.directory);
    if (identity === undefined) throw new KeyFileError(`The key file ${identityPath(config.directory)} is gone.`);
    const advertised = (await config.advertise?.()) ?? { offers: config.offers, counts: {} };
    const transport = await workerTransport(config, identity);
    // The link going away for any reason: from here a lane closing is the link's end, not a fault of the lane.
    let over = false;
    const wire =
      config.serve === undefined
        ? undefined
        : linkPipe({
            send: bytes => link.send(bytes),
            leave: () => link.leave(),
            queued: () => link.queued(),
            after: config.timer,
          });
    // The link after the welcome is cut into lanes, as the daemon cuts it: a frame no lane can read ends the link.
    const lanes = wire === undefined ? undefined : new LaneMux(wire.pipe, () => link.leave());
    let stop = (): void => undefined;
    const link = openLink({
      transport,
      name: config.name,
      offers: advertised.offers,
      counts: advertised.counts,
      now: config.now,
      after: config.timer,
      ...(wire === undefined ? {} : { onBinary: wire.feed }),
      onWelcome: (notes, proxyGuard) => {
        if (lanes !== undefined) {
          const processes = lanes.lane('processes');
          // A lane that ends while the link is up ended on a fault (a frame nobody can read, an outbox the daemon will not
          // drain): the daemon would still list this worker and wait for answers that can never come, so the whole session ends
          // and the loop dials a fresh one.
          processes.onClose(() => {
            if (!over) link.leave();
          });
          stop = config.serve?.(processes, proxyGuard) ?? stop;
        }
        config.onLinked?.(identity.daemonName, notes);
      },
    });
    return {
      leave: link.leave,
      send: link.send,
      queued: link.queued,
      ended: link.ended.finally(() => {
        over = true;
        wire?.end();
        stop();
        transport.close();
      }),
    };
  };
}
