/**
 * `fy acp` for a ferret, without the command registry: the Ferretry harness's agent (an ACP agent over stdio), started by the
 * daemon's ACP runner with `FY_AGENT_MODE` and `FY_AGENT_HOME`. Nothing else of the CLI is loaded.
 *
 * It holds no owner authority and is never given any. It refuses `FY_TOKEN` (the owner's credential) and `--as-owner`, takes any
 * word after `acp` for an error, and reads the ferret's own `fys_` credential (`FY_SESSION_TOKEN`, or its documented alias) only
 * as the bearer the key-renewal call presents: it keeps it in memory and passes it nowhere else. A ferret without one still runs.
 * The route that sends an invocation here is `src/lib/entry/route.ts`.
 */
import { writeSync } from 'node:fs';
import pkg from '../package.json' with { type: 'json' };
import { ConsoleIo } from '../src/adapters/terminal/console-io.ts';
import { paneCredential } from '../src/lib/credential.ts';
import { acpInvocation } from '../src/lib/entry/route.ts';
import { EXIT, reportFailure, ShellError } from '../src/lib/errors.ts';

/** The runner's lines: standard input cut at each newline (a last line without one is still a line). */
async function* linesOf(input: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of input) {
    held += decoder.decode(chunk, { stream: true });
    for (let feed = held.indexOf('\n'); feed >= 0; feed = held.indexOf('\n')) {
      yield held.slice(0, feed);
      held = held.slice(feed + 1);
    }
  }
  if (held.trim() !== '') yield held;
}

/** One frame to the runner on standard output, newline-ended, written synchronously so nothing is lost if the process is ended at once. */
function writeOut(line: string): void {
  const bytes = Buffer.from(`${line}\n`, 'utf8');
  let written = 0;
  while (written < bytes.length) {
    try {
      written += writeSync(1, bytes, written);
    } catch (error) {
      // A full pipe: wait for the runner to read. Anything else (it closed its end) ends the write.
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') return;
    }
  }
}

/** Runs `fy acp`; `argv` is `process.argv`. Returns the exit code. */
export async function execute(argv: readonly string[]): Promise<number> {
  const io = new ConsoleIo();
  const binary = Object.keys(pkg.bin)[0] ?? pkg.name;
  try {
    const environment = process.env;
    const invocation = acpInvocation(argv.slice(2));
    if (invocation === undefined) throw new Error('this entry runs `acp` only');
    if (invocation.asOwner)
      throw new ShellError(
        `${binary}: \`acp\` acts only as the ferret it runs for; --as-owner is refused. Nothing was started.`,
        EXIT.usage,
      );
    if (invocation.rest.length > 0)
      throw new ShellError(
        `${binary}: \`acp\` takes no arguments; see \`${binary} acp --help\`. Nothing was started.`,
        EXIT.usage,
      );
    if ((environment.FY_TOKEN?.trim() ?? '') !== '')
      throw new ShellError(
        `${binary}: \`acp\` never runs with the owner's credential (FY_TOKEN is set). It acts only as the ferret it serves. Nothing was started.`,
        EXIT.usage,
      );
    const { parseAgentEnv } = await import('@ferretry/plugin-ferretry-harness/contract');
    const launch = parseAgentEnv(environment);
    if (!launch.ok)
      throw new ShellError(`${binary}: \`acp\` cannot start: ${launch.reason}. Nothing was started.`, EXIT.usage);
    const { runAcpAgent } = await import('@ferretry/plugin-ferretry-harness/agent');
    return await runAcpAgent(
      {
        lines: linesOf(Bun.stdin.stream()),
        write: writeOut,
        log: text => void process.stderr.write(`${text}\n`),
      },
      launch.env,
      { credential: paneCredential(environment) },
    );
  } catch (error) {
    return reportFailure(error, io, binary);
  }
}
