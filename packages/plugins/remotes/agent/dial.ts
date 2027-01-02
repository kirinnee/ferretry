import { directDial, SessionTransport, WebCryptoRelayCrypto, type SocketLike } from '@ferretry/app/pair-client';
import type { HostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import { type ByteLink, type CommandsOffer, LaneMux, type RemoteCapability } from '../contract/index.ts';
import type { Advertisement } from './advertise.ts';
import { deviceKeyHandle } from './device-key.ts';
import { keptAlive } from './keep-alive.ts';
import { identityPath, KeyFileError, loadIdentity } from './key-file.ts';
import { openLink, refusedForCommands, type RunningLink } from './link.ts';
import { type LinkPipe, linkPipe } from './pipe.ts';
import { FileKeyRotation } from './rotate.ts';

export interface CommandsLane {
  readonly offer: CommandsOffer;
  readonly serve: (lane: ByteLink, small: LinkPipe['small']) => () => void;
  /** The `pages` lane: browsers under the same yes. Returns what to call when the link ends. */
  readonly servePages?: (lane: ByteLink) => () => void;
  /** Tells once this worker can say more of itself than {@link offer} did, so that it links again. Returns what stops the telling. */
  readonly untilMore?: (ready: () => void) => () => void;
}

/** What one dial needs from the world. `main.ts` names the real ones; the integration tests name a real rendezvous. */
export interface DialConfig {
  readonly directory: string;
  /** The hosted relay's advertisement, read fresh at every dial (it may have moved while this machine was away). */
  readonly discoverRelay: () => Promise<HostedRelayFallback>;
  readonly openSocket: (url: string) => SocketLike;
  /** Fire-and-forget timer, as the carrier wants it. */
  readonly after: (delayMs: number, run: () => void) => void;
  /** A timer that can be cancelled, as the link wants it. */
  readonly timer: (delayMs: number, run: () => void) => () => void;
  readonly name: string;
  readonly offers: readonly RemoteCapability[];
  /** When set, worked out at every dial and used in place of `offers` (phones come and go between links). */
  readonly advertise?: () => Promise<Advertisement>;
  readonly now: () => number;
  /**
   * Set when this worker was started to take commands. Asked at every dial, as what a worker offers always is: what the hello says and
   * what serves the `commands` lane, or `undefined` when it knows nobody whose yes it could take.
   */
  readonly commands?: () => Promise<CommandsLane | undefined>;
  /** While a link is up without commands for want of a key: tells when there is one, so the worker links again with them. */
  readonly untilCommands?: (ready: () => void) => () => void;
  /** A line for the log that is not about one link's end. */
  readonly say?: (line: string) => void;
  /** The daemon welcomed this worker: a line for the log, and the notes it sent (what it changed about the hello). */
  readonly onLinked?: (daemonName: string, notes: readonly string[]) => void;
  /** Serves what the daemon sends on the link's `processes` lane (channels), given what the hello offered. Returns what to call when the link ends. */
  readonly serve?: (lane: ByteLink, offers: readonly RemoteCapability[]) => () => void;
  /** Serves the `phones` lane (what the daemon asks of this machine's phones), given what the hello offered. Returns what to call when the link ends. */
  readonly servePhones?: (lane: ByteLink, offers: readonly RemoteCapability[]) => () => void;
}

/**
 * One dial: read the key (again, so a key a rotation promoted is the next link's key and a file made readable is refused NOW),
 * find the relay, open the link through the app's own session transport. The returned link's end also closes the transport.
 * An unusable key file throws {@link KeyFileError}, which the loop treats as final; anything else is a failed dial.
 */
export function linkDialer(config: DialConfig): () => Promise<RunningLink> {
  const crypto = new WebCryptoRelayCrypto();
  const handleFor = (privateKey: string) => deviceKeyHandle(globalThis.crypto.subtle, crypto, privateKey);
  // Set when an older daemon refused the hello for its commands: the next link comes up without them, and the one after that tries
  // the whole hello again, for the daemon may have been updated meanwhile.
  let without = false;
  return async () => {
    const identity = loadIdentity(config.directory);
    if (identity === undefined) throw new KeyFileError(`The key file ${identityPath(config.directory)} is gone.`);
    const advertised = (await config.advertise?.()) ?? { offers: config.offers, counts: {} };
    const asked = await config.commands?.();
    const commands = without ? undefined : asked;
    if (commands === undefined && advertised.offers.length === 0)
      throw new Error(
        without
          ? 'that daemon does not take commands yet, and this worker offers nothing else. Update Ferretry there'
          : 'nothing this machine offers is available right now',
      );
    const relay = await config.discoverRelay();
    if (relay.kind !== 'available') throw new Error('the hosted relay could not be found');
    const transport = new SessionTransport({
      crypto,
      daemonId: identity.daemonId,
      device: {
        deviceId: identity.deviceId,
        appSession: identity.appSession,
        key: await handleFor(identity.privateKey),
      },
      rotation: new FileKeyRotation(config.directory, handleFor),
      dial: keptAlive(
        directDial({
          address: relay.relayUrl,
          daemonId: identity.daemonId,
          openSocket: config.openSocket,
          after: config.after,
        }),
        { after: config.timer, now: config.now },
      ),
    });
    // The link going away for any reason: from here a lane closing is the link's end, not a fault of the lane.
    let over = false;
    const wire =
      config.serve === undefined && config.servePhones === undefined && commands === undefined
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
    let stopPhones = (): void => undefined;
    let stopCommands = (): void => undefined;
    const link = openLink({
      transport,
      name: config.name,
      offers: advertised.offers,
      counts: advertised.counts,
      ...(commands === undefined ? {} : { commands: commands.offer }),
      now: config.now,
      after: config.timer,
      ...(wire === undefined ? {} : { onBinary: wire.feed }),
      onWelcome: notes => {
        if (lanes !== undefined) {
          const processes = lanes.lane('processes');
          // A lane that ends while the link is up ended on a fault (a frame nobody can read, an outbox the daemon will not
          // drain): the daemon would still list this worker and wait for answers that can never come, so the whole session ends
          // and the loop dials a fresh one.
          processes.onClose(() => {
            if (!over) link.leave();
          });
          stop = config.serve?.(processes, advertised.offers) ?? stop;
          const phones = lanes.lane('phones');
          // The same for the phones lane: a lane that ends while the link is up is a fault of the link, never a quiet loss of its phones.
          phones.onClose(() => {
            if (!over) link.leave();
          });
          stopPhones = config.servePhones?.(phones, advertised.offers) ?? stopPhones;
          // Only the relay is ever dialled here (above), so commands are served on no other way in.
          if (commands !== undefined) {
            const lane = lanes.lane('commands');
            lane.onClose(() => {
              if (!over) link.leave();
            });
            const pages = lanes.lane('pages');
            pages.onClose(() => {
              if (!over) link.leave();
            });
            const stops = [
              commands.serve(lane, wire?.small ?? (() => undefined)),
              commands.servePages?.(pages),
              commands.untilMore?.(() => link.leave()),
            ];
            stopCommands = () => {
              for (const end of stops) end?.();
            };
          }
        }
        if (config.commands !== undefined && asked === undefined)
          stopCommands = config.untilCommands?.(() => link.leave()) ?? stopCommands;
        without = false;
        config.onLinked?.(identity.daemonName, notes);
      },
    });
    return {
      leave: link.leave,
      send: link.send,
      queued: link.queued,
      ended: link.ended
        .then(end => {
          if (commands !== undefined && refusedForCommands(end)) {
            without = true;
            config.say?.(
              'That daemon does not take commands yet: linking without them. Update Ferretry there to use them.',
            );
          }
          return end;
        })
        .finally(() => {
          over = true;
          wire?.end();
          stop();
          stopPhones();
          stopCommands();
          transport.close();
        }),
    };
  };
}
