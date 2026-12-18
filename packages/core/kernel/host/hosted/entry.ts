import { systemClock } from '../adapters/clock.ts';
import { stdioLink } from '../../bus/index.ts';
import { runHostedChild } from './lib/child.ts';
import { hostedKindForWord } from './lib/kinds.ts';
import { HOSTED_ENVIRONMENT } from './lib/launch.ts';

/**
 * `fyd tails` and `fyd work`: THE DAEMON'S OWN EXECUTABLE, RUN AS A HOSTED PROCESS. The daemon starts it (in a slice, on
 * Linux) with its stdin and stdout as the bus and one environment variable for its identity; it is answered BEFORE
 * anything with a side effect (no home, no lock, no port, no configuration, no secret), like `--plugin-child`: it is a
 * program the daemon runs, not a second daemon. Returns `undefined` for any other word, so `fyd` goes on to be a daemon.
 */
export async function runHostedWord(word: string | undefined): Promise<number | undefined> {
  if (hostedKindForWord(word) === undefined) return undefined;
  const code = await runHostedChild({
    identity: process.env[HOSTED_ENVIRONMENT],
    link: stdioLink(process.stdin, process.stdout),
    clock: systemClock(),
    say: line => process.stderr.write(`fyd ${word}: ${line}\n`),
  });
  // The pipes and timers a bus left behind must not keep a process alive that has said it is done.
  process.exit(code);
}
