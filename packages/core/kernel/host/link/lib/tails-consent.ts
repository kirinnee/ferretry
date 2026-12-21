/**
 * `fyd tails allow | deny | allowed` (FT-24 part b): the words a linked machine's owner types to say what a daemon may do
 * there, and what they are told back. The rules are `consent.ts`'s.
 */
import type { LinkHostLogin } from '../../../contract/host-link.ts';
import { CHILD_EXIT } from '../../hosted/lib/child.ts';
import {
  allowFolder,
  type ConsentPlaces,
  type ConsentStore,
  denyFolder,
  otherDaemon,
  readAllowed,
  stillThere,
} from './consent.ts';

export interface TailsConsentPorts {
  /** The words after `fyd tails`. */
  readonly args: readonly string[];
  /** Who a ferret started here would run as. */
  readonly user: string;
  /** The daemon this machine is paired with, when it is paired: what is allowed is allowed to that one. */
  readonly daemon: () => Promise<string | undefined>;
  readonly store: ConsentStore;
  readonly places: ConsentPlaces;
  readonly logins: () => Promise<readonly LinkHostLogin[]>;
  readonly say: (line: string) => void;
}

const USAGE =
  'Usage: fyd tails allow <folder> --harness claude-code [--auto] [--name <name>]\n' +
  '       fyd tails deny <folder or name> [--stop]\n' +
  '       fyd tails allowed';

interface Words {
  readonly plain: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  /** Whether the command's one bare flag was typed. */
  readonly given: boolean;
}

function readWords(args: readonly string[], valued: readonly string[], bare?: string): Words | undefined {
  const plain: string[] = [];
  const flags = new Map<string, string>();
  let given = false;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] as string;
    if (word === bare) given = true;
    else if (valued.includes(word)) {
      const value = args[at + 1];
      if (value === undefined || value.startsWith('--')) return undefined;
      flags.set(word, value);
      at += 1;
    } else if (word.startsWith('-')) return undefined;
    else plain.push(word);
  }
  return { plain, flags, given };
}

async function allow(ports: TailsConsentPorts, args: readonly string[]): Promise<number> {
  const words = readWords(args, ['--harness', '--name'], '--auto');
  const folder = words?.plain[0];
  const harness = words?.flags.get('--harness');
  if (words === undefined || words.plain.length !== 1 || folder === undefined || harness === undefined) {
    ports.say(USAGE);
    return CHILD_EXIT.notStarted;
  }
  const daemonId = await ports.daemon();
  const done = await allowFolder(ports.store, ports.places, daemonId, {
    folder,
    harness,
    auto: words.given,
    name: words.flags.get('--name'),
  });
  if ('refused' in done) {
    ports.say(done.refused);
    return CHILD_EXIT.notStarted;
  }
  const { name, path, auto } = done.allowed;
  if (done.replaced !== undefined)
    ports.say(`The folders allowed to the daemon paired before (${done.replaced}) are no longer kept.`);
  ports.say(`Allowed ${path} as "${name}" for ${harness}. Unattended (auto) ferrets: ${auto ? 'yes' : 'no'}.`);
  ports.say(
    `This lets daemon ${daemonId} run code here as the user "${ports.user}". The folder is where an agent starts, not a sandbox: use a separate OS user for the host if that is too much.`,
  );
  ports.say(
    "A ferret here gets none of the daemon's skills, MCP servers, secrets or lessons, and has no `fy` command yet.",
  );
  ports.say('At most 8 ferrets run here; this version does not limit their memory or CPU.');
  ports.say(
    'Starting ferrets on a linked machine is not built yet: this records your consent. Take it back with fyd tails deny.',
  );
  return 0;
}

async function deny(ports: TailsConsentPorts, args: readonly string[]): Promise<number> {
  const words = readWords(args, [], '--stop');
  const which = words?.plain[0];
  if (words === undefined || words.plain.length !== 1 || which === undefined) {
    ports.say(USAGE);
    return CHILD_EXIT.notStarted;
  }
  const done = await denyFolder(ports.store, ports.places, await ports.daemon(), which, words.given);
  if ('refused' in done) {
    ports.say(done.refused);
    return CHILD_EXIT.notStarted;
  }
  if (done.denied !== undefined)
    ports.say(`Removed "${done.denied.name}" (${done.denied.path}). The daemon may no longer start a ferret there.`);
  ports.say(
    words.given
      ? `Ferrets running in "${done.name}" are stopped by the linked host within a second, or when it next starts.`
      : 'Ferrets already running there keep running: add --stop to end them.',
  );
  return 0;
}

async function allowed(ports: TailsConsentPorts, args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    ports.say(USAGE);
    return CHILD_EXIT.notStarted;
  }
  const daemonId = await ports.daemon();
  const read = await readAllowed(ports.store, daemonId);
  if ('refused' in read) {
    ports.say(read.refused);
    return CHILD_EXIT.notStarted;
  }
  ports.say(daemonId === undefined ? 'This machine is not paired with a daemon.' : `Paired with daemon ${daemonId}.`);
  if (read.other !== undefined) ports.say(otherDaemon(read.other));
  if (read.folders.length === 0) ports.say('Nothing is allowed on this machine, so the daemon can start nothing here.');
  for (const folder of read.folders) {
    const gone = (await stillThere(ports.places, folder)) ? '' : '  (moved, replaced or gone: allow it again)';
    ports.say(
      `${folder.name}  ${folder.path}  ${folder.harness.join(', ')}  auto: ${folder.auto ? 'yes' : 'no'}${gone}`,
    );
  }
  for (const login of await ports.logins())
    ports.say(`${login.harness} login "${login.name}": ${login.signedIn ? 'signed in' : 'not signed in'}`);
  return 0;
}

/** The words this command answers to. */
export const CONSENT_WORDS: ReadonlyMap<
  string,
  (ports: TailsConsentPorts, args: readonly string[]) => Promise<number>
> = new Map([
  ['allow', allow],
  ['deny', deny],
  ['allowed', allowed],
]);

/** Runs the command; the exit code is the process's. */
export async function runTailsConsent(ports: TailsConsentPorts): Promise<number> {
  const [word, ...rest] = ports.args;
  const run = CONSENT_WORDS.get(word ?? '');
  if (run === undefined) {
    ports.say(USAGE);
    return CHILD_EXIT.notStarted;
  }
  return await run(ports, rest);
}
