/**
 * A fresh `fy mcp serve` as a child of this one, for the hand-over (`packages/plugins/mcp/cli/lib/serve/hand-over.ts`
 * owns the protocol and the shape this returns, which the shell cannot import and so spells again): started by the name the
 * harness used (so the pane's PATH answers with the new install), with this process's own environment (the credential
 * travels only there, never in a word of the command line, and nothing here prints it). It ends when its input closes,
 * and when this process is told to end.
 */
import { SUCCESSOR_ENV } from '../../lib/tools-hand-over.ts';

/** What the hand-over needs of the child (see `SuccessorProcess` in the mcp plugin). */
interface StartedSuccessor {
  write(line: string): void;
  closeInput(): void;
  onLine(listener: (line: string) => void): void;
  onNote(listener: (line: string) => void): void;
  readonly exited: Promise<number>;
  kill(): void;
}

/**
 * Calls `each` with every complete line of `stream`. Resolves when the stream ends. The unterminated rest of a stream is
 * passed on only when `keepRest` (the error channel's last words); on standard output it is a protocol line that was cut
 * (a process killed while it wrote), and a cut line is never handed to a harness: the request it answered is answered
 * by the outer process as one that may have run.
 */
async function lines(
  stream: ReadableStream<Uint8Array>,
  each: (line: string) => void,
  keepRest: boolean,
): Promise<void> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of stream) {
    held += decoder.decode(chunk, { stream: true });
    for (;;) {
      const newline = held.indexOf('\n');
      if (newline === -1) break;
      each(held.slice(0, newline));
      held = held.slice(newline + 1);
    }
  }
  held += decoder.decode();
  if (keepRest && held !== '') each(held);
}

interface SuccessorOptions {
  /** The command word the harness used for this process, or the binary's own name; found on `environment.PATH` unless it names a path. */
  readonly command: string;
  /** The words after `mcp serve`. */
  readonly rest: readonly string[];
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/** Starts the child. Throws when the command is not found: that is a failed hand-over, said plainly. */
export function startSuccessor({ command, rest, environment }: SuccessorOptions): StartedSuccessor {
  const found = command.includes('/') ? command : Bun.which(command, { PATH: environment.PATH ?? '' });
  if (found === null) throw new Error(`\`${command}\` is not on this pane's PATH`);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) if (value !== undefined) env[name] = value;
  env[SUCCESSOR_ENV] = '1';
  const child = Bun.spawn([found, 'mcp', 'serve', ...rest], {
    env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out: ((line: string) => void)[] = [];
  const notes: ((line: string) => void)[] = [];
  const read = Promise.all([
    lines(
      child.stdout,
      line => {
        for (const listener of out) listener(line);
      },
      false,
    ),
    lines(
      child.stderr,
      line => {
        for (const listener of notes) listener(line);
      },
      true,
    ),
  ]);
  // A signal to this process ends the child with it: no orphan stays. (A handler replaces the default end, so this ends too.)
  const onTerm = (): void => {
    child.kill('SIGTERM');
    process.exit(143);
  };
  const onInterrupt = (): void => {
    child.kill('SIGTERM');
    process.exit(130);
  };
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInterrupt);
  const exited = (async () => {
    const code = await child.exited;
    await read.catch(() => undefined);
    process.removeListener('SIGTERM', onTerm);
    process.removeListener('SIGINT', onInterrupt);
    return code;
  })();
  return {
    write: line => {
      // A throw, or a promise that rejects under backpressure (the child ended mid-line), must not end this process: the
      // child's end is reported through `exited`, and what it held is answered then.
      const send = async (): Promise<void> => {
        // Both are asked now, in this order; either may be a promise, and both are waited for so neither rejects unheard.
        await Promise.all([child.stdin.write(`${line}\n`), child.stdin.flush()]);
      };
      void send().catch(() => undefined);
    },
    closeInput: () => {
      void Promise.resolve(child.stdin.end()).catch(() => undefined);
    },
    onLine: listener => void out.push(listener),
    onNote: listener => void notes.push(listener),
    exited,
    kill: () => {
      child.kill('SIGTERM');
      // One that does not end when asked is ended, so close() never waits on it for good.
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    },
  };
}
