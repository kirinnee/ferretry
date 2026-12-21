import { describe, expect, test } from 'bun:test';
import { type HostChild, type HostPorts, startHost } from '../../../daemon/worker/host.ts';
import { readWorkerMemory } from '../../../daemon/worker/memory.ts';
import { REMOTE_BROWSER_LAUNCH_VERSION, type RemoteBrowserLaunch } from '../../../contract/index.ts';

/** A child the test drives: what it was sent, the signals it got, what it says, and when it exits. */
function fakeChild(onSignal: (signal: string, child: ReturnType<typeof fakeChild>) => void = () => undefined) {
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
      kill: (signal: 'SIGTERM' | 'SIGKILL') => {
        child.signals.push(signal);
        onSignal(signal, child);
      },
    } satisfies HostChild,
  };
  return child;
}

const LAUNCH: RemoteBrowserLaunch = {
  v: REMOTE_BROWSER_LAUNCH_VERSION,
  identity: 'work',
  viewport: { width: 800, height: 600 },
  mode: 'headless',
  engine: 'chromium',
};
const ENDPOINT = 'ws://127.0.0.1:9333/devtools/browser/abc-123';

function world(options: { chromeIgnoresTerm?: boolean; announce?: boolean; lease?: string; debugger?: string } = {}) {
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

const go = (launch: Partial<RemoteBrowserLaunch> | string = {}) =>
  typeof launch === 'string' ? launch : JSON.stringify({ ...LAUNCH, ...launch });

describe('the browser host on a worker machine', () => {
  test('starts Chrome over this machine’s profile on a loopback port, then the worker on what Chrome announced', async () => {
    const w = world();
    const host = await startHost(w.ports, go());
    expect(host).toBeDefined();
    expect(w.started).toHaveLength(1);
    expect(w.started[0]?.program).toBe('/fake/chrome');
    expect(w.started[0]?.args).toContain('--remote-debugging-port=9333');
    expect(w.started[0]?.args.join(' ')).toContain('/state/browsers/work');
    expect(w.workers[0]?.args).toEqual([ENDPOINT, '/state/.stage/work']);
    // Only the allowlist reaches either child.
    expect(Object.keys(w.started[0]?.env ?? {})).not.toContain('FY_SECRET');
    expect(Object.keys(w.workers[0]?.env ?? {})).not.toContain('FY_SECRET');
    w.chrome.exit(0);
    await host?.ended;
  });

  test('passes the worker’s lines through and the daemon’s requests to it, untouched', async () => {
    const w = world();
    const host = await startHost(w.ports, go());
    const worker = w.workers[0]?.child;
    worker?.say('{"type":"ready"}\n');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(w.passed).toEqual(['{"type":"ready"}\n']);
    host?.toWorker('{"id":1,"method":"location"}\n');
    expect(worker?.written).toEqual(['{"id":1,"method":"location"}\n']);
    host?.toWorker('{"id":2,"method":"close"}\n');
    worker?.exit(0);
    expect(await host?.ended).toBe(0);
  });

  test('the proxy sign-in stays in this process: Chrome is pointed at a loopback relay, and no argument or environment holds it', async () => {
    const w = world();
    const host = await startHost(
      w.ports,
      go({
        proxy: {
          url: 'http://proxy.example:8080',
          bypass: ['<local>'],
          credentials: { username: 'alice', password: 'hunter2' },
        },
      }),
    );
    const args = w.started[0]?.args.join('\n') ?? '';
    expect(args).toMatch(/--proxy-server=http:\/\/127\.0\.0\.1:\d+/u);
    const everything = JSON.stringify([w.started, w.workers.map(worker => [worker.args, worker.env])]);
    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('alice');
    host?.stop();
    await host?.ended;
  });

  test('a real window on a Linux machine with no display is refused in a sentence, before anything starts', async () => {
    const w = world();
    expect(await startHost(w.ports, go({ mode: 'window' }))).toBeUndefined();
    expect(w.said[0]).toMatchObject({ type: 'fatal', error: expect.stringContaining('no display') });
    expect(w.started).toEqual([]);
    expect(w.released).toEqual([]);
  });

  test('a stealth identity and a page prefix reach the worker as its environment and Chrome gets its zone', async () => {
    const shown = world();
    const withDisplay: HostPorts = { ...shown.ports, environment: { ...shown.ports.environment, DISPLAY: ':0' } };
    const running = await startHost(
      withDisplay,
      go({ stealth: { timezone: 'Europe/Berlin', locale: 'de-DE' }, pagePrefix: 'work-' }),
    );
    expect(shown.started[0]?.env.TZ).toBe('Europe/Berlin');
    expect(shown.started[0]?.env.LANGUAGE).toBe('de_DE');
    expect(shown.workers[0]?.env.FY_BROWSER_WORKER_STEALTH).toBe('1');
    expect(shown.workers[0]?.env.FY_BROWSER_PAGE_PREFIX).toBe('work-');
    running?.stop();
    await running?.ended;
  });

  test.each([
    ['a launch it cannot read', 'not json', /could not read/u, undefined],
    ['a launch with the wrong shape', '{"v":2}', /could not read/u, undefined],
    ['a proxy that is not usable', go({ proxy: { url: 'ftp://nope', bypass: [] } }), /could not read/u, undefined],
    ['a profile that is taken', go(), /already running/u, 'This browser identity is already running on this machine.'],
  ])('refuses %s with one fatal sentence and starts nothing', async (_name, launch, sentence, lease) => {
    const w = world(lease === undefined ? {} : { lease });
    expect(await startHost(w.ports, launch)).toBeUndefined();
    expect(w.said).toHaveLength(1);
    expect(w.said[0]).toMatchObject({ type: 'fatal', error: expect.stringMatching(sentence) });
    expect(w.started).toEqual([]);
  });

  test('a machine with no Chrome says so, and a Chrome that never announces ends with its own words, frees the profile and starts no worker', async () => {
    const none = world();
    none.ports = { ...none.ports, exists: () => false } as never;
    expect(await startHost({ ...none.ports }, go())).toBeUndefined();
    expect(none.said[0]).toMatchObject({ type: 'fatal' });

    const w = world({ announce: false });
    const gone = startHost(w.ports, go());
    queueMicrotask(() => {
      w.chrome.say('The profile appears to be in use\n');
      w.chrome.exit(1);
    });
    expect(await gone).toBeUndefined();
    expect(w.said[0]).toMatchObject({ type: 'fatal', error: expect.stringContaining('Chrome exited') });
    expect(w.workers).toEqual([]);
    expect(w.released).toEqual(['/state/browsers/work']);
  });

  test('an endpoint Chrome announced that the port does not confirm is never trusted', async () => {
    const w = world({ debugger: 'ws://127.0.0.1:9333/devtools/browser/someone-else' });
    expect(await startHost(w.ports, go())).toBeUndefined();
    expect(w.said[0]).toMatchObject({ error: expect.stringContaining('still starting') });
    expect(w.workers).toEqual([]);
  });

  test('a worker that dies leaves Chrome running and tells the daemon, which can have another one over the same Chrome', async () => {
    const w = world();
    const host = await startHost(w.ports, go({ pagePrefix: 'work-' }));
    let over = false;
    void host?.ended.then(() => (over = true));
    w.workers[0]?.child.say('{"half":');
    w.workers[0]?.child.exit(3);
    await Bun.sleep(1);

    expect(w.said).toEqual([{ type: 'worker-lost' }]);
    expect(w.passed).toEqual(['{"half":', '\n']);
    expect(w.chrome.signals).toEqual([]);
    expect(over).toBe(false);

    // A request with nobody to take it is dropped, not a crash.
    host?.toWorker('{"id":3,"method":"location"}\n');
    const memory = { pages: { T1: 'work-pg-1' }, serial: 1_001, secrets: false };
    host?.toWorker(`${JSON.stringify({ id: 0, method: 'reattach', params: { memory } })}\n`);
    await Bun.sleep(1);

    expect(w.workers).toHaveLength(2);
    expect(w.workers[1]?.args).toEqual(w.workers[0]?.args ?? []);
    expect(w.workers[1]?.env).toEqual({
      ...w.workers[0]?.env,
      FY_BROWSER_WORKER_MEMORY: JSON.stringify(memory),
    });
    expect(w.workers[1]?.child.written).toEqual([]);
    expect(w.started).toHaveLength(1);
    host?.stop();
    await host?.ended;
  });

  test('a worker still running is ended before another starts, and one handed a memory it cannot read refuses to start', async () => {
    const w = world();
    const host = await startHost(w.ports, go());
    host?.toWorker('{"id":0,"method":"reattach","params":{"memory":"nonsense"}}\n');
    await Bun.sleep(1);

    expect(w.workers[0]?.child.signals).toEqual(['SIGKILL']);
    expect(w.said).toEqual([]);
    // It is told that there was one before it, so it can neither number its pages from the start nor show what that one hid.
    const handed = w.workers[1]?.env.FY_BROWSER_WORKER_MEMORY;
    expect(handed).toBeDefined();
    expect(() => readWorkerMemory(handed)).toThrow('could not be read');
    host?.stop();
    await host?.ended;
  });

  test('typed text that only looks like a control line goes to the worker', async () => {
    const w = world();
    const host = await startHost(w.ports, go());
    const typed = `${JSON.stringify({ id: 1, method: 'type', params: { text: 'x', method: 'close' } })}\n`;
    host?.toWorker(typed);
    expect(w.workers[0]?.child.written).toEqual([typed]);
    host?.stop();
    await host?.ended;
  });

  test.each(['close', 'stop'] as const)('the daemon’s %s ends a browser whose worker has died', async how => {
    const w = world();
    const host = await startHost(w.ports, go());
    w.workers[0]?.child.exit(3);
    await Bun.sleep(1);
    if (how === 'stop') host?.stop();
    else host?.toWorker('{"id":9,"method":"close","params":{}}\n');
    expect(await host?.ended).toBe(0);
    expect(w.chrome.signals).toEqual(['SIGTERM']);
    expect(w.released).toEqual(['/state/browsers/work']);
  });

  test('the daemon’s stop reaps Chrome with SIGTERM and frees the profile only after; a Chrome that ignores it is killed', async () => {
    const w = world({ chromeIgnoresTerm: true });
    const host = await startHost(w.ports, go());
    host?.stop();
    expect(await host?.ended).toBe(0);
    expect(w.chrome.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(w.released).toEqual(['/state/browsers/work']);
  });

  test('a Chrome that will not die keeps the profile leased, so no second Chrome opens over it', async () => {
    const w = world({ chromeIgnoresTerm: true });
    const stubborn = fakeChild();
    w.ports = {
      ...w.ports,
      startChrome: (program, args, env) => {
        w.started.push({ program, args, env });
        queueMicrotask(() => stubborn.say(`DevTools listening on ${ENDPOINT}\n`));
        return stubborn.handle;
      },
    };
    const host = await startHost(w.ports, go());
    host?.stop();
    await host?.ended;
    expect(stubborn.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(w.released).toEqual([]);
  });

  test('a stop during Chrome’s startup cuts the wait short, reaps Chrome, and frees the profile only after it is gone', async () => {
    const order: string[] = [];
    const w = world({ announce: false });
    const stop = new AbortController();
    const chrome = fakeChild((signal, child) => {
      order.push(`chrome ${signal}`);
      child.exit(null);
    });
    let polls = 0;
    let clock = 0;
    w.ports = {
      ...w.ports,
      lease: async directory => ({ path: directory, release: async () => void order.push('released') }),
      startChrome: (program, args, env) => {
        w.started.push({ program, args, env });
        return chrome.handle;
      },
      // Chrome never announces; the stop arrives a few polls into the 20 s wait.
      now: () => clock,
      sleep: async ms => {
        polls += 1;
        clock += ms;
        if (polls === 3) stop.abort();
        await Promise.resolve();
      },
    };
    expect(await startHost(w.ports, go(), stop.signal)).toBeUndefined();
    expect(polls).toBeLessThan(10);
    expect(order).toEqual(['chrome SIGTERM', 'released']);
    expect(w.workers).toEqual([]);
    expect(w.said[0]).toMatchObject({ type: 'fatal', error: expect.stringContaining('stopped') });
  });

  test('a stop that arrived before the profile was taken starts nothing, and one that arrives while it is taken frees it', async () => {
    const early = world();
    const gone = new AbortController();
    gone.abort();
    expect(await startHost(early.ports, go(), gone.signal)).toBeUndefined();
    expect(early.started).toEqual([]);
    expect(early.released).toEqual([]);

    const late = world();
    const stop = new AbortController();
    late.ports = {
      ...late.ports,
      lease: async directory => {
        stop.abort();
        return { path: directory, release: async () => void late.released.push(directory) };
      },
    };
    expect(await startHost(late.ports, go(), stop.signal)).toBeUndefined();
    expect(late.started).toEqual([]);
    expect(late.released).toEqual(['/state/browsers/work']);
  });

  test('the daemon going away stops the worker, which ends the browser', async () => {
    const w = world();
    const host = await startHost(w.ports, go());
    host?.stop();
    expect(await host?.ended).toBe(0);
    expect(w.workers[0]?.child.signals).toContain('SIGTERM');
  });
});
