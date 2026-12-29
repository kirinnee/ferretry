import type { KernelPorts } from '@ferretry/kernel/contract';

/** A running `kiro-cli login` under a pseudo-terminal. Its output arrives as text; `end` ends its whole group and waits until it is gone. */
export interface KiroSignInChild {
  write(value: string): boolean;
  end(): Promise<void>;
  readonly exited: Promise<number>;
}

/** Wide enough that the link is one unbroken line. */
const COLUMNS = 1000;
const ROWS = 50;
/** How long a child may take to end when asked, before it is killed. */
const GRACE_MS = 3_000;

/** A path as one shell word: single-quoted, so no character of it means anything to the shell. */
function shellWord(path: string): string {
  if (!path.startsWith('/') || /[\0\n\r]/u.test(path)) throw new Error('Kiro needs a plain absolute program path');
  return `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * Kiro's sign-in under a pseudo-terminal, which only `script` gives without a library. It is NO terminal of Ferretry's: it stands in no
 * list, nobody can read or type into it, and what it shows is kept in memory only, by the flow, until the flow ends.
 *
 * The child sees the nine sealed names of every child and the fixed names in `environment` (Kiro's own folders and switches), so no key,
 * no address and no `FY_*` of this daemon reaches it. `SHELL` is `/bin/sh`: `script` hands its line to that, never to a person's shell.
 * `tied`: a daemon that dies takes it along.
 */
export function spawnKiroSignIn(
  kernel: Pick<KernelPorts, 'spawn'>,
  environment: Readonly<Record<string, string>>,
  wait: (milliseconds: number) => Promise<void>,
) {
  return (binary: string, onOutput: (chunk: string) => void): KiroSignInChild => {
    const command = `stty cols ${COLUMNS} rows ${ROWS}; exec ${shellWord(binary)} login --use-device-flow`;
    const child = kernel.spawn.start('script', ['-qfec', command, '/dev/null'], {
      env: { ...environment, SHELL: '/bin/sh', TERM: 'xterm-256color' },
      sealed: true,
      ownGroup: true,
      tied: true,
    });
    const read = async (stream: ReadableStream<Uint8Array>, take: (text: string) => void): Promise<void> => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of stream) take(decoder.decode(chunk, { stream: true }));
      } catch {
        // the stream ended abruptly: the exit code says so
      }
    };
    void read(child.stdout, onOutput);
    // Drained and dropped: an unread pipe would block `script`.
    void read(child.stderr, () => undefined);
    const exited = child.exited.then(code => code ?? 1);
    const signal = (name: string): void => {
      try {
        child.kill(name);
      } catch {
        // already gone
      }
    };
    return {
      write: value => {
        try {
          child.write(value);
          return true;
        } catch {
          return false;
        }
      },
      end: async () => {
        const gone = exited.then(() => true as const);
        const late = () => wait(GRACE_MS).then(() => false as const);
        signal('SIGTERM');
        if (await Promise.race([gone, late()])) return;
        signal('SIGKILL');
        await Promise.race([gone, late()]);
      },
      exited,
    };
  };
}
