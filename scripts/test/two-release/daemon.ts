/**
 * A daemon of one release, in this process (redesign §10.5): the REAL kernel host booted over the release's generated
 * daemon registry, listening on a real Unix socket and a loopback port, in a temp home.
 *
 * The one seam is `HostOptions.contractHash`, which `fyd` itself fills from its generated registry
 * (`packages/core/kernel/host/fyd.ts`): this file passes the same four things `fyd` passes (`implementations`,
 * `contractHash`, `version`, `listen`) and nothing else a production daemon does not. No environment override, no hook:
 * a daemon that could report hashes it was not built with would weaken the guard this fixture tests.
 *
 * It never touches the network: the `fetch` adapter refuses, and the run is under `scripts/ci/test.sh`'s `FY_*=off`
 * environment besides.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bootHost,
  fileLogSink,
  hosted,
  listenLocal,
  realAdapters,
  type RunningHost,
} from '../../../packages/core/kernel/host/index.ts';
import { PRODUCT_BINARIES } from '../../../packages/core/kernel/host/binaries.ts';
import { contractHashOf, type Release } from './releases.ts';
import { finalised } from '../../../packages/core/kernel/contract/http.ts';
import type { ApiRequest } from '../../../packages/core/kernel/contract/http.ts';

/** The client binary name the host's sentences use (the generated fact, never a literal); the rig never runs one. */
const BINARY = PRODUCT_BINARIES.client;

/** One request the daemon answered to a carried (non-local) caller, as the per-route meter saw it (epoch ms, `Date.now()`). */
export interface RouteEntry {
  /** The matched `METHOD template`, or `METHOD path` for a call that matched none. */
  readonly route: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly status: number;
  /** The answer's size as handed to the session: gzip when the route compressed, else the binary body, else the text. */
  readonly bytes: number;
}

/** The meter of `StartDaemonOptions.meterRoutes`: what carried callers were answered since the last reset. */
export interface RouteMeter {
  entries(): readonly RouteEntry[];
  reset(): void;
  /** Holds every answer back for so long from now on; 0 lets them go at once. */
  hold(ms: number): void;
}

export interface StartedDaemon {
  readonly host: RunningHost;
  /** Present only when the daemon was started with `meterRoutes`. */
  readonly routeMeter?: RouteMeter;
  /** The loopback listener's origin, from the run record the host wrote. */
  readonly url: string;
  readonly home: string;
  /** The release version this daemon says on `GET /v1/health`. */
  readonly version: string;
  /** Reads the admin token Gate minted, waiting for it. The value is returned to the caller and never printed. */
  adminToken(): Promise<string>;
  /** What a red run needs to explain itself: each plugin's mount outcome and the masked tail of `logs/fyd.log`. */
  diagnose(): string;
  stop(): Promise<void>;
  /**
   * A restart over the SAME home, as a service manager does it: this daemon stops (its run record goes, so nothing
   * answers), `whileDown` runs while nothing does, and then a daemon of `release` (this one's own when omitted) boots on
   * the home it left, with the state it left, and says it on a new loopback port. Returns that daemon; use it from
   * then on (this one is stopped, and the home is removed only when the returned one is stopped).
   */
  restart(release?: Release, whileDown?: () => Promise<void>): Promise<StartedDaemon>;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The loopback listener's address, from the run record the host wrote. */
const runRecord = async (home: string): Promise<{ host: string; port: number }> =>
  await until(
    async () => JSON.parse(await readFile(join(home, 'run', 'daemon.json'), 'utf8')) as { host: string; port: number },
    10_000,
    'the run record',
  );

/** Reads the admin token Gate minted. Gate has read or written both its tokens before the daemon listens, so it is accepted at once. */
async function adminTokenOf(home: string): Promise<string> {
  return await until(
    async () => (await readFile(join(home, 'state', 'gate', 'admin-token'), 'utf8')).trim() || undefined,
    15_000,
    'the admin token',
  );
}

/** Polls `read` until it answers, for at most `ms`. */
async function until<T>(read: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`${what} did not appear within ${ms} ms`);
    await sleep(25);
  }
}

export interface StartDaemonOptions {
  readonly version: string;
  /** The build stamp this daemon says on `GET /v1/health`; omitted, this build's own (0 in a test). */
  readonly buildTime?: number;
  /**
   * Writes STATE into the home, as a daemon of this release left it (for example a ferret's record, written through
   * its owner's contract schema). The home is first made by a real boot of this release, which is then stopped, so
   * `home.json` and the folders are the kernel's own; the daemon returned is a second boot over the seeded home.
   * Never a response: every answer still comes from the host.
   */
  readonly seed?: (home: string) => Promise<void>;
  /**
   * Starts with Board and Agenda on. They ride the one `work` switch (`config/plugins.yaml` `work: on`), which is OFF by
   * default, so a full device is told `off` for both unless the owner turned it on. Turning it on is a loosening, so a
   * hand-written file is HELD and ignored: it goes through the owner's own door (the admin token over loopback, which is
   * the person at the machine), and the plugins it starts are chosen at boot, so the daemon boots a second time on it.
   */
  readonly workOn?: boolean;
  /**
   * Counts every request a SESSION carries (a local, admin-token call is not counted): its matched route, when it was answered
   * and how big the answer was, readable from `StartedDaemon.routeMeter`. Test-only: it wraps this process's own dispatcher, so
   * the daemon's code, its wire and its answers are the real ones. The bad-network rig reads it, because a session is sealed
   * and a route is invisible from outside.
   */
  readonly meterRoutes?: boolean;
  /** How long after serving the background lane opens (the state check of a collection's members runs in it); omitted, the host's default. */
  readonly backgroundDelayMs?: number;
  /**
   * Runs the REAL Tail host as the daemon's child (`fyd.ts` from source), as a production daemon does. Under `bun test` the daemon's
   * own entry (`Bun.main`) is the test file and cannot run a hosted word, so the planner is pointed at `fyd.ts`; everything else
   * (spawn, build, private folders, transcript roots) stays production's. Off by default so the synthetic registries stay as they are.
   */
  readonly tailHost?: true;
}

/**
 * Boots a daemon of `release`, saying `options.version` on `GET /v1/health`. "Older" and "newer" than the app are the
 * version alone: the hashes are the release's own.
 */
export async function startDaemon(release: Release, options: StartDaemonOptions): Promise<StartedDaemon> {
  // The home's Unix socket path has a platform length limit, so the folder names stay short.
  const parent = mkdtempSync(join(tmpdir(), 'fyd-'));
  const home = join(parent, 'h');
  const sink = fileLogSink(line => {
    try {
      appendFileSync(join(home, 'logs', 'fyd.log'), line, { mode: 0o600 });
    } catch {
      // the home is not decided yet
    }
  });
  const real = realAdapters(home, sink, { binary: BINARY, childEnv: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
  const production = real.hosted;
  if (options.tailHost === true && production === undefined)
    throw new Error('the real adapters carry no hosted adapters, so the Tail host cannot be run');
  const hostedAdapters: typeof production =
    options.tailHost === true && production !== undefined
      ? {
          ...production,
          planner: (kind, environment) =>
            hosted.scopePlanner({
              kind,
              product: PRODUCT_BINARIES.daemon,
              platform: process.platform,
              executable: [
                process.execPath,
                '--no-env-file',
                '--config=/dev/null',
                join(import.meta.dir, '../../../packages/core/kernel/host/fyd.ts'),
              ],
              environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...environment },
            }),
        }
      : production;
  const boot = async (running: Release = release) =>
    await bootHost({
      home,
      version: options.version,
      ...(options.buildTime === undefined ? {} : { buildTime: options.buildTime }),
      ...(options.backgroundDelayMs === undefined ? {} : { backgroundDelayMs: options.backgroundDelayMs }),
      implementations: running.daemon.daemonImplementations,
      // No network: the same adapters as `fyd`, with `fetch` refusing.
      adapters: {
        ...real,
        hosted: hostedAdapters,
        fetch: {
          request: () => Promise.reject(new Error('the two-release fixture reaches no network')),
        },
      },
      contractHash: contractHashOf(running.daemon),
      pid: process.pid,
      listen: async host =>
        await listenLocal(host, {
          home,
          port: 0,
          pid: process.pid,
          version: options.version,
          write: (path, text) => writeFile(path, text, { mode: 0o600 }),
          chmod: (path, mode) => chmod(path, mode),
          remove: path => rm(path, { force: true }),
        }),
    });
  if (options.seed !== undefined || options.workOn === true) {
    try {
      const made = await boot();
      if (made.kind === 'refused')
        throw new Error(`the ${release.name} daemon refused to make its home: ${made.sentence}`);
      if (options.workOn === true) await turnWorkOn(home);
      await made.host.stop();
      await options.seed?.(home);
    } catch (error) {
      rmSync(parent, { recursive: true, force: true });
      throw error;
    }
  }
  /** Serves `running` over the home as it is now; the one boot, whether first or after a restart. */
  const serve = async (running: Release): Promise<StartedDaemon> => {
    const outcome = await boot(running);
    if (outcome.kind === 'refused') {
      rmSync(parent, { recursive: true, force: true });
      throw new Error(`the ${running.name} daemon refused to boot: ${outcome.sentence}`);
    }
    const { host } = outcome;
    // A host that booted must be stopped when anything after it fails: it holds a Unix socket and a loopback listener in
    // the one process every integration file shares.
    let run: { host: string; port: number };
    try {
      run = await runRecord(home);
    } catch (error) {
      await host.stop().catch(() => undefined);
      rmSync(parent, { recursive: true, force: true });
      throw error;
    }
    const routeMeter = options.meterRoutes === true ? meterRoutes(host) : undefined;
    return {
      host,
      ...(routeMeter === undefined ? {} : { routeMeter }),
      url: `http://${run.host}:${run.port}`,
      home,
      version: options.version,
      adminToken: () => adminTokenOf(home),
      diagnose: () => describeDaemon(host, home),
      stop: async () => {
        await host.stop();
        rmSync(parent, { recursive: true, force: true });
      },
      restart: async (next, whileDown) => {
        await host.stop();
        await whileDown?.();
        return await serve(next ?? running);
      },
    };
  };
  return await serve(release);
}

const LOG_TAIL = 6000;

/** The newest entries kept: a rig that never resets must not grow without bound. */
const METER_KEEP = 20_000;

/**
 * Wraps the host's dispatcher (the one object the session layer and the listener both call) so each carried request is metered. Whatever else a
 * call hands over goes on with it: the owner's yes to a held call is one, and without it a press would run the plain call (docs/bypass.md).
 */
export function meterRoutes(host: { readonly dispatcher: Pick<RunningHost['dispatcher'], 'dispatch'> }): RouteMeter {
  let entries: RouteEntry[] = [];
<<<<<<< /tmp/claude-1000/s/810627724269/scratchpad/j.mine
  let holdMs = 0;
  const dispatcher = host.dispatcher as { dispatch(request: ApiRequest): Promise<ApiResponse> };
=======
  const { dispatcher } = host;
>>>>>>> /tmp/claude-1000/s/810627724269/scratchpad/j.base
  const dispatch = dispatcher.dispatch.bind(dispatcher);
  dispatcher.dispatch = async (request, ...rest) => {
    if (request.arrival.kind === 'local') return await dispatch(request, ...rest);
    let matched: string | undefined;
    const startedAt = Date.now();
    const metered: ApiRequest = {
      ...request,
      onRoute: route => {
        matched = route;
        request.onRoute?.(route);
      },
<<<<<<< /tmp/claude-1000/s/810627724269/scratchpad/j.mine
    });
    if (holdMs > 0) await Bun.sleep(holdMs);
=======
    };
    const response = await dispatch(metered, ...rest);
>>>>>>> /tmp/claude-1000/s/810627724269/scratchpad/j.base
    const answer = finalised(response);
    entries.push({
      route: matched ?? `${request.method} ${request.path}`,
      startedAt,
      endedAt: Date.now(),
      status: response.status,
      bytes: answer.gzip?.byteLength ?? answer.bytes?.byteLength ?? Buffer.byteLength(answer.body),
    });
    if (entries.length > METER_KEEP) entries = entries.slice(-METER_KEEP);
    return response;
  };
  return { entries: () => entries, reset: () => void (entries = []), hold: ms => void (holdMs = ms) };
}

/** Writes `work: on` as the owner (the host's admin token over loopback applies it at once). */
async function turnWorkOn(home: string): Promise<void> {
  const run = await runRecord(home);
  const admin = await adminTokenOf(home);
  const put = await fetch(`http://${run.host}:${run.port}/v1/config/file`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }),
  });
  if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
}

/** Every plugin's status and failure, and the tail of the daemon's log with both Gate tokens masked. */
function describeDaemon(host: RunningHost, home: string): string {
  const plugins = [...host.plugins]
    .map(([id, record]) => `${id}: ${record.status}${record.failure === undefined ? '' : ` (${record.failure})`}`)
    .join('\n');
  const read = (path: string): string => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
  const admin = read(join(home, 'state', 'gate', 'admin-token')).trim();
  const warden = read(join(home, 'state', 'gate', 'warden-token')).trim();
  const log = read(join(home, 'logs', 'fyd.log'));
  let masked = log;
  for (const [secret, label] of [
    [admin, '<admin-token>'],
    [warden, '<warden-token>'],
  ] as const)
    if (secret !== '') masked = masked.split(secret).join(label);
  return `plugins:\n${plugins}\nfyd.log (tail):\n${masked.slice(-LOG_TAIL)}`;
}
