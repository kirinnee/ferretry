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
 * `claude` is the program the caller located (the rule its starts use), quoted into the command; nothing here searches a path.
 *
 * ## A throwaway config dir (security review 1, L2)
 *
 * `setup-token` runs with `CLAUDE_CONFIG_DIR` set to a FRESH empty directory made for this one flow (mode 0700, a dot-named folder
 * of Logins' own `credentials` root, so no login id can be it) and removed when the flow ends (the child exits, is killed, or fails to start). Whether a real sign-in
 * writes anything into its config dir is not measured (G); this way it can never be the owner's own `~/.claude`, and
 * whatever it writes is gone with the flow.
 */
import type { RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import type { TokenChild, TokenChildHandlers } from '../../lib/token-login/service.ts';

/** One shell word: a plain name or path as it is, anything else in single quotes. */
const shellWord = (value: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

/** The argv for util-linux `script`, running `program` (`claude`, or the path it was located at). */
export const ptyArgv = (program: string): readonly string[] => [
  '-qefc',
  `stty cols 300 rows 50 2>/dev/null; exec ${shellWord(program)} setup-token`,
  '/dev/null',
];

async function pump(stream: ReadableStream<Uint8Array> | undefined, onChunk: (chunk: Uint8Array) => void) {
  if (stream === undefined) return;
  for await (const chunk of stream) onChunk(chunk);
}

/** The calls the throwaway config dir needs on Logins' `credentials` root (`kernel.roots.root('credentials')`). */
export type ConfigDirRoot = Pick<RootHandle, 'resolve' | 'ensurePrivateDirectory' | 'remove'>;

export function spawnSetupToken(spawn: SpawnPort, root: ConfigDirRoot) {
  return (handlers: TokenChildHandlers, program = 'claude'): TokenChild => {
    // The config dir is made through the kernel's root: the child starts when it exists, and a
    // write or kill that comes before then is held (a write is refused; a kill is applied the moment the child exists).
    let child: ReturnType<SpawnPort['start']> | undefined;
    let stopped = false;
    let killRequested = false;
    const killChild = () => {
      try {
        child?.kill('SIGTERM');
      } catch {
        // already gone
      }
    };
    const exited = (async (): Promise<number> => {
      const made = root.resolve(`.setup-token-${crypto.randomUUID()}`);
      if (!made.ok) {
        stopped = true;
        return 1;
      }
      const configDir = made.value;
      const removeConfigDir = () =>
        Promise.resolve(root.remove(configDir)).then(
          () => undefined,
          () => undefined,
        );
      try {
        await root.ensurePrivateDirectory(configDir);
        child = spawn.start('script', [...ptyArgv(program)], {
          env: { TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: configDir },
        });
      } catch {
        stopped = true;
        await removeConfigDir();
        return 1;
      }
      if (killRequested) killChild();
      const started = child;
      const drained = Promise.all([
        pump(started.stdout, handlers.output).catch(() => undefined),
        // The wrapper's own stderr is counted and dropped.
        pump(started.stderr, chunk => handlers.stderr(chunk.length)).catch(() => undefined),
      ]);
      const code = await started.exited;
      stopped = true;
      await drained;
      await removeConfigDir();
      return code ?? 1;
    })();
    return {
      write: value => {
        if (stopped || child === undefined) return false;
        try {
          child.write(value);
          return true;
        } catch {
          return false;
        }
      },
      kill: () => {
        killRequested = true;
        killChild();
      },
      exited,
    };
  };
}
