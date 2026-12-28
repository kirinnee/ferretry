import { systemClock } from '../adapters/clock.ts';
import { bunWorkers } from '../adapters/process.ts';
import { PLUGIN_CHILD_FLAG, runPluginChild } from '../plugin-child.ts';
import { stdioLink } from '../../bus/index.ts';
import type { GeneratedHosted } from '../generated-registry.ts';
import { readingPorts } from './adapters/reading.ts';
import { runHostedChild } from './lib/child.ts';
import { runRealTailsConsent } from '../link/adapters/tails-consent-real.ts';
import { runRealTailsLink } from '../link/adapters/tails-link-real.ts';
import { CONSENT_WORDS } from '../link/lib/tails-consent.ts';
import { hostedKindForWord } from './lib/kinds.ts';
import { HOSTED_ENVIRONMENT } from './lib/launch.ts';
import { programEnvironment, programFor } from './lib/program.ts';
import { decodePlaces, READING_NAME } from './lib/reading.ts';

/**
 * `fyd tails` and `fyd work`: THE DAEMON'S OWN EXECUTABLE, RUN AS A HOSTED PROCESS. The daemon starts it (in a slice, on
 * Linux) with its stdin and stdout as the bus and one environment variable for its identity; it is answered BEFORE
 * anything with a side effect (no home, no lock, no port, no configuration, no secret), like `--plugin-child`: it is a
 * program the daemon runs, not a second daemon. Only called for a word `isChildWord` said yes to.
 */
async function runHostedWord(word: string | undefined): Promise<number> {
  // A LITERAL path, like the one `fyd` boots from: the compiled binary bundles only an import it can read. Only a hosted word gets here.
  const registry = (await import('../../src/generated/hosted.ts')) as unknown as GeneratedHosted;
  const program = programFor(registry.hostedPrograms, word);
  const { [READING_NAME]: named, ...environment } = programEnvironment(process.env);
  const places = decodePlaces(named);
  const code = await runHostedChild({
    ...(program === undefined ? {} : { program }),
    ...(places === undefined ? {} : { reading: readingPorts(places, process.env) }),
    halves: registry.tailHalves,
    environment,
    workers: bunWorkers(),
    identity: process.env[HOSTED_ENVIRONMENT],
    link: stdioLink(process.stdin, process.stdout),
    clock: systemClock(),
    say: line => process.stderr.write(`fyd ${word}: ${line}\n`),
  });
  // The pipes and timers a bus left behind must not keep a process alive that has said it is done.
  process.exit(code);
}

/** `fyd tails link …`: the Tail host run on its own machine, linked to a daemon elsewhere (not one the daemon launched). */
const isLinkWord = (argv: readonly string[]): boolean => argv[2] === 'tails' && argv[3] === 'link';

/** `fyd tails allow | deny | allowed`: what the owner of a linked machine types there to say what a daemon may do. */
const isConsentWord = (argv: readonly string[]): boolean => argv[2] === 'tails' && CONSENT_WORDS.has(argv[3] ?? '');

/**
 * Is this command line a program the daemon runs rather than a daemon: a plugin's child (`--plugin-child`) or a hosted
 * process (`tails`, `work`)? `argv` is the whole command line. Any other word means `fyd` goes on to be a daemon.
 */
export function isChildWord(argv: readonly string[]): boolean {
  return argv[2] === PLUGIN_CHILD_FLAG || hostedKindForWord(argv[2]) !== undefined;
}

/** Runs what `isChildWord` accepted: the plugin's child, or the hosted process. */
export async function runChildWord(argv: readonly string[]): Promise<number> {
  if (isLinkWord(argv)) {
    // A literal path, as above: this host runs the program on its own, so it needs the generated registry too.
    const registry = (await import('../../src/generated/hosted.ts')) as unknown as GeneratedHosted;
    return await runRealTailsLink(argv.slice(4), registry);
  }
  if (isConsentWord(argv)) {
    const registry = (await import('../../src/generated/hosted.ts')) as unknown as GeneratedHosted;
    return await runRealTailsConsent(argv.slice(3), registry);
  }
  if (argv[2] === PLUGIN_CHILD_FLAG) return await runPluginChild(argv.slice(3));
  return await runHostedWord(argv[2]);
}
