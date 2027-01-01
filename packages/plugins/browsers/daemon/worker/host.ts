import { join } from 'node:path';
import { type RemoteBrowserLaunch, RemoteBrowserLaunchSchema } from '../../contract/index.ts';
import { ProxySignInRelay } from '../proxy/adapters/sign-in-relay.ts';
import { proxyEndpoint } from '../proxy/endpoint.ts';
import { BrowserControlError, browserEnvironment, honestChromeUserAgent } from './control/index.ts';
import {
  PAGE_PREFIX_ENVIRONMENT,
  PROFILE_ENVIRONMENT,
  STEALTH_WORKER_ENVIRONMENT,
  workerEnvironment,
} from './client.ts';
import { ELSEWHERE_ENVIRONMENT } from './elsewhere.ts';
import { chromiumEngine } from './engine.ts';

/**
 * THE BROWSER HOST: what a worker machine runs when the daemon asks it for a browser (`fyd-browser-worker --host`). The daemon
 * sends ONE launch document (`RemoteBrowserLaunchSchema`) as the first line; everything the daemon's own launcher does for a
 * local browser happens HERE, on this machine, and the daemon only ever sees the worker's JSON lines:
 *
 * - Chrome is started over this machine's own profile for the identity (one running at a time), with its DevTools port on
 *   loopback and nowhere else. The endpoint is accepted only when Chrome's own stderr announces it AND `/json/version` agrees.
 * - The proxy's sign-in relay runs HERE, in this process's memory: Chrome only ever sees `127.0.0.1:<relay>`, and the credentials
 *   are never written to a file, an argument or an environment.
 * - The browser worker (this same program, as a child) drives that Chrome, and its lines pass through untouched.
 * - When the daemon goes away or the worker ends, Chrome is reaped (SIGINT, then SIGKILL, confirmed) before the profile is freed.
 *
 * Every refusal is ONE sentence as a `fatal` record, the shape the daemon's worker client already reads.
 */

export interface HostChild {
  /** What the child wrote, as text, in order; ends when it does. */
  readonly output: AsyncIterable<string>;
  write(text: string): void;
  /** Settles when the child has ended AND, for one that leads a process group, when no process of that group is left. */
  readonly exited: Promise<number | null>;
  kill(signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL'): void;
  /** Started with its DevTools on a pipe: the two ends of it. */
  readonly devtools?: HostPipe;
}

/** Chrome's own fds 3 and 4, as this program holds their other ends. */
export interface HostPipe {
  readonly toChrome: NodeJS.WritableStream;
  readonly fromChrome: NodeJS.ReadableStream;
}

export interface HostPorts {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  /** This program runs as root. */
  readonly root?: boolean;
  /** Where this machine keeps browser profiles (`<state>/browsers/<identity>`), created 0700. */
  readonly stateDirectory: string;
  readonly exists: (path: string) => boolean;
  readonly which: (name: string, path?: string) => string | undefined;
  /** Runs `program --version`. */
  readonly version: (program: string) => Promise<string>;
  /** Takes the identity's profile for this process: the profile path, or why it is taken. */
  readonly lease: (
    directory: string,
  ) => Promise<{ readonly path: string; readonly release: () => Promise<void> } | string>;
  /** A folder for this identity's staged files, private to this user. */
  readonly stage: (identity: string) => Promise<string>;
  readonly startChrome: (
    program: string,
    args: readonly string[],
    environment: Readonly<Record<string, string>>,
    /** Its DevTools on a pipe ({@link HostChild.devtools}) and on no port. */
    piped?: true,
  ) => HostChild;
  /** The browser worker (this program, as a child) with its arguments and environment. `over`: it drives this Chrome through its pipe. */
  readonly startWorker: (
    args: readonly string[],
    environment: Readonly<Record<string, string>>,
    over?: Pick<HostChild, 'devtools'>,
  ) => HostChild;
  readonly freePort: () => Promise<number>;
  /**
   * `/json/version`'s `webSocketDebuggerUrl` on a loopback port, or undefined. It ends when `signal` aborts and carries a deadline
   * of its own: a Chrome that accepts the connection and never answers must not hold the host past a stop.
   */
  readonly debuggerUrl: (port: number, signal: AbortSignal) => Promise<string | undefined>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** One JSON record line to the daemon. */
  readonly say: (record: unknown) => void;
  /** The browser worker's own output, passed to the daemon exactly as written. */
  readonly pass: (text: string) => void;
}

const STOPPED = 'The browser was stopped while it was starting.';
const CDP_WAIT_MS = 20_000;
const REAP_MS = 2_000;
const STDERR_TAIL = 2_048;
const LISTENING = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[A-Za-z0-9-]+)\s/u;

/** The bridge the host hands back: feed it the daemon's request lines, await the end. */
export interface RunningHost {
  readonly toWorker: (text: string) => void;
  /** Settles with the exit code once the browser is gone and the profile is free. */
  readonly ended: Promise<number>;
  /** The daemon went away: stop everything. */
  readonly stop: () => void;
}

const fatal = (ports: HostPorts, error: string): undefined => {
  ports.say({ type: 'fatal', error });
  return undefined;
};

/**
 * Ends `child` for sure: the `first` signal, then SIGKILL after a bounded wait. Chrome gets SIGINT, its orderly shutdown: SIGTERM ends it without
 * writing what is younger than its last write, a sign-in of the last half minute among it (as in launcher.ts). The program that drives it gets SIGTERM.
 */
export async function reaped(child: HostChild, ports: HostPorts, first: 'SIGINT' | 'SIGTERM'): Promise<boolean> {
  const gone = async (ms: number): Promise<boolean> =>
    await Promise.race([child.exited.then(() => true), ports.sleep(ms).then(() => false)]);
  child.kill(first);
  if (await gone(REAP_MS)) return true;
  child.kill('SIGKILL');
  return await gone(REAP_MS);
}

/** Starts the browser the launch document describes, or says why not. `undefined` means a fatal record was sent. */
export async function startHost(
  ports: HostPorts,
  launchText: string,
  abort: AbortSignal = new AbortController().signal,
): Promise<RunningHost | undefined> {
  let launch: RemoteBrowserLaunch;
  try {
    launch = RemoteBrowserLaunchSchema.parse(JSON.parse(launchText));
  } catch {
    return fatal(ports, 'The daemon sent a launch this machine could not read; update this worker.');
  }
  // A stealth identity is a real window, whatever Browser mode says; Linux has no private display here, so it needs the user's own.
  const window = launch.mode === 'window' || launch.stealth !== undefined;
  if (window && ports.platform === 'linux' && ports.environment.DISPLAY === undefined)
    return fatal(
      ports,
      'This browser needs a real window, and this Linux machine has no display for one. Use headless mode, or a machine with a desktop.',
    );

  let executable: string;
  let version: string;
  try {
    executable = chromiumEngine.executable(
      { platform: ports.platform, exists: ports.exists, which: ports.which },
      ports.environment,
    );
    version = await ports.version(executable);
  } catch (error) {
    return fatal(
      ports,
      error instanceof BrowserControlError ? error.message : 'Chrome could not be started on this machine.',
    );
  }
  if (abort.aborted) return fatal(ports, STOPPED);
  const leased = await ports.lease(join(ports.stateDirectory, launch.identity));
  if (typeof leased === 'string') return fatal(ports, leased);

  let relay: ProxySignInRelay | undefined;
  let chrome: HostChild | undefined;
  const retire = (): void => {
    void relay?.close().catch(() => undefined);
  };
  abort.addEventListener('abort', retire, { once: true });
  const release = async (): Promise<void> => {
    abort.removeEventListener('abort', retire);
    await relay?.close().catch(() => undefined);
    // The profile is freed only once Chrome is CONFIRMED gone: a second Chrome over a live profile corrupts it.
    if (chrome !== undefined && !(await reaped(chrome, ports, 'SIGINT'))) await chrome.exited;
    await leased.release();
  };
  const stopped = (): void => {
    if (abort.aborted) throw new BrowserControlError('launch_failed', STOPPED);
  };
  try {
    stopped();
    if (launch.proxy !== null && (launch.proxy.credentials !== undefined || launch.proxy.onDown !== undefined))
      relay = await ProxySignInRelay.start(proxyEndpoint(launch.proxy.url), launch.proxy.credentials, undefined, {
        holder: async () => undefined,
        onDown: launch.proxy.onDown,
      });
    stopped();
    const port = await ports.freePort();
    stopped();
    const userAgent = honestChromeUserAgent(version, ports.platform, ports.arch);
    const [program, ...args] = chromiumEngine.command(
      executable,
      leased.path,
      { kind: 'port', port },
      launch.viewport,
      ports.platform,
      window ? 'window' : 'headless',
      {
        ...(userAgent === undefined ? {} : { userAgent }),
        ...(launch.stealth === undefined ? {} : { stealth: launch.stealth }),
        ...(launch.proxy === null
          ? {}
          : {
              proxy: {
                server: relay === undefined ? launch.proxy.url : `http://127.0.0.1:${relay.port}`,
                bypass: launch.proxy.bypass,
              },
            }),
      },
    );
    if (program === undefined) throw new BrowserControlError('launch_failed', 'no Chrome command to run');
    const chromeEnvironment = Object.fromEntries(
      Object.entries({
        ...browserEnvironment(ports.environment.DISPLAY, ports.environment),
        ...(launch.stealth?.timezone === undefined ? {} : { TZ: launch.stealth.timezone }),
        ...(launch.stealth?.locale === undefined ? {} : { LANGUAGE: launch.stealth.locale.replace('-', '_') }),
      }).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    chrome = ports.startChrome(program, args, chromeEnvironment);
    const endpoint = await announced(ports, chrome, port, abort);
    stopped();
    const stage = await ports.stage(launch.identity);
    stopped();
    const worker = ports.startWorker([endpoint, stage], {
      ...workerEnvironment(ports.environment),
      ...(launch.stealth === undefined ? {} : STEALTH_WORKER_ENVIRONMENT),
      ...(launch.pagePrefix === undefined ? {} : { [PAGE_PREFIX_ENVIRONMENT]: launch.pagePrefix }),
      [PROFILE_ENVIRONMENT]: leased.path,
      // Said by this program and never by the launch, which the daemon writes.
      [ELSEWHERE_ENVIRONMENT]: '1',
    });
    void (async () => {
      for await (const text of worker.output) ports.pass(text);
    })().catch(() => undefined);
    // Either one ending is the end of the browser: the worker without Chrome drives nothing, Chrome without it is unreachable.
    const ended = Promise.race([worker.exited, chrome.exited]).then(async code => {
      if (!(await reaped(worker, ports, 'SIGTERM'))) await worker.exited;
      await release();
      return code ?? 1;
    });
    return {
      toWorker: text => worker.write(text),
      ended,
      stop: () => {
        retire();
        worker.kill('SIGTERM');
      },
    };
  } catch (error) {
    await release();
    return fatal(
      ports,
      error instanceof BrowserControlError ? error.message : 'The browser did not start on this machine.',
    );
  }
}

/** Chrome's own announcement of its private endpoint, confirmed by what the port itself answers. Never a guess at a listener. */
async function announced(ports: HostPorts, chrome: HostChild, port: number, abort: AbortSignal): Promise<string> {
  let tail = '';
  // Kept apart from the tail: where there is no desktop Chrome goes on complaining after it said where it listens, and that line scrolls out.
  let own: RegExpExecArray | null = null;
  let exited = false;
  void (async () => {
    for await (const text of chrome.output) {
      const all = tail + text;
      own ??= LISTENING.exec(all);
      tail = all.slice(-STDERR_TAIL);
    }
  })().catch(() => undefined);
  void chrome.exited.then(() => {
    exited = true;
  });
  const deadline = ports.now() + CDP_WAIT_MS;
  while (ports.now() < deadline && !exited && !abort.aborted) {
    const said: RegExpExecArray | null = own;
    if (said?.[1] !== undefined && Number(said[2]) === port && (await ports.debuggerUrl(port, abort)) === said[1])
      return said[1];
    await ports.sleep(100);
  }
  if (abort.aborted) throw new BrowserControlError('launch_failed', STOPPED);
  const why = exited ? 'Chrome exited' : 'Chrome was still starting after 20 s';
  const said = tail.replace(/\s+/gu, ' ').trim();
  throw new BrowserControlError(
    'launch_failed',
    `Chrome did not expose its private debugging endpoint (${why})${said === '' ? '' : `: ${said}`}`,
  );
}
