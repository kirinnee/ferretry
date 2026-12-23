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

/** Calls `each` with every complete line of `stream`, then the last unterminated one. Resolves when the stream ends. */
async function lines(stream: ReadableStream<Uint8Array>, each: (line: string) => void): Promise<void> {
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
  if (held !== '') each(held);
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
    lines(child.stdout, line => {
      for (const listener of out) listener(line);
    }),
    lines(child.stderr, line => {
      for (const listener of notes) listener(line);
    }),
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
      try {
        child.stdin.write(`${line}\n`);
        void Promise.resolve(child.stdin.flush()).catch(() => undefined);
      } catch {
        // it already ended: its end is reported through `exited`, and what it held is answered then
      }
    },
    closeInput: () => {
      void Promise.resolve(child.stdin.end()).catch(() => undefined);
    },
    onLine: listener => void out.push(listener),
    onNote: listener => void notes.push(listener),
    exited,
    kill: () => child.kill('SIGTERM'),
  };
}
