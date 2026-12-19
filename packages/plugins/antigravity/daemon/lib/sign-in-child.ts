import type { KernelPorts } from '@ferretry/kernel/contract';
import type { SignInChild } from './sign-in.ts';

/** The terminal width agy draws at: wide enough that its sign-in link (about 700 characters) is one unbroken line. */
const COLUMNS = 1000;
const ROWS = 50;

/** A path as one shell word: single-quoted, so no character of it means anything to the shell. */
function shellWord(path: string): string {
  if (!path.startsWith('/') || /[\0\n\r]/u.test(path))
    throw new Error('Antigravity needs a plain absolute program path');
  return `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * agy under a pseudo-terminal, which only `script` gives without a library: it runs `stty` and then agy with the
 * terminal as its stdio. The child sees the host's sealed environment and the two names below, so another account's
 * credentials in the daemon's own environment never reach agy. `HOME` is the machine's own sign-in home, so agy writes
 * its credential there and nowhere else. The whole process group is signalled on kill.
 */
export function spawnSignInChild(kernel: Pick<KernelPorts, 'spawn'>, home: string) {
  return async (binary: string, onOutput: (chunk: string) => void): Promise<SignInChild> => {
    const command = `stty cols ${COLUMNS} rows ${ROWS}; exec ${shellWord(binary)}`;
    const child = kernel.spawn.start('script', ['-qfec', command, '/dev/null'], {
      env: { HOME: home, TERM: 'xterm-256color', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      sealed: true,
      ownGroup: true,
    });
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of child.stdout) onOutput(decoder.decode(chunk, { stream: true }));
      } catch {
        // the stream ended abruptly: the exit code says so
      }
    })();
    // stderr is drained and dropped: script prints nothing of agy's there, and an unread pipe would block it.
    void (async () => {
      try {
        for await (const _ of child.stderr) void _;
      } catch {
        // as above
      }
    })();
    return {
      write: value => {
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
      exited: child.exited.then(code => code ?? 1),
    };
  };
}
