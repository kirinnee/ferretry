import { createInterface } from 'node:readline/promises';
import type { TerminalIo } from '@ferretry/kernel/manifest';

/**
 * One write to STDOUT. A reader that has already gone (`fy --help | head`) is the reader's decision, not a failure of the
 * command, so a broken pipe is dropped: the command carries on to its own exit code and prints no stack. Anything else
 * still throws. The `error` listener covers a write the stream only fails later, which would otherwise be an uncaught
 * exception. Only stdout is guarded: stderr is where a command says it FAILED, and a failure that cannot be reported must
 * stay a failure (`fy daemon logs` with no log and a closed stderr exits 1, not 0).
 */
function writeOut(text: string): void {
  if (process.stdout.listenerCount('error') === 0) process.stdout.on('error', ignoreBrokenPipe);
  const done = settled();
  try {
    process.stdout.write(text, done);
  } catch (error: unknown) {
    done();
    ignoreBrokenPipe(error);
  }
}

/**
 * Writes through this port that the stream has not finished yet. Bun answers an empty write at once, before a big write ahead
 * of it, and `writableLength` reads 0 as well, so the only proof that a write is done is the callback of that write.
 */
let open = 0;
let listeners: Array<() => void> = [];

/** The callback for one write: counts it as open until the stream says it is done or failed (once, whichever comes first). */
function settled(): () => void {
  open += 1;
  let counted = false;
  return () => {
    if (counted) return;
    counted = true;
    open -= 1;
    if (open > 0) return;
    const waiting = listeners;
    listeners = [];
    for (const wake of waiting) wake();
  };
}

/** Resolves once every write made through {@link ConsoleIo} is done, or after `limitMs` (a reader that never reads). */
export async function whenWritten(limitMs: number): Promise<void> {
  if (open === 0) return;
  await Promise.race([new Promise<void>(resolve => listeners.push(resolve)), Bun.sleep(limitMs)]);
}

function ignoreBrokenPipe(error: unknown): void {
  if ((error as NodeJS.ErrnoException).code !== 'EPIPE') throw error;
}

/** The terminal port: stdout is a command's answer, stderr is everything else. No colour: scripts and agents read it too. */
export class ConsoleIo implements TerminalIo {
  out(text: string): void {
    writeOut(text);
  }

  err(text: string): void {
    const done = settled();
    try {
      process.stderr.write(text, done);
    } catch (error: unknown) {
      done();
      throw error;
    }
  }

  get stdinIsTty(): boolean {
    return Boolean(process.stdin.isTTY);
  }

  get stdoutIsTty(): boolean {
    return Boolean(process.stdout.isTTY);
  }

  get isTty(): boolean {
    return Boolean(process.stdin.isTTY && process.stdout.isTTY);
  }

  /**
   * One question on stderr (stdout stays the command's answer), answered on stdin. Only when stdin AND stdout are a
   * terminal; a script gets none, so a verb that needs an answer refuses instead of waiting. The answer echoes: this
   * is never the way to take a password or a secret.
   */
  get ask(): ((message: string) => Promise<string>) | undefined {
    if (!this.isTty) return undefined;
    return async message => {
      const terminal = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await terminal.question(`${message} `);
      } finally {
        terminal.close();
      }
    };
  }
}
