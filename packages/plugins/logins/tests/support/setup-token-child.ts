/**
 * What the `claude setup-token` integration tests share: the one `claude` stand-in (it behaves like the real one measured
 * on this box: nothing without a TTY, the sign-in link as a wrapped OSC-8 hyperlink, one line read, then the token the way
 * Ink prints it) and a process host that starts the REAL util-linux `script` with that stand-in first on its PATH.
 * No real harness, account or network is touched.
 */
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildHandle, SpawnOptions } from '@ferretry/kernel/contract';

export const SETUP_TOKEN = `sk-ant-oat01-${'Zq9_x-7Fake'.repeat(9)}`;

/** The pty launch needs util-linux `script`: Linux only, as the adapter itself. */
export const hasLinuxScript = Bun.which('script') !== null && process.platform === 'linux';

/** Writes the `claude` stand-in into `dir`. A `read` of an empty line ends it with 2; the token follows any other line. */
export async function writeFakeSetupTokenClaude(dir: string): Promise<void> {
  await writeFile(
    join(dir, 'claude'),
    [
      '#!/bin/sh',
      '[ -t 0 ] || { sleep 30; exit 1; }',
      `printf "%s" "$CLAUDE_CONFIG_DIR" > '${dir}/cfg.txt'`,
      'printf "\\033]8;id=1;https://claude.com/cai/oauth/authorize?code=true&state=zz\\007\\033[38;5;246mhttps://claude.com/cai/oau\\033[39m\\033]8;;\\007\\r\\r\\n"',
      'printf "\\033[2GPaste\\033[8Gcode\\033[13Ghere\\r\\r\\n"',
      'read code',
      '[ -n "$code" ] || exit 2',
      `printf "\\033[2GYour\\033[7GOAuth\\033[13Gtoken:\\r\\r\\n\\r\\r\\n${SETUP_TOKEN}\\r\\r\\n\\r\\r\\n\\033[2GStore\\033[8Gthis.\\r\\r\\n"`,
      'sleep 5',
      '',
    ].join('\n'),
  );
  await chmod(join(dir, 'claude'), 0o755);
}

/** A real child start (`Bun.spawn`) with `path` first on PATH; the options' own env (TERM, CLAUDE_CONFIG_DIR) rides along. */
export const startRealChild =
  (path: string) =>
  (program: string, args: readonly string[], options?: SpawnOptions): ChildHandle => {
    const child = Bun.spawn([program, ...args], {
      env: {
        PATH: `${path}:${process.env.PATH ?? ''}`,
        HOME: path,
        ...(options?.env as Record<string, string> | undefined),
      },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      write: (chunk: string | Uint8Array) => {
        child.stdin.write(chunk);
        child.stdin.flush();
      },
      kill: (signal?: string) => child.kill(signal as never),
      exited: child.exited,
      pipes: [],
      closePipes: () => undefined,
    };
  };
