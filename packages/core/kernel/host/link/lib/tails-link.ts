/**
 * `fyd tails link <code> --fingerprint <daemon id>`: THE TAIL HOST ON A MACHINE THAT IS NOT THE DAEMON'S (FT-7b part 3,
 * docs/pairing.md "Pairing a host"). The owner mints a code with `fy pair --host`; this machine makes its own key (a `0600` file in
 * a `0700` folder under its own home), presents the code and the key's PUBLIC half to the daemon proved against the pinned
 * fingerprint, keeps the id the daemon answers, and then runs THE SAME Tail host program `fyd tails` runs under a daemon, with its
 * bus on a link to that daemon. With no code, a host that paired before links again from what it kept (`link.json` and the key);
 * with a code, nothing kept is read: the address, the relay and the fingerprint are the ones typed with it.
 *
 * The daemon is reached DIRECT first (`--url`, when it was given), then over a relay: the owner's own (`--relay`) or the hosted
 * one the directory advertises (`relay-dial.ts`). Pairing walks the same two; the code is sent only to a daemon that proved itself.
 *
 * Nothing here reaches the network, the disk or a timer: the composition (`adapters/tails-link-real.ts`) supplies them, so a suite
 * runs the whole command against a daemon built beside it.
 *
 * GAP: it takes the addresses and fingerprint as flags, not a pairing link: reading a link's fragment is the pairing
 * grammar's, which lives in Access (a plugin the kernel does not import). `fy pair --host` prints the command with both.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { milliseconds } from '@ferretry/std';
import type {
  BuildHash,
  HostedProgramContext,
  HostedProgramFactory,
  ProcessEpoch,
  ProcessIdentity,
  LinkConsent,
} from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { LinkHostOffer, LinkRelayDirectory } from '../../../contract/host-link.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import { CHILD_EXIT } from '../../hosted/lib/child.ts';
import { runLinkedChild } from '../../hosted/lib/linked-child.ts';
import { TAILS } from '../../hosted/lib/kinds.ts';
import { SessionClient, type CarrierEnd, type ClientCarrier } from '../../session/client/lib/client.ts';
import { SESSION_CLOSE_CODES, type SessionCrypto } from '../../session/wire/index.ts';
import { HostLink, LINK_ATTEMPT_DEADLINE_MS, type LinkCarrierName, type LinkDial } from './host-link.ts';
import type { LinkedRunning } from './linked-ferrets.ts';
import type { HostKeySigner } from './open-link.ts';
import { createRevocation } from './revocation.ts';
import { redeemHostCode, type HostKeyPair, type Redeemed } from './redeem.ts';
import { relayAddress, relayDial, type RelayDialOptions } from './relay-dial.ts';

/** The host key as this command uses it (`HostKeyFile` is one). */
export interface TailsLinkKey extends HostKeyPair {
  readonly hostId: string | undefined;
  paired(hostId: string): Promise<TailsLinkKey>;
  signer(): HostKeySigner;
}

/** Where a host machine keeps what it needs to link again: its folder, and the file the daemon's address is saved in. */
export interface TailsLinkFiles {
  /** The key in `folder`, made first when there is none; a folder or file others can read is refused (`HostKeyFile.open`). */
  key(folder: string): Promise<TailsLinkKey>;
  read(path: string): Promise<string | undefined>;
  /** Writes `0600`, atomically. */
  write(path: string, text: string): Promise<void>;
  /** Makes the Tail host's own state folder `0700`. */
  makeStateFolder(path: string): Promise<void>;
}

export interface TailsLinkPorts {
  /** The words after `tails link`. */
  readonly args: readonly string[];
  /** The harness homes on THIS machine the host may read transcripts from: the daemon names none for a host elsewhere. */
  readonly transcriptRoots: readonly string[];
  /** This machine's own state home (`FY_HOME`): the link's folder and the Tail host's log live under it. */
  readonly home: string;
  /** The name the daemon lists this host under when no `--name` says otherwise. */
  readonly machineName: string;
  readonly files: TailsLinkFiles;
  /** Dials the daemon's own listener: a carrier, or nothing when it cannot be reached (the direct carrier, `dialDirect`). */
  readonly dial: (url: string, daemonId: string, signal?: AbortSignal) => Promise<ClientCarrier | undefined>;
  /** Dials a rendezvous: the same socket, kept alive, and saying why it ended. */
  readonly dialRelay: RelayDialOptions['connect'];
  /** The hosted relay directory's reader, when this build has one; `--relay` needs none. */
  readonly relayDirectory?: LinkRelayDirectory | undefined;
  readonly crypto: SessionCrypto;
  readonly clock: Clock;
  readonly say: (line: string) => void;
  readonly programs: readonly HostedProgramFactory[];
  readonly halves: readonly TailImplementation[];
  /** The worker threads this host may start (its program keeps a blocking read off its own loop). */
  readonly workers?: NonNullable<HostedProgramContext['workers']>;
  /** The build this host runs: the daemon refuses any other (`host-build-mismatch`). */
  readonly build: BuildHash;
  /** This machine's consent, for the daemon a link is with; absent: nothing can start here. */
  readonly consent?: {
    readonly folder: (daemonId: string, name: string) => ReturnType<LinkConsent['folder']>;
    readonly stops: (daemonId: string) => Promise<readonly string[]>;
  };
  /** Running ferrets here, for the consent above; a sentence when this machine cannot. Absent: none is ever started. */
  readonly ferrets?: (link: {
    readonly stateFolder: string;
    readonly folder: LinkConsent['folder'];
  }) => LinkedRunning | { readonly refused: string };
  /** What this machine offers a daemon (`fyd tails allow`, and its logins), read fresh at each ask. */
  readonly offer?: (daemonId: string) => Promise<LinkHostOffer>;
  /** Resolves when the operator asks the host to stop; asked for once, when the host is about to run. */
  readonly stopped: () => Promise<void>;
}

const Saved = z.strictObject({
  url: z.string().min(1).optional(),
  daemonId: z.string().min(1),
  relay: z.string().min(1).optional(),
});

/** The folder under the home that holds the host's key and `link.json`. */
export const tailsLinkFolder = (home: string): string => `${home}/state/tails-link`;
/**
 * Where the linked host keeps its tail log, its launch ledger, its runner socket and the homes of its ferrets: a folder of the
 * PAIRING (this daemon, this host id), under the LINK's, never `state/tails`, which this machine's own daemon's Tail host holds.
 * A machine paired with another daemon since (or again) starts from an empty folder, so work of the former pairing is never
 * listed, stopped or answered for to the new daemon: it keeps running there, for this machine's own owner alone. Named by a
 * hash of both ids, never by them: no id is ever a path, and a socket path stays short.
 */
export const tailsStateFolder = (home: string, daemonId: string, hostId: string): string =>
  `${tailsLinkFolder(home)}/tails/${createHash('sha256')
    .update(`${daemonId.length}:${daemonId}\0${hostId}`)
    .digest('hex')
    .slice(0, 24)}`;

const USAGE =
  'Usage: fyd tails link <code> --fingerprint <daemon id> [--url <daemon address>] [--relay <relay address>] [--name <this machine>]\n' +
  '       fyd tails link          (a host that already paired links again)';

interface Asked {
  readonly code: string | undefined;
  readonly url: string | undefined;
  readonly relay: string | undefined;
  readonly fingerprint: string | undefined;
  readonly name: string | undefined;
}

/** The words after `tails link`, or the sentence that says what is wrong. */
export function readLinkArguments(args: readonly string[]): Asked | { readonly refused: string } {
  let code: string | undefined;
  const flags: Record<'url' | 'relay' | 'fingerprint' | 'name', string | undefined> = {
    url: undefined,
    relay: undefined,
    fingerprint: undefined,
    name: undefined,
  };
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] as string;
    if (word === '--url' || word === '--relay' || word === '--fingerprint' || word === '--name') {
      const value = args[at + 1];
      if (value === undefined || value.startsWith('--')) return { refused: `${word} needs a value.\n${USAGE}` };
      flags[word.slice(2) as keyof typeof flags] = value;
      at += 1;
    } else if (word.startsWith('--')) return { refused: `${word} is not an option here.\n${USAGE}` };
    else if (code === undefined) code = word;
    else return { refused: `More than one code was given.\n${USAGE}` };
  }
  return { code, ...flags };
}

/** Runs the command; the exit code is the process's. */
export async function runTailsLink(ports: TailsLinkPorts): Promise<number> {
  const asked = readLinkArguments(ports.args);
  if ('refused' in asked) {
    ports.say(asked.refused);
    return CHILD_EXIT.notStarted;
  }
  const program = ports.programs.find(candidate => candidate.word === TAILS.word);
  if (program?.owner === undefined) {
    ports.say('No program in this build runs a Tail host on its own.');
    return CHILD_EXIT.notStarted;
  }
  const folder = tailsLinkFolder(ports.home);
  let key: TailsLinkKey;
  try {
    key = await ports.files.key(folder);
  } catch (error) {
    ports.say(error instanceof Error ? error.message : 'The host key could not be opened.');
    return CHILD_EXIT.notStarted;
  }
  const savedPath = `${folder}/link.json`;
  const text = await ports.files.read(savedPath).catch(() => undefined);
  const saved = readSaved(text);
  // A new code is a new pairing: only what was typed counts, or an address saved by the last one would be dialled for ever.
  const kept = asked.code === undefined ? saved : undefined;
  const url = asked.url ?? kept?.url;
  const relay = asked.relay ?? kept?.relay;
  const daemonId = asked.fingerprint ?? kept?.daemonId;
  if (relay !== undefined && relayAddress(relay) === undefined) {
    ports.say('--relay must be an https or wss address (plain http or ws only on this machine itself).');
    return CHILD_EXIT.notStarted;
  }
  if (asked.code !== undefined) {
    if (daemonId === undefined) {
      ports.say(`Pairing needs the daemon's fingerprint.\n${USAGE}`);
      return CHILD_EXIT.notStarted;
    }
    const dials = dialsFor(ports, daemonId, url, relay);
    const redeemed = await redeem(ports, dials, daemonId, key, asked.code, asked.name ?? ports.machineName);
    if ('refused' in redeemed) {
      ports.say(redeemed.refused);
      return CHILD_EXIT.notStarted;
    }
    key = redeemed.key;
    await ports.files.write(savedPath, JSON.stringify({ url, daemonId, relay }));
    ports.say('Paired. This machine is now a linked host of that daemon.');
  } else if (key.hostId === undefined || daemonId === undefined) {
    ports.say(`This machine is not paired with a daemon yet.\n${USAGE}`);
    return CHILD_EXIT.notStarted;
  }
  const hostId = key.hostId as string;
  const stateFolder = tailsStateFolder(ports.home, daemonId, hostId);
  try {
    await ports.files.makeStateFolder(stateFolder);
  } catch (error) {
    ports.say(error instanceof Error ? error.message : 'The state folder could not be made.');
    return CHILD_EXIT.notStarted;
  }
  const identity: ProcessIdentity = {
    kind: TAILS.kind,
    owner: program.owner as PluginId,
    // The id the daemon knows this host by: its gate compares it with the id the key proved.
    instance: hostId as ProcessIdentity['instance'],
    epoch: ports.clock.nowMs() as ProcessEpoch,
  };
  const signer = key.signer();
  // Resolves when an offer finds this machine paired with another daemon since this link began.
  const overtaken = Promise.withResolvers<void>();
  const revocation = createRevocation({
    read: async () => await ports.files.read(`${folder}/revoked.json`),
    write: async text => await ports.files.write(`${folder}/revoked.json`, text),
    daemonId,
    nowMs: () => ports.clock.nowMs(),
    say: ports.say,
  });
  const places = ports.consent;
  const consent: LinkConsent | undefined =
    places === undefined
      ? undefined
      : {
          folder: async name =>
            (await revocation.state()) === 'none'
              ? await places.folder(daemonId, name)
              : { refused: 'the daemon revoked this machine' },
          stops: async () => ({
            revoked: (await revocation.state()) === 'believed',
            folders: await places.stops(daemonId),
          }),
        };
  const ferrets = consent === undefined ? undefined : ports.ferrets?.({ stateFolder, folder: consent.folder });
  if (ferrets !== undefined && 'refused' in ferrets) {
    ports.say(ferrets.refused);
    return CHILD_EXIT.notStarted;
  }
  await ferrets?.sweep().catch(() => ports.say('tails link: the homes of ended ferrets could not be cleared'));
  const offer = ports.offer;
  const offered =
    offer === undefined
      ? undefined
      : async (): Promise<LinkHostOffer> => {
          // Read again at every ask: a pairing typed since must not be answered with the old daemon's consent.
          if (savedDaemon(await ports.files.read(savedPath).catch(() => undefined)) === daemonId)
            return await offer(daemonId);
          ports.say('tails link: this machine has been paired with another daemon since, so this link ends.');
          overtaken.resolve();
          return { folders: [], logins: [] };
        };
  return await runLinkedChild({
    program,
    identity,
    build: ports.build,
    halves: ports.halves,
    ...(ports.workers === undefined ? {} : { workers: ports.workers }),
    environment: { STATE: stateFolder, ROOTS: JSON.stringify(ports.transcriptRoots) },
    ...(offered === undefined ? {} : { offer: offered }),
    ...(consent === undefined ? {} : { consent }),
    ...(ferrets === undefined ? {} : { ferrets }),
    clock: ports.clock,
    say: line => ports.say(`tails link: ${line}`),
    stopped: Promise.race([ports.stopped(), overtaken.promise]),
    runner: onConnected => {
      // Said once per reason: a daemon that is away, or refuses, is asked again for as long as it takes.
      let said: string | undefined;
      let carried: LinkCarrierName = 'direct';
      const walking = new HostLink({
        crypto: ports.crypto,
        clock: ports.clock,
        daemonId,
        signer,
        dials: dialsFor(ports, daemonId, url, relay),
        onRevoked: () => void revocation.seen().catch(() => ports.say('tails link: the revoke could not be noted')),
        onConnected: (transport, carrier) => {
          carried = carrier;
          void revocation.linked().catch(() => undefined);
          onConnected(transport);
        },
        onState: state => {
          if (state.state !== 'waiting' || state.sentence === said) return;
          said = state.sentence;
          ports.say(`not linked: ${state.sentence}`);
        },
      });
      return {
        start: () => walking.start(),
        stop: () => walking.stop(),
        welcomed: () => {
          said = undefined;
          walking.welcomed();
          ports.say(`linked to the daemon (${carried})`);
        },
      };
    },
  });
}

export function savedDaemon(text: string | undefined): string | undefined {
  return readSaved(text)?.daemonId;
}

function readSaved(text: string | undefined): z.infer<typeof Saved> | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = Saved.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The carriers in the order they are tried: direct when an address is known, then the relay. */
function dialsFor(
  ports: TailsLinkPorts,
  daemonId: string,
  url: string | undefined,
  relay: string | undefined,
): readonly LinkDial[] {
  const direct: LinkDial[] =
    url === undefined ? [] : [{ carrier: 'direct', dial: signal => ports.dial(url, daemonId, signal) }];
  return [
    ...direct,
    relayDial({
      daemonId,
      explicit: relay,
      directory: ports.relayDirectory,
      connect: ports.dialRelay,
      nowMs: () => ports.clock.nowMs(),
    }),
  ];
}

const EXPIRED: CarrierEnd = { code: SESSION_CLOSE_CODES.heartbeatTimeout, reason: 'pairing did not finish in time' };

/**
 * Presents the code and the key's public half, over the first carrier that reaches a daemon holding the pinned fingerprint,
 * and keeps the id it answered. A carrier that does not get that far spends nothing, so the next is tried; once the code has
 * been sent the answer is final, whatever it is (§14: a sealed refusal is not a transport failure).
 */
async function redeem(
  ports: TailsLinkPorts,
  dials: readonly LinkDial[],
  daemonId: string,
  key: TailsLinkKey,
  code: string,
  name: string,
): Promise<{ readonly key: TailsLinkKey } | { readonly refused: string }> {
  const missed: string[] = [];
  let unproven: string | undefined;
  for (const dial of dials) {
    const controller = new AbortController();
    const expired = new Promise<undefined>(resolve =>
      controller.signal.addEventListener('abort', () => resolve(undefined), { once: true }),
    );
    const cancel = ports.clock.after(milliseconds(LINK_ATTEMPT_DEADLINE_MS), () => controller.abort(EXPIRED));
    let client: SessionClient | undefined;
    try {
      const carrier = await Promise.race([dial.dial(controller.signal), expired]);
      if (carrier === undefined) {
        missed.push(dial.why?.() ?? `${dial.carrier}: it could not be reached`);
        continue;
      }
      client = new SessionClient({ crypto: ports.crypto, daemonId, carrier });
      const shook = await Promise.race([client.handshake(), expired]);
      if (shook?.ok !== true) {
        unproven ??= shook?.reason ?? 'it did not answer in time';
        continue;
      }
      const answered: Redeemed | undefined = await Promise.race([redeemHostCode(client, key, { code, name }), expired]);
      if (answered === undefined) return { refused: 'The daemon did not answer the code in time. Mint a new one.' };
      if (!answered.ok) return { refused: answered.reason };
      return { key: await key.paired(answered.hostId) };
    } finally {
      cancel();
      client?.close(1000, 'pairing ended');
    }
  }
  if (unproven !== undefined)
    return { refused: `The daemon did not prove it holds the fingerprint you gave: ${unproven}` };
  return { refused: `The daemon could not be reached. ${missed.join('; ')}` };
}
