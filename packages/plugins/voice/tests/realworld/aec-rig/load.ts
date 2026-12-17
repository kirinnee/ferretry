/**
 * THE RIG'S CPU LOAD, with its limits. A `load` cell spins busy-loop children so the speech engine runs late; those children must
 * never flood the box or outlive the rig (an earlier version ran half the CPUs per rig, two rigs at once, and orphans of a killed
 * rig ran for hours). The rules, each enforced here and not by hope:
 *   1. At most {@link MAX_LOOPS} loops (`FY_VOICE_AEC_LOAD`, clamped to 1..8), each under `nice -n 19`.
 *   2. The loops are CHILDREN of the rig (never detached) and die with it: stopped on `exit`, SIGINT, SIGTERM and SIGHUP, AND each
 *      loop exits by itself within one slice once its parent is no longer the rig that started it (a SIGKILL'd rig runs no handler).
 *   3. One LOADED rig at a time on the box: an exclusive lock file (O_EXCL, holder pid, stale when that pid is gone) is held for
 *      as long as the load runs; a second loaded cell waits for it. A quiet cell never touches the lock.
 */
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The most loops a rig ever runs. */
export const MAX_LOOPS = 8;
/** How long a loop works before it looks at its parent again (ms). */
const SLICE_MS = 200;
/** The environment variable that tells a loop which pid its parent must be. */
const PARENT_ENV = 'FY_VOICE_AEC_PARENT';

/** The loops `FY_VOICE_AEC_LOAD` asks for: 1..{@link MAX_LOOPS}, and {@link MAX_LOOPS} when unset or not a number. */
export function loopCount(raw: string | undefined): number {
  const asked = raw === undefined || raw.trim() === '' ? MAX_LOOPS : Number(raw);
  return Number.isFinite(asked) ? Math.min(MAX_LOOPS, Math.max(1, Math.trunc(asked))) : MAX_LOOPS;
}

/** The niceness every loop runs at: absolute, so it does not depend on the priority the rig itself started with. */
const LOOP_NICE = 19;

/**
 * What one loop runs: set its own niceness to {@link LOOP_NICE} (absolute; `nice -n` alone is relative to the parent), say so on
 * stdout, then spin for a slice at a time and leave if the process that started it is no longer its parent.
 */
const STRESSOR_SCRIPT = `const os = require('node:os');
os.setPriority(0, ${String(LOOP_NICE)});
require('node:fs').writeSync(1, 'niced ' + String(os.getPriority(0)) + '\\n');
const parent = Number(process.env.${PARENT_ENV});
for (;;) {
  const end = Date.now() + ${String(SLICE_MS)};
  while (Date.now() < end) {}
  if (process.ppid !== parent) process.exit(0);
}`;

/** The line a loop writes once it is at {@link LOOP_NICE}. */
const NICED_LINE = `niced ${String(LOOP_NICE)}`;

/**
 * Starts one loop WITHOUT waiting for it to be niced. Its pid names the `nice` wrapper first, which runs at the parent's priority
 * until it applies the niceness and execs, so nothing may read the priority before {@link nicedFirstLine} says it is applied.
 */
function launchStressor(
  parentPid: number,
  script: string = STRESSOR_SCRIPT,
): Bun.Subprocess<'ignore', 'pipe', 'ignore'> {
  return Bun.spawn(['nice', '-n', String(LOOP_NICE), process.execPath, '-e', script], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, [PARENT_ENV]: String(parentPid) },
  });
}

/** Resolves when the loop reports it is niced; rejects (and kills it) when it ends or says anything else first. */
async function nicedFirstLine(child: Bun.Subprocess<'ignore', 'pipe', 'ignore'>): Promise<void> {
  const reader = child.stdout.getReader();
  let said = '';
  try {
    while (!said.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      said += new TextDecoder().decode(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (said.trim() !== NICED_LINE) {
    child.kill();
    throw new Error(`stressor ${String(child.pid)} ended before it was niced (said ${JSON.stringify(said)})`);
  }
}

/**
 * One loop: a niced child of THIS process that exits when its parent is not `parentPid` (a test passes a fake one). It is handed
 * back only once it is at niceness {@link LOOP_NICE}, so a caller never meets the `nice` wrapper still at its parent's priority.
 * `options.script` replaces what the loop runs (a test of the failure path).
 */
export async function spawnStressor(
  parentPid: number = process.pid,
  options: { readonly script?: string } = {},
): Promise<Bun.Subprocess> {
  const child = launchStressor(parentPid, options.script);
  await nicedFirstLine(child);
  return child;
}

/** Whether a process with this pid exists (signal 0 only asks; EPERM means it exists and is someone else's). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (failure) {
    return (failure as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Where the one-loaded-rig lock lives: the user's runtime directory, else the temp directory. */
function defaultLockPath(): string {
  return join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'fy-voice-aec-load.lock');
}

const holderOf = (path: string): number | undefined => {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
};

/** Tries once to take the lock; returns its release, or the pid that holds it. Takes over a lock whose holder is gone. */
export function tryLock(path: string, alive: (pid: number) => boolean = isAlive): (() => void) | number {
  try {
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeSync(fd, `${String(process.pid)}\n`);
    } finally {
      closeSync(fd);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // Only our own file: a lock somebody took over is theirs.
      if (holderOf(path) === process.pid) {
        try {
          unlinkSync(path);
        } catch {
          // Already gone.
        }
      }
    };
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw failure;
  }
  const holder = holderOf(path);
  if (holder !== undefined && alive(holder)) return holder;
  // A dead holder (or a lock with no readable pid): move the stale file aside (one rename wins) and try again.
  const aside = `${path}.stale.${String(process.pid)}`;
  try {
    renameSync(path, aside);
    // If what we moved aside is a live holder's fresh lock (we raced another taker), put it back rather than steal it.
    const moved = holderOf(aside);
    if (moved !== undefined && moved !== holder && alive(moved)) {
      try {
        renameSync(aside, path);
      } catch {
        // Put-back failed: the lock is free again, so nothing is lost by dropping it.
      }
      return moved;
    }
    unlinkSync(aside);
  } catch {
    // Somebody else took it over first: the caller asks again.
    return holder ?? 0;
  }
  return tryLock(path, alive);
}

/** Waits for the lock (logging who holds it, once), then holds it; the returned function releases it. */
export async function acquireLock(
  path: string,
  log: (message: string) => void,
  options: { readonly pollMs?: number; readonly alive?: (pid: number) => boolean } = {},
): Promise<() => void> {
  let told = false;
  for (;;) {
    const got = tryLock(path, options.alive);
    if (typeof got === 'function') return got;
    if (!told && got !== 0) {
      told = true;
      log(`load: another loaded rig (pid ${String(got)}) holds ${path}; waiting for it instead of adding load`);
    }
    await Bun.sleep(options.pollMs ?? 2_000);
  }
}

const live = new Set<Bun.Subprocess>();
const held = new Set<() => void>();
let hooked = false;

/** Kills every loop and drops every lock this process holds. Synchronous: it runs inside `exit`. */
function teardown(): void {
  for (const child of live) child.kill();
  live.clear();
  for (const release of held) release();
  held.clear();
}

/** Registers, once, the ways this process can end: `exit` (also after an uncaught error) and the signals that would skip it. */
function hookProcess(): void {
  if (hooked) return;
  hooked = true;
  process.on('exit', teardown);
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const) {
    process.on(signal, () => {
      teardown();
      process.exit(code);
    });
  }
}

/**
 * Starts the CPU load of a `load` cell: waits for the one-loaded-rig lock, then spins {@link loopCount} niced loops that are
 * children of this process. The returned function stops them and frees the lock (safe to call twice).
 */
export async function startLoad(
  log: (message: string) => void,
  options: { readonly lockPath?: string; readonly loops?: number } = {},
): Promise<() => void> {
  hookProcess();
  const release = await acquireLock(options.lockPath ?? defaultLockPath(), log);
  held.add(release);
  // Register each loop the moment it exists, so `exit` and a failed start still kill it; then wait until all are niced.
  const children = Array.from({ length: options.loops ?? loopCount(process.env.FY_VOICE_AEC_LOAD) }, () => {
    const child = launchStressor(process.pid);
    live.add(child);
    return child;
  });
  const stop = (): void => {
    for (const child of children) {
      child.kill();
      live.delete(child);
    }
    release();
    held.delete(release);
  };
  try {
    await Promise.all(children.map(nicedFirstLine));
  } catch (failure) {
    stop();
    throw failure;
  }
  return stop;
}
