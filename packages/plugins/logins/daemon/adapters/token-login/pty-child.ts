/**
 * Launching `claude setup-token` on a private pty, through the kernel's spawn port.
 *
 * ## Why a pty at all (M, claude-code 2.1.327)
 *
 * With piped stdio, or stdin on `/dev/null`, `claude setup-token` prints one newline and then waits: nothing for ten
 * seconds, then it was killed. It draws an Ink screen and needs a terminal. The kernel's spawn port has no pty option,
 * so the program started is `script`, which owns a pty and runs the command on it; its stdout is the pty's output
 * (stdout and stderr merged) and its stdin is the pty's input. It is NEVER a Terminals pane: no pane id, no scrollback,
 * nothing a terminal reader could attach to.
 *
 * Linux only (util-linux `script`, **measured**): `script -qefc '<command>' /dev/null` — `-q` quiet, `-e` return the
 * child's exit code, `-f` flush after each write. BSD `script` (macOS) takes `script -q /dev/null sh -c '<command>'`
 * (read, NOT measured and NOT built: a kernel port gives no platform to choose by, and the launch half of this feature
 * needs `/proc` anyway), so there the command fails at once and the person is told in words (`no_link`).
 *
 * The command first sets the pty wide (`stty cols 300`) so the token is not wrapped, then `exec`s `claude`.
 * The names are resolved by the spawn port exactly as the harness sign-in's are; nothing here searches a path.
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { TokenChild, TokenChildHandlers } from '../../lib/token-login/service.ts';

const SETUP_COMMAND = 'stty cols 300 rows 50 2>/dev/null; exec claude setup-token';

/** The argv for util-linux `script`. */
export const PTY_ARGV: readonly string[] = ['-qefc', SETUP_COMMAND, '/dev/null'];

async function pump(stream: ReadableStream<Uint8Array> | undefined, onChunk: (chunk: Uint8Array) => void) {
  if (stream === undefined) return;
  for await (const chunk of stream) onChunk(chunk);
}

export function spawnSetupToken(spawn: SpawnPort) {
  return (handlers: TokenChildHandlers): TokenChild => {
    const child = spawn.start('script', [...PTY_ARGV], { env: { TERM: 'xterm-256color' } });
    let stopped = false;
    const drained = Promise.all([
      pump(child.stdout, handlers.output).catch(() => undefined),
      // The wrapper's own stderr is counted and dropped.
      pump(child.stderr, chunk => handlers.stderr(chunk.length)).catch(() => undefined),
    ]);
    const exited = child.exited.then(async code => {
      stopped = true;
      await drained;
      return code ?? 1;
    });
    return {
      write: value => {
        if (stopped) return false;
        try {
          child.write(value);
          return true;
        } catch {
          return false;
        }
      },
      kill: () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // already gone
        }
      },
      exited,
    };
  };
}
