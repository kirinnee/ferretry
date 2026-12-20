/**
 * `fy --version` without the command registry: this binary's own version, and nothing else of the CLI loaded. Asked by
 * every script and status line that checks which `fy` it has, so it costs what printing a line costs. The route that
 * sends an invocation here, and why it answers exactly what the full router would, is `src/lib/entry/route.ts`.
 */
import pkg from '../package.json' with { type: 'json' };
import { ConsoleIo } from '../src/adapters/terminal/console-io.ts';
import { EXIT } from '../src/lib/errors.ts';
import { assertSemver } from '../src/lib/version.ts';

/** Prints the version; `argv` is `process.argv` (the route has already read it). Returns the exit code. */
export async function execute(_argv: readonly string[]): Promise<number> {
  // The same port the router answers through: a reader that has gone (`fy --version | true`) is not a failure.
  new ConsoleIo().out(`${assertSemver(pkg.version)}\n`);
  return EXIT.ok;
}
