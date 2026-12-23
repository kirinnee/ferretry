/** The longest a stop may take (its jobs get 10 s of it, jobs.ts) before the process ends regardless. */
export const STOP_LIMIT_MS = 15_000;

/** The process's signal and exit seams, so a test drives them without signalling itself. */
export interface StopProcess {
  once(signal: 'SIGTERM' | 'SIGINT', handler: () => void): void;
  on(signal: 'SIGTERM' | 'SIGINT', handler: () => void): void;
  exit(code: number): void;
  after(ms: number, fn: () => void): void;
}

/**
 * Resolves once the first SIGTERM or SIGINT has been answered by `stop`. From that signal on, a SECOND signal, or a stop
 * still unfinished after `limitMs`, ends the process with 1: the last word, so a stop that waits on something that
 * never answers cannot leave a daemon that looks dead (listener closed) but holds its home.
 */
export async function stopOnSignal(
  stop: () => Promise<void>,
  proc: StopProcess,
  limitMs: number = STOP_LIMIT_MS,
): Promise<void> {
  await new Promise<void>(resolve => {
    // Both `once` handlers stay armed after the first signal; only the first one begins the stop.
    let begun = false;
    const begin = (): void => {
      if (begun) return;
      begun = true;
      proc.on('SIGTERM', () => proc.exit(1));
      proc.on('SIGINT', () => proc.exit(1));
      proc.after(limitMs, () => proc.exit(1));
      // A stop that rejects ends the process with 1 as well, rather than as an unhandled rejection.
      void stop().then(resolve, () => proc.exit(1));
    };
    proc.once('SIGTERM', begin);
    proc.once('SIGINT', begin);
  });
}

/** The real process's seams; the limit timer is unref'd, so it never keeps the process alive by itself. */
const realProcess: StopProcess = {
  once: (signal, handler) => void process.once(signal, handler),
  on: (signal, handler) => void process.on(signal, handler),
  exit: code => process.exit(code),
  after: (ms, fn) => void setTimeout(fn, ms).unref(),
};

/**
 * The daemon's stop: `stopOnSignal` over the real process, where a `stop` that rejects first says why through `report`
 * (`fyd: stopping failed: <message>`, one line) and then rethrows, so the process still ends with 1.
 */
export async function stopOnSignalReporting(
  stop: () => Promise<void>,
  report: (line: string) => void,
  proc: StopProcess = realProcess,
): Promise<void> {
  await stopOnSignal(
    () =>
      stop().catch((error: unknown) => {
        report(`fyd: stopping failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
        throw error;
      }),
    proc,
  );
}

/**
 * Arms the stop from the first moment of a start, not after it: a signal nobody listens to ends the process on the spot,
 * and a start already saves private state (a save cut off there left `fence-departed.dirty` behind on a fresh install). A
 * stop asked for while the daemon starts waits for that start to end, then stops it; the stop limit bounds both together.
 */
export async function stopWhenStarted(
  starting: Promise<
    { readonly kind: 'running'; readonly host: { stop(): Promise<void> } } | { readonly kind: 'refused' }
  >,
  report: (line: string) => void,
  proc: StopProcess = realProcess,
): Promise<void> {
  await stopOnSignalReporting(
    async () => {
      const outcome = await starting;
      if (outcome.kind === 'running') await outcome.host.stop();
    },
    report,
    proc,
  );
}

/** An update's isolated probe is started with its parent's pid here: it ends when that process is no longer its parent. */
export const EXIT_WITH_PARENT = 'FY_EXIT_WITH_PARENT';

/** The process's parent and timer seams, so a test moves the parent without killing anything. */
export interface ParentWatch {
  parent(): number;
  stop(): void;
  every(ms: number, fn: () => void): void;
  onInputEnd(fn: () => void): void;
}

const realParentWatch: ParentWatch = {
  parent: () => process.ppid,
  // The same SIGTERM a person sends: a daemon stops gracefully (bounded above), a starting one once its start has ended.
  stop: () => void process.kill(process.pid, 'SIGTERM'),
  every: (ms, fn) => void setInterval(fn, ms).unref(),
  onInputEnd: fn => {
    process.stdin.once('end', fn);
    process.stdin.resume();
  },
};

/**
 * Ends the process when its parent is gone (the OS reparents a child whose parent died, so the pid that is its parent
 * changes: nothing is looked up by number, and no pid is signalled but this process's own). EOF on the probe's private
 * stdin pipe asks for the same stop while the updater is still alive. Does nothing (including reading stdin) unless
 * {@link EXIT_WITH_PARENT} names a pid. Parent checked at once and then every second.
 */
export function exitWithParent(
  env: { readonly [name: string]: string | undefined },
  watch: ParentWatch = realParentWatch,
): void {
  const expected = Number(env[EXIT_WITH_PARENT]);
  if (!Number.isInteger(expected) || expected <= 0) return;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    watch.stop();
  };
  const check = (): void => {
    if (watch.parent() !== expected) stop();
  };
  watch.onInputEnd(stop);
  check();
  watch.every(1_000, check);
}
