import { dirname, join } from 'node:path';
import { resolveDaemonBinaryPath } from '../../lib/daemon/binary.ts';
import type { LaunchResult, Probe } from '../../lib/world.ts';

/** The daemon's binary. It ships in the same archive as `fy`, so it is looked for beside `fy` first. */
export const DAEMON_BINARY = 'fyd';
/**
 * The release archive's other binaries: the worker (`fyw`) and the browser program it runs (`fyd-browser-worker`). A standalone update
 * replaces each one that is installed beside `fy`, so a worker never runs a browser program of another version; it installs none.
 */
export const ALONGSIDE_BINARIES: readonly string[] = ['fyw', 'fyd-browser-worker'];

const WAIT_MS = 30_000;
const LOOK_MS = 200;

export interface LaunchPorts {
  /** Where `fy` itself lives (`process.execPath` of the compiled binary). */
  readonly selfPath: string;
  readonly exists: (path: string) => boolean;
  /** Whether a path is an executable file — the fact `resolveDaemonBinaryPath` judges a pinned daemon by. */
  readonly executable: (path: string) => boolean;
  readonly which: (name: string) => string | null;
  /**
   * Starts a process detached from this one, its output discarded. It may hand back how the process ended (`exited`: its exit
   * code), so a daemon that stops at once (it refused its home: exit 78) is told to the person instead of waited for.
   */
  readonly spawnDetached: (
    command: readonly string[],
    environment: Readonly<Record<string, string | undefined>>,
  ) => void | { readonly exited: Promise<number | null> };
  readonly probe: () => Promise<Probe>;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly nowMs: () => number;
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/** `FY_DAEMON_BIN`, the daemon an operator pinned, as the environment gave it; `undefined` when unset or empty. */
const pinnedBinary = (environment: LaunchPorts['environment']): string | undefined =>
  environment.FY_DAEMON_BIN === undefined || environment.FY_DAEMON_BIN.trim() === ''
    ? undefined
    : environment.FY_DAEMON_BIN.trim();

export function findDaemonBinary(ports: Pick<LaunchPorts, 'selfPath' | 'exists' | 'which'>): string | undefined {
  const beside = join(dirname(ports.selfPath), DAEMON_BINARY);
  if (ports.exists(beside)) return beside;
  return ports.which(DAEMON_BINARY) ?? undefined;
}

/** Starts the daemon and waits for it to answer. The daemon's own lock refuses a second one, so a race is harmless. */
export async function launchDaemon(ports: LaunchPorts): Promise<LaunchResult> {
  // A pinned daemon is the daemon: one that is not there is refused, never replaced by whatever PATH finds (the same
  // rule `fy daemon restart` follows), so nobody believes they started the one they named.
  // The pin is judged by the one rule `fy daemon restart` uses (absolute, executable), so a relative path never
  // depends on this shell's cwd and nothing is spawned that the lifecycle verbs would refuse.
  let binary: string | undefined;
  if (pinnedBinary(ports.environment) === undefined) binary = findDaemonBinary(ports);
  else {
    try {
      binary = resolveDaemonBinaryPath({
        daemonName: DAEMON_BINARY,
        pinned: ports.environment.FY_DAEMON_BIN,
        found: undefined,
        executable: ports.executable,
      }).path;
    } catch (error) {
      return { started: false, why: error instanceof Error ? error.message : 'FY_DAEMON_BIN cannot be used' };
    }
  }
  if (binary === undefined)
    return {
      started: false,
      why: `cannot find ${DAEMON_BINARY} beside this program or on PATH; install it, or start it yourself`,
    };
  // A fake that returns nothing is fine: only a process handle has an end to watch.
  const child = ports.spawnDetached([binary], ports.environment) as
    | { readonly exited: Promise<number | null> }
    | undefined;
  const ended: { code: number | null | undefined } = { code: undefined };
  void child?.exited.then(
    code => {
      ended.code = code;
    },
    () => undefined,
  );
  const until = ports.nowMs() + WAIT_MS;
  let last: Probe = await ports.probe();
  // Only a non-zero end is a refusal: a daemon may hand its work to a child and end with 0 while it starts.
  const failedAtOnce = (): boolean => typeof ended.code === 'number' && ended.code !== 0;
  while (last.state === 'down' && ports.nowMs() < until && !failedAtOnce()) {
    await ports.sleep(LOOK_MS);
    last = await ports.probe();
  }
  // The daemon is gone and nothing answers: it refused to start (exit 78 is its refusal of a home). Its own sentence is in its log.
  if (last.state === 'down' && failedAtOnce())
    return {
      started: false,
      why: `${DAEMON_BINARY} stopped at once (exit ${String(ended.code)}${ended.code === 78 ? ': it refused to start' : ''}); its own words are in the log under the home's logs/`,
    };
  return last.state === 'up'
    ? { started: true, baseUrl: last.baseUrl }
    : {
        started: false,
        why: `started ${DAEMON_BINARY}, but nothing answered for ${last.baseUrl}: ${last.why}; see its log under the home's logs/`,
      };
}
