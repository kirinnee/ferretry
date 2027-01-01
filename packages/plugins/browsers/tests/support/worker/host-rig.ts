/**
 * THE RIG of the browser host's suites: `startHost` over fake ports, fake children and a clock the test drives, so a case
 * starts no Chrome and no worker. ONE body for two tiers: tests/unit/worker/host.test.ts, which stands in for the one real
 * socket the host opens (the proxy sign-in relay), and tests/integration/worker/host-proxy-relay.test.ts, which lets it listen.
 */
import type { HostChild, HostPorts } from '../../../daemon/worker/host.ts';
import { REMOTE_BROWSER_LAUNCH_VERSION, type RemoteBrowserLaunch } from '../../../contract/index.ts';

/** A child the test drives: what it was sent, the signals it got, what it says, and when it exits. */
export function fakeChild(onSignal: (signal: string, child: ReturnType<typeof fakeChild>) => void = () => undefined) {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let over = false;
  let settle!: (code: number | null) => void;
  const exited = new Promise<number | null>(resolve => {
    settle = resolve;
  });
  const child = {
    written: [] as string[],
    signals: [] as string[],
    say: (text: string) => {
      queue.push(text);
      wake?.();
    },
    exit: (code: number | null) => {
      over = true;
      wake?.();
      settle(code);
    },
    handle: {
      output: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const next = queue.shift();
            if (next !== undefined) yield next;
            else if (over) return;
            else await new Promise<void>(resolve => (wake = resolve));
          }
        },
      },
      write: (text: string) => void child.written.push(text),
      exited,
      kill: (signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL') => {
        child.signals.push(signal);
        onSignal(signal, child);
      },
    } satisfies HostChild,
  };
  return child;
}

const LAUNCH: RemoteBrowserLaunch = {
  v: REMOTE_BROWSER_LAUNCH_VERSION,
  proxy: null,
  identity: 'work',
  viewport: { width: 800, height: 600 },
  mode: 'headless',
  engine: 'chromium',
};
/** The endpoint Chrome's announcement names in this world, and the one the port confirms. */
export const ENDPOINT = 'ws://127.0.0.1:9333/devtools/browser/abc-123';

/** A worker machine: every port `startHost` asks, recording what it was told and what it started. */
export function world(
  options: { chromeIgnoresTerm?: boolean; announce?: boolean; lease?: string; debugger?: string } = {},
) {
  const said: unknown[] = [];
  const passed: string[] = [];
  const released: string[] = [];
  const started: { program: string; args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const workers: {
    args: readonly string[];
    env: Readonly<Record<string, string>>;
    child: ReturnType<typeof fakeChild>;
  }[] = [];
  const chrome = fakeChild((signal, child) => {
    if (signal === 'SIGKILL' || options.chromeIgnoresTerm !== true) child.exit(null);
  });
  let clock = 0;
  const ports: HostPorts = {
    environment: { PATH: '/usr/bin', HOME: '/home/w', FY_CHROME_BIN: '/fake/chrome', FY_SECRET: 'must-not-pass' },
    platform: 'linux',
    arch: 'x64',
    stateDirectory: '/state/browsers',
    exists: path => path === '/fake/chrome',
    which: () => undefined,
    version: async () => 'Google Chrome 150.0.1.2',
    lease: async directory => options.lease ?? { path: directory, release: async () => void released.push(directory) },
    stage: async identity => `/state/.stage/${identity}`,
    startChrome: (program, args, env) => {
      started.push({ program, args, env });
      if (options.announce !== false) queueMicrotask(() => chrome.say(`DevTools listening on ${ENDPOINT}\n`));
      return chrome.handle;
    },
    startWorker: (args, env) => {
      const child = fakeChild((_signal, c) => c.exit(0));
      workers.push({ args, env, child });
      return child.handle;
    },
    freePort: async () => 9333,
    debuggerUrl: async () => options.debugger ?? ENDPOINT,
    sleep: async ms => {
      clock += ms;
      await Promise.resolve();
    },
    now: () => clock,
    say: record => void said.push(record),
    pass: text => void passed.push(text),
  };
  return { ports, said, passed, released, started, workers, chrome };
}

/** The launch document the daemon sends: the rig's launch with `launch` laid over it, or the text as is (an unreadable one). */
export const go = (launch: Partial<RemoteBrowserLaunch> | string = {}) =>
  typeof launch === 'string' ? launch : JSON.stringify({ ...LAUNCH, ...launch });
