/**
 * What the kernel reads about ONE live process so a helper connection can be judged (`../lib/helper-attest.ts`): its
 * parent, when it started, which file it runs and whether its environment carries a loader variable. Nothing here is
 * returned upward except those four facts: no command line, no environment value, no path.
 *
 * Linux reads `/proc/<pid>` (the executable by `stat` of `/proc/<pid>/exe`, which follows the link to the file itself, so
 * a deleted or replaced path cannot lie). macOS has no `/proc`, so it asks `ps` — the one the kernel resolves to an
 * absolute path, run with an EMPTY environment, as `process-table.ts` does — and resolves the executable path it prints.
 * Any fact that cannot be read makes the whole answer `undefined`: unknowable is refused by the caller.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import type { FileIdentity, ProcessFacts } from '../lib/helper-attest.ts';

/** One `ps` run: its exit code and standard output. */
export interface PsOutput {
  readonly code: number;
  readonly stdout: string;
}

export interface ProcessFactsOptions {
  readonly platform: NodeJS.Platform;
  /** Where Linux keeps its process table. A parameter so a test can point it at a fixture tree. */
  readonly procRoot?: string;
  /** The absolute `ps` (macOS only). A missing one makes every macOS answer unknown. */
  readonly locatePs?: () => Promise<string | undefined>;
  /** Runs `argv` with an empty environment. Default: `Bun.spawn`, no shell, killed after 10 s. */
  readonly run?: (argv: readonly string[]) => Promise<PsOutput>;
}

export interface ProcessFactsReader {
  /** The facts of `pid` now, or `undefined` when any of them cannot be read (gone, not ours, unreadable). */
  read(pid: number): Promise<ProcessFacts | undefined>;
  /** Device and inode of the file at `path` (links followed), or `undefined`. */
  identityOf(path: string): Promise<FileIdentity | undefined>;
}

const PS_TIMEOUT_MS = 10_000;

async function bunRun(argv: readonly string[]): Promise<PsOutput> {
  const child = Bun.spawn([...argv], { env: {}, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const timer = setTimeout(() => child.kill(), PS_TIMEOUT_MS);
  try {
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return { code, stdout };
  } finally {
    clearTimeout(timer);
  }
}

/** Variables that let a process load code of someone else's choosing before its own `main`. */
const LOADER_NAME = /^(LD_|DYLD_|GLIBC_TUNABLES=)/u;

const identity = async (path: string): Promise<FileIdentity | undefined> =>
  await stat(path, { bigint: true }).then(
    info => ({ dev: info.dev, ino: info.ino }),
    () => undefined,
  );

export function hostProcessFacts(options: ProcessFactsOptions): ProcessFactsReader {
  const proc = options.procRoot ?? '/proc';
  const run = options.run ?? bunRun;

  const ps = async (args: readonly string[]): Promise<string | undefined> => {
    const program = await options.locatePs?.().catch(() => undefined);
    if (program === undefined || !program.startsWith('/')) return undefined;
    const answer = await run([program, ...args]).catch(() => undefined);
    return answer?.code === 0 ? answer.stdout : undefined;
  };

  const linux = async (pid: number): Promise<ProcessFacts | undefined> => {
    const text = await readFile(`${proc}/${pid}/stat`, 'utf8').catch(() => undefined);
    // After the command's closing `)`: state, ppid, … and the start time (field 22 overall, the 20th from here).
    const fields = text
      ?.slice(text.lastIndexOf(')') + 1)
      .trim()
      .split(/\s+/u);
    const parent = Number(fields?.[1]);
    const startedAt = Number(fields?.[19]);
    const environ = await readFile(`${proc}/${pid}/environ`, 'utf8').catch(() => undefined);
    if (!Number.isSafeInteger(parent) || !Number.isSafeInteger(startedAt) || environ === undefined) return undefined;
    return {
      pid,
      parent,
      startedAt,
      executable: await identity(`${proc}/${pid}/exe`),
      loader: environ.split('\0').some(entry => LOADER_NAME.test(entry)),
    };
  };

  const mac = async (pid: number): Promise<ProcessFacts | undefined> => {
    const table = (await ps(['-ww', '-o', 'ppid=,lstart=,comm=', '-p', String(pid)]))?.trim();
    // `ppid`, then `lstart` (five words: "Mon Dec 22 10:12:09 2026"), then the executable path.
    const match = table === undefined ? null : /^(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(\/.*)$/u.exec(table);
    const parent = Number(match?.[1]);
    const startedAt = Date.parse(match?.[2] ?? '');
    // `-E` appends the process's environment to its command line; the names are all this reads.
    const withEnvironment = await ps(['-ww', '-E', '-o', 'command=', '-p', String(pid)]);
    if (match === null || !Number.isSafeInteger(parent) || Number.isNaN(startedAt) || withEnvironment === undefined)
      return undefined;
    const path = await realpath(match[3] ?? '').catch(() => undefined);
    return {
      pid,
      parent,
      startedAt,
      executable: path === undefined ? undefined : await identity(path),
      loader: /(^|\s)(LD_|DYLD_)[A-Z0-9_]*=/u.test(withEnvironment) || /(^|\s)GLIBC_TUNABLES=/u.test(withEnvironment),
    };
  };

  return Object.freeze({
    read: async (pid: number) =>
      Number.isSafeInteger(pid) && pid > 0 ? await (options.platform === 'darwin' ? mac(pid) : linux(pid)) : undefined,
    identityOf: identity,
  });
}
