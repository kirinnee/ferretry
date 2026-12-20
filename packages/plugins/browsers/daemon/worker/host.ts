import { join } from 'node:path';
import { type RemoteBrowserLaunch, RemoteBrowserLaunchSchema } from '../../contract/index.ts';
import { ProxySignInRelay } from '../proxy/adapters/sign-in-relay.ts';
import { proxyEndpoint } from '../proxy/endpoint.ts';
import { BrowserControlError, browserEnvironment, honestChromeUserAgent } from './control/index.ts';
import { PAGE_PREFIX_ENVIRONMENT, STEALTH_WORKER_ENVIRONMENT, workerEnvironment } from './client.ts';
import { chromiumEngine } from './engine.ts';
import { REATTACH_METHOD, WORKER_MEMORY_ENVIRONMENT, WorkerMemorySchema } from './memory.ts';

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
 * - A worker that dies leaves Chrome RUNNING: a person may have been using it, and only the daemon's close gate can say
 *   (`../pages/close-gate.ts`). The daemon is told (`worker-lost`) and answers with `reattach` (another worker over the same
 *   Chrome) or ends the browser.
 * - When the daemon ends the browser or goes away, Chrome is reaped (SIGTERM, then SIGKILL, confirmed) before the profile is freed.
 *   A link that only dropped looks the same from here as a daemon that is gone for good, and a Chrome nobody can reach is the
 *   leak this must not leave behind: so a dropped link ends this browser, one a person used too (docs/browser-mode.md).
 *
 * Every refusal is ONE sentence as a `fatal` record, the shape the daemon's worker client already reads.
 */

export interface HostChild {
  /** What the child wrote, as text, in order; ends when it does. */
  readonly output: AsyncIterable<string>;
  write(text: string): void;
  readonly exited: Promise<number | null>;
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;
}

export interface HostPorts {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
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
  ) => HostChild;
  /** The browser worker (this program, as a child) with its arguments and environment. */
  readonly startWorker: (args: readonly string[], environment: Readonly<Record<string, string>>) => HostChild;
  readonly freePort: () => Promise<number>;
  /** `/json/version`'s `webSocketDebuggerUrl` on a loopback port, or undefined. */
  readonly debuggerUrl: (port: number) => Promise<string | undefined>;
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
const LISTENING = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[A-Za-z0-9-]+)/u;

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

async function reaped(child: HostChild, ports: HostPorts): Promise<boolean> {
  const gone = async (ms: number): Promise<boolean> =>
    await Promise.race([child.exited.then(() => true), ports.sleep(ms).then(() => false)]);
  child.kill('SIGTERM');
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
    return fatal(ports, 'The daemon sent a launch this machine could not read.');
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
  const release = async (): Promise<void> => {
    await relay?.close().catch(() => undefined);
    // The profile is freed only once Chrome is CONFIRMED gone: a second Chrome over a live profile corrupts it.
    if (chrome === undefined || (await reaped(chrome, ports))) await leased.release();
  };
  const stopped = (): void => {
    if (abort.aborted) throw new BrowserControlError('launch_failed', STOPPED);
  };
  try {
    stopped();
    if (launch.proxy?.credentials !== undefined)
      relay = await ProxySignInRelay.start(proxyEndpoint(launch.proxy.url), launch.proxy.credentials, undefined, {
        holder: async () => undefined,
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
        ...(launch.proxy === undefined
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
    const workers = new HostWorkers(ports, memory =>
      ports.startWorker([endpoint, stage], {
        ...workerEnvironment(ports.environment),
        ...(launch.stealth === undefined ? {} : STEALTH_WORKER_ENVIRONMENT),
        ...(launch.pagePrefix === undefined ? {} : { [PAGE_PREFIX_ENVIRONMENT]: launch.pagePrefix }),
        ...(memory === undefined ? {} : { [WORKER_MEMORY_ENVIRONMENT]: memory }),
      }),
    );
    const ended = Promise.race([workers.ended, chrome.exited]).then(async code => {
      workers.stop();
      await release();
      return code ?? 1;
    });
    return { toWorker: text => workers.take(text), ended, stop: () => workers.stop() };
  } catch (error) {
    await release();
    return fatal(
      ports,
      error instanceof BrowserControlError ? error.message : 'The browser did not start on this machine.',
    );
  }
}

/** The worker that drives this Chrome, one at a time, and the daemon's lines to it. Only the daemon ends the browser. */
class HostWorkers {
  private worker: HostChild | undefined;
  /** The daemon asked for the browser's end: the worker going now is that end. */
  private ending = false;
  private settle!: (code: number) => void;
  /** Settles once the browser is to end, with the worker's exit code. */
  readonly ended = new Promise<number>(resolve => {
    this.settle = resolve;
  });

  constructor(
    private readonly ports: Pick<HostPorts, 'say' | 'pass'>,
    private readonly start: (memory?: string) => HostChild,
  ) {
    this.drive(this.start());
  }

  /** One request line: the worker's own, but for the two that say what becomes of the worker itself. */
  take(line: string): void {
    const request = controlOf(line);
    if (request?.method === 'close') {
      this.ending = true;
      if (this.worker === undefined) this.settle(0);
    }
    if (request?.method === REATTACH_METHOD) void this.restart(request.memory);
    else this.worker?.write(line);
  }

  stop(): void {
    this.ending = true;
    if (this.worker === undefined) this.settle(0);
    else this.worker.kill('SIGTERM');
  }

  private async restart(memory: string): Promise<void> {
    const old = this.worker;
    this.worker = undefined;
    // One the daemon gave up on may still run: never two workers on one Chrome.
    old?.kill('SIGKILL');
    await old?.exited;
    if (!this.ending && this.worker === undefined) this.drive(this.start(memory));
  }

  private drive(child: HostChild): void {
    this.worker = child;
    const passed = (async () => {
      for await (const text of child.output) if (this.worker === child) this.ports.pass(text);
    })().catch(() => undefined);
    void child.exited.then(async code => {
      await passed;
      if (this.worker !== child) return;
      this.worker = undefined;
      if (this.ending) return this.settle(code ?? 1);
      // It may have died in the middle of a line, which this record must not be read as the rest of.
      this.ports.pass('\n');
      this.ports.say({ type: 'worker-lost' });
    });
  }
}

/** The request lines the host answers for itself; anything else (and anything it cannot read) is the worker's. */
function controlOf(line: string): { readonly method: string; readonly memory: string } | undefined {
  // Looked for before it is parsed: every other line is passed on untouched, however large.
  if (!line.includes('"method":"close"') && !line.includes(`"method":"${REATTACH_METHOD}"`)) return undefined;
  try {
    const { method, params } = JSON.parse(line) as { method?: unknown; params?: { memory?: unknown } };
    if (method === 'close') return { method, memory: '' };
    if (method !== REATTACH_METHOD) return undefined;
    // What cannot be read is handed on as it is: the worker then fails closed (`memory.ts`).
    const memory = WorkerMemorySchema.safeParse(params?.memory);
    return { method, memory: memory.success ? JSON.stringify(memory.data) : '' };
  } catch {
    return undefined;
  }
}

/** Chrome's own announcement of its private endpoint, confirmed by what the port itself answers. Never a guess at a listener. */
async function announced(ports: HostPorts, chrome: HostChild, port: number, abort: AbortSignal): Promise<string> {
  let tail = '';
  let exited = false;
  void (async () => {
    for await (const text of chrome.output) tail = (tail + text).slice(-STDERR_TAIL);
  })().catch(() => undefined);
  void chrome.exited.then(() => {
    exited = true;
  });
  const deadline = ports.now() + CDP_WAIT_MS;
  while (ports.now() < deadline && !exited && !abort.aborted) {
    const own = LISTENING.exec(tail);
    if (own?.[1] !== undefined && Number(own[2]) === port && (await ports.debuggerUrl(port)) === own[1]) return own[1];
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
