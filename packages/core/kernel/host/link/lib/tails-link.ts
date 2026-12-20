/**
 * `fyd tails link <code> --url <daemon address> --fingerprint <daemon id>`: THE TAIL HOST ON A MACHINE THAT IS NOT THE DAEMON'S (FT-7b part 3,
 * docs/pairing.md "Pairing a host"). The owner mints a code with `fy pair --host`; this machine makes its own key (a `0600` file in
 * a `0700` folder under its own home), presents the code and the key's PUBLIC half to the daemon at the pinned address, keeps the id the
 * daemon answers, and then runs THE SAME Tail host program `fyd tails` runs under a daemon, with its bus on a link to that daemon.
 * With no code, a host that paired before links again from what it kept (`link.json` and the key).
 *
 * Nothing here reaches the network, the disk or a timer: the composition (`adapters/tails-link-real.ts`) supplies them, so a suite
 * runs the whole command against a daemon built beside it.
 *
 * GAP: it takes the address and fingerprint as two flags, not a pairing link: reading a link's fragment is the pairing
 * grammar's, which lives in Access (a plugin the kernel does not import). `fy pair --host` prints the command with both.
 */
import { z } from 'zod';
import type { BuildHash, HostedProgramFactory, ProcessEpoch, ProcessIdentity } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import { CHILD_EXIT } from '../../hosted/lib/child.ts';
import { runLinkedChild } from '../../hosted/lib/linked-child.ts';
import { TAILS } from '../../hosted/lib/kinds.ts';
import { SessionClient, type ClientCarrier } from '../../session/client/lib/client.ts';
import type { SessionCrypto } from '../../session/wire/index.ts';
import { HostLink } from './host-link.ts';
import type { HostKeySigner } from './open-link.ts';
import { redeemHostCode, type HostKeyPair } from './redeem.ts';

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
  readonly crypto: SessionCrypto;
  readonly clock: Clock;
  readonly say: (line: string) => void;
  readonly programs: readonly HostedProgramFactory[];
  readonly halves: readonly TailImplementation[];
  /** The build this host runs: the daemon refuses any other (`host-build-mismatch`). */
  readonly build: BuildHash;
  /** Resolves when the operator asks the host to stop; asked for once, when the host is about to run. */
  readonly stopped: () => Promise<void>;
}

const Saved = z.strictObject({ url: z.string().min(1), daemonId: z.string().min(1) });

/** The folder under the home that holds the host's key and `link.json`. */
export const tailsLinkFolder = (home: string): string => `${home}/state/tails-link`;
/** Where the linked host keeps its tail log: a folder of the LINK, never `state/tails`, which this machine's own daemon's Tail host holds. */
export const tailsStateFolder = (home: string): string => `${tailsLinkFolder(home)}/tails`;

const USAGE =
  'Usage: fyd tails link <code> --url <daemon address> --fingerprint <daemon id> [--name <this machine>]\n' +
  '       fyd tails link          (a host that already paired links again)';

interface Asked {
  readonly code: string | undefined;
  readonly url: string | undefined;
  readonly fingerprint: string | undefined;
  readonly name: string | undefined;
}

/** The words after `tails link`, or the sentence that says what is wrong. */
export function readLinkArguments(args: readonly string[]): Asked | { readonly refused: string } {
  let code: string | undefined;
  const flags: Record<'url' | 'fingerprint' | 'name', string | undefined> = {
    url: undefined,
    fingerprint: undefined,
    name: undefined,
  };
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] as string;
    if (word === '--url' || word === '--fingerprint' || word === '--name') {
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
  let url = asked.url ?? saved?.url;
  let daemonId = asked.fingerprint ?? saved?.daemonId;
  if (asked.code !== undefined) {
    if (url === undefined || daemonId === undefined) {
      ports.say(`Pairing needs the daemon's address and fingerprint.\n${USAGE}`);
      return CHILD_EXIT.notStarted;
    }
    const redeemed = await redeem(ports, url, daemonId, key, asked.code, asked.name ?? ports.machineName);
    if ('refused' in redeemed) {
      ports.say(redeemed.refused);
      return CHILD_EXIT.notStarted;
    }
    key = redeemed.key;
    await ports.files.write(savedPath, JSON.stringify({ url, daemonId }));
    ports.say('Paired. This machine is now a linked host of that daemon.');
  } else if (key.hostId === undefined || url === undefined || daemonId === undefined) {
    ports.say(`This machine is not paired with a daemon yet.\n${USAGE}`);
    return CHILD_EXIT.notStarted;
  }
  url = url as string;
  daemonId = daemonId as string;
  const hostId = key.hostId as string;
  const stateFolder = tailsStateFolder(ports.home);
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
  return await runLinkedChild({
    program,
    identity,
    build: ports.build,
    halves: ports.halves,
    environment: { STATE: stateFolder, ROOTS: JSON.stringify(ports.transcriptRoots) },
    clock: ports.clock,
    say: line => ports.say(`tails link: ${line}`),
    stopped: ports.stopped(),
    runner: onConnected => {
      // Said once per reason: a daemon that is away, or refuses, is asked again for as long as it takes.
      let said: string | undefined;
      const walking = new HostLink({
        crypto: ports.crypto,
        clock: ports.clock,
        daemonId: daemonId,
        signer,
        dials: [
          {
            carrier: 'direct',
            dial: signal => ports.dial(url as string, daemonId as string, signal),
          },
        ],
        onConnected: transport => onConnected(transport),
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
          ports.say('linked to the daemon (direct)');
        },
      };
    },
  });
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

/** Presents the code and the key's public half over the direct carrier, and keeps the id the daemon answered. */
async function redeem(
  ports: TailsLinkPorts,
  url: string,
  daemonId: string,
  key: TailsLinkKey,
  code: string,
  name: string,
): Promise<{ readonly key: TailsLinkKey } | { readonly refused: string }> {
  const carrier = await ports.dial(url, daemonId);
  if (carrier === undefined) return { refused: `The daemon at ${url} could not be reached.` };
  const client = new SessionClient({ crypto: ports.crypto, daemonId, carrier });
  const shook = await client.handshake();
  if (!shook.ok) {
    client.close(1000, 'pairing did not start');
    return { refused: `The daemon at ${url} did not prove it holds the fingerprint you gave: ${shook.reason}` };
  }
  const answered = await redeemHostCode(client, key, { code, name });
  if (!answered.ok) return { refused: answered.reason };
  return { key: await key.paired(answered.hostId) };
}
