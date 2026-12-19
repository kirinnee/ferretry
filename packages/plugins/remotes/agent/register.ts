import {
  PairingOutcomeUnknownError,
  RelayPairingRefusedError,
  RelaySessionError,
  type CarrierDial,
  type PairDirectInput,
  type PairingLeg,
  type RelayPairingOutcome,
} from '@ferretry/app/pair-client';
import { PairingCodeSchema, PairingResponseSchema, parsePairingFragment } from '@ferretry/plugin-access/contract';
import type { HostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import type { DeviceKey } from './device-key.ts';
import { alreadyRegistered, KeyFileError, type WorkerIdentity } from './key-file.ts';

/**
 * `fyw register <link>`: redeem a WORKER pairing code once, keep the key it made.
 *
 * Everything that touches the world is a port, so this is the whole flow and no I/O: the hosted relay's advertisement, the sealed
 * `pair` session (the app's own client, handed in), a fresh key, the key file and the clock. The worker dials OUT through the
 * relay and nothing else: it never listens, and it does not try the daemon's own address, which from another machine may
 * be a private address that is somebody else's.
 */

/** Said when the answer is a result for a person: a plain sentence, and the exit code it carries. */
export class RegisterRefusal extends Error {
  override readonly name = 'RegisterRefusal';
}

export interface RegisterPorts {
  readonly discoverRelay: () => Promise<HostedRelayFallback>;
  /** The relay carrier to one daemon: a socket to the rendezvous, sealed above it. */
  readonly dial: (address: string, daemonId: string) => CarrierDial;
  readonly pair: (input: PairDirectInput, leg: PairingLeg) => Promise<RelayPairingOutcome>;
  readonly newKey: () => Promise<DeviceKey>;
  readonly appSession: () => string;
  readonly identity: {
    readonly exists: () => boolean;
    readonly path: string;
    /** Makes and checks the key directory. Called before the code leaves, so a directory that cannot hold the key never spends it. */
    readonly prepare: () => void;
    readonly save: (identity: WorkerIdentity) => void;
  };
  readonly machineName: string;
  readonly now: () => Date;
}

/** The pairing link or its `v1;…` fragment, as a seed. A bare code is told what it lacks. */
export function readWorkerLink(text: string): ReturnType<typeof parsePairingFragment> {
  const trimmed = text.trim();
  if (PairingCodeSchema.safeParse(trimmed).success) {
    throw new RegisterRefusal(
      'A code alone does not say which machine to join. Paste the whole link that Add machine shows (it starts with https://).',
    );
  }
  const hash = trimmed.indexOf('#');
  try {
    return parsePairingFragment(hash >= 0 ? trimmed.slice(hash) : trimmed);
  } catch (reason) {
    throw new RegisterRefusal(
      `That is not a pairing link (${(reason as Error).message}). Copy it again from Add machine.`,
    );
  }
}

/** Registers this machine. Resolves with what to tell the person; throws {@link RegisterRefusal} or {@link KeyFileError} with a sentence. */
export async function register(link: string, ports: RegisterPorts): Promise<string> {
  const seed = readWorkerLink(link);
  if (ports.identity.exists()) throw new KeyFileError(alreadyRegistered(ports.identity.path));
  ports.identity.prepare();

  const relay = await ports.discoverRelay();
  if (relay.kind !== 'available') {
    throw new RegisterRefusal(
      relay.kind === 'disabled'
        ? 'The hosted relay is switched off, and a worker can only dial out through a relay, so it cannot register now.'
        : `Could not find the hosted relay (${relay.kind === 'undetermined' ? relay.reason : 'still checking'}), so this machine cannot register yet. Check the connection and try again.`,
    );
  }

  const key = await ports.newKey();
  const input: PairDirectInput = {
    address: relay.relayUrl,
    daemonId: seed.daemonId,
    code: seed.code,
    key: {
      deviceName: ports.machineName,
      publicKey: key.publicKey,
      key: key.handle,
      // Not called by the session: it is the shape the browser's pairing hands over, and the worker persists after the answer below.
      save: async () => undefined,
    },
  };
  let outcome: RelayPairingOutcome;
  try {
    outcome = await ports.pair(input, {
      kind: 'relay',
      address: relay.relayUrl,
      dial: ports.dial(relay.relayUrl, seed.daemonId),
    });
  } catch (reason) {
    throw refusalFor(reason);
  }

  const answer = PairingResponseSchema.safeParse(outcome.response);
  if (!answer.success || answer.data.daemonId !== seed.daemonId) {
    throw new RegisterRefusal(
      'The daemon answered with something this program does not understand, so nothing was saved. Make a new code and try again.',
    );
  }
  try {
    ports.identity.save({
      version: 1,
      daemonId: answer.data.daemonId,
      deviceId: answer.data.deviceId,
      daemonName: answer.data.daemonName,
      publicKey: key.publicKey,
      privateKey: key.privateKey,
      appSession: ports.appSession(),
      registeredAt: ports.now().toISOString(),
    });
  } catch (reason) {
    const why = reason instanceof KeyFileError ? reason.message : `Cannot save the key: ${(reason as Error).message}`;
    throw new RegisterRefusal(
      `${why} The daemon DID register this machine: remove it in the app (Settings › Machines) and register again.`,
    );
  }
  return `Registered with ${answer.data.daemonName}. The key is saved in ${ports.identity.path}; it never leaves this machine.`;
}

/** One plain sentence for every way a pairing attempt can end badly, and never the code or a key in it. */
function refusalFor(reason: unknown): RegisterRefusal {
  if (reason instanceof RelayPairingRefusedError) {
    return new RegisterRefusal(
      'That code is wrong, expired or already used. Make a new one in the app (Settings › Machines › Add machine) and try again.',
    );
  }
  if (reason instanceof PairingOutcomeUnknownError) {
    return new RegisterRefusal(
      'The code reached the daemon but its answer never arrived, so this machine may be registered without a key here. Remove it in the app (Settings › Machines) if it is listed, then make a new code.',
    );
  }
  if (reason instanceof RelaySessionError) {
    return new RegisterRefusal(`Could not reach the daemon through the relay: ${reason.message}`);
  }
  return new RegisterRefusal(`Registering failed: ${(reason as Error).message}`);
}
