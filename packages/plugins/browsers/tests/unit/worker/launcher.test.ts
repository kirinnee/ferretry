import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions } from '@ferretry/kernel/contract';
import { BrowserControlError } from '../../../daemon/worker/control/index.ts';
import type { BrowserProfileLease, BrowserProfilePort } from '../../../daemon/worker/control/profile.ts';
import type { StartWorker } from '../../../daemon/worker/client.ts';
import {
  type LauncherPorts,
  type MachineState,
  machineRefusal,
  NodeSessionBrowserLauncher,
  signInRefusal,
  PIPE_TRANSPORT_REFUSAL,
  type SessionBrowserModeOptions,
} from '../../../daemon/worker/launcher.ts';
import { PAGE_SERIAL_BLOCK } from '../../../daemon/worker/memory.ts';
import { workerCommand } from '../../../daemon/worker/program.ts';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { RemoteOpenOptions } from '@ferretry/plugin-remotes/contract';
import { AUDIT, RemoteBrowserLaunchSchema } from '../../../contract/index.ts';
import type { ResolvedBrowserProxy } from '../../../daemon/proxy/index.ts';
import { wallClock } from '../../support/wall-clock.ts';

/**
 * The launcher over fake kernel ports (lead decision, port-browsers r1): Chrome and the worker are each a `kernel.spawn`
 * child, the worker speaks today's protocol over its pipes, and the daemon — never the worker — reaps Chrome.
 */

const CHROME = '/fake/chrome';
const VIEWPORT = { width: 800, height: 600 } as const;

/** A child the test drives: what it was told, the signals it got, and an exit the test (or a signal) settles. */
interface FakeChild {
  readonly handle: ChildHandle;
  readonly signals: string[];
  readonly written: string[];
  say(line: string): void;
  exit(code: number | null): void;
}

function fakeChild(pid: number, onSignal: (signal: string, child: FakeChild) => void = () => undefined): FakeChild {
  let speak!: ReadableStreamDefaultController<Uint8Array>;
  let settle!: (code: number | null) => void;
  const stdout = new ReadableStream<Uint8Array>({
    start: controller => {
      speak = controller;
    },
  });
  const exited = new Promise<number | null>(resolve => {
    settle = resolve;
  });
  let done = false;
  const child: FakeChild = {
    signals: [],
    written: [],
    say: line => speak.enqueue(new TextEncoder().encode(`${line}\n`)),
    exit: code => {
      if (done) return;
      done = true;
      try {
        speak.close();
      } catch {
        // already closed
      }
      settle(code);
    },
    handle: {
      pid,
      pipes: [],
      closePipes: () => undefined,
      stdout,
      stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
      write: chunk => void child.written.push(String(chunk)),
      kill: signal => {
        child.signals.push(signal ?? 'SIGTERM');
        onSignal(signal ?? 'SIGTERM', child);
      },
      exited,
    },
  };
  return child;
}

const lease = (released: string[]): BrowserProfileLease => ({
  identity: 'agent',
  profile: '/fake/profile',
  sessionId: 'agent-browser',
  daemonPid: 1,
  acquiredAt: '2026-11-07T00:00:00.000Z',
  recoveredDeadOwner: false,
  updateChromePid: async () => undefined,
  cleanupStaleChromeLocks: async () => [],
  markPrimed: async () => undefined,
  release: async () => {
    released.push('released');
    return true;
  },
});

function world(
  options: { readonly modes?: Partial<SessionBrowserModeOptions>; readonly chromeIgnoresTerm?: boolean } = {},
) {
  const acquired: string[] = [];
  const released: string[] = [];
  const spawned: { program: string; args: readonly string[]; options?: SpawnOptions }[] = [];
  const workerStarts: { args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  // Chrome exits on SIGTERM unless it ignores it (then only SIGKILL ends it).
  const chrome = fakeChild(4242, (signal, child) => {
    if (signal === 'SIGKILL' || options.chromeIgnoresTerm !== true) child.exit(null);
  });
  const workers: FakeChild[] = [];
  const profile: BrowserProfilePort = {
    acquire: async () => {
      acquired.push('acquired');
      return lease(released);
    },
    isPrimed: async () => true,
    assertChromeVersionCompatible: async () => undefined,
  };
  const ports: LauncherPorts = {
    clock: wallClock(),
    spawn: {
      run: async (program, args) => {
        spawned.push({ program, args });
        return { exitCode: 0, signal: null, stdout: 'Google Chrome 150.0\n', stderr: '' };
      },
      start: (program, args, spawnOptions) => {
        spawned.push({ program, args, ...(spawnOptions === undefined ? {} : { options: spawnOptions }) });
        return chrome.handle;
      },
    },
    fetch: { request: async () => new Response('{}') },
    host: { platform: 'linux', arch: 'x64', exists: path => path === CHROME, which: () => undefined },
  };
  const startWorker: StartWorker = (args, env) => {
    workerStarts.push({ args, env });
    // The worker exits on the close request or any signal, as today's does once it has closed its connection.
    const worker = fakeChild(5000 + workers.length, (_signal, child) => child.exit(0));
    const { write } = worker.handle;
    worker.handle.write = chunk => {
      write(chunk);
      if (String(chunk).includes('"method":"close"')) worker.exit(0);
    };
    workers.push(worker);
    queueMicrotask(() => worker.say('{"type":"ready"}'));
    return worker.handle;
  };
  const launcher = new NodeSessionBrowserLauncher(
    profile,
    startWorker,
    ports,
    { FY_CHROME_BIN: CHROME, PATH: '/usr/bin', HOME: '/home/example', FY_SECRET: 'must-not-be-forwarded' },
    undefined,
    {
      cdpPort: async () => 9333,
      listenerProver: { prove: async () => ({ kind: 'proven' }), holder: async () => undefined },
      shutdownTimeoutMs: 100,
      stageDirectory: '/fake/stage',
      ...options.modes,
    },
  );
  return { launcher, acquired, released, spawned, workerStarts, chrome, workers };
}

describe('the agent browser launcher, with the worker as a process of its own', () => {
  test('starts Chrome and the worker through kernel.spawn, handing the worker the port and only the allowlisted environment', async () => {
    // Arrange
    const w = world();

    // Act
    const browser = await w.launcher.launch(VIEWPORT);

    // Assert — Chrome's version run and Chrome itself are kernel.spawn children of the program the host found.
    expect(w.spawned.map(each => each.program)).toEqual([CHROME, CHROME]);
    expect(w.spawned[0]?.args).toEqual(['--version']);
    expect(w.spawned[1]?.args).toContain('--remote-debugging-port=9333');
    expect(w.spawned[1]?.args).not.toContain('--remote-debugging-pipe');
    // The worker gets the loopback endpoint and the stage directory as its arguments (today's argv).
    expect(w.workerStarts).toHaveLength(1);
    expect(w.workerStarts[0]?.args).toEqual(['http://127.0.0.1:9333', '/fake/stage']);
    expect(w.workerStarts[0]?.env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/example',
      NO_PROXY: '127.0.0.1,localhost,::1',
      no_proxy: '127.0.0.1,localhost,::1',
    });
    await browser.close();
  });

  test('ends nothing when the worker process dies: it tells its owner once, and Chrome and the profile stay as they are', async () => {
    // Arrange
    const w = world();
    const browser = await w.launcher.launch(VIEWPORT);
    let told = 0;
    let over = false;
    browser.onWorkerLost?.(() => {
      told += 1;
    });
    void browser.unexpectedExit.then(() => (over = true));

    // Act — the worker dies without a word (a crash).
    w.workers[0]?.exit(137);
    await Bun.sleep(0);

    // Assert
    expect(told).toBe(1);
    expect(over).toBe(false);
    expect(w.chrome.signals).toEqual([]);
    expect(w.released).toEqual([]);

    // The owner's close then reaps the Chrome the daemon spawned, so none is orphaned, and only then frees the profile.
    await browser.close();
    expect(w.chrome.signals).toEqual(['SIGTERM']);
    expect(w.released).toEqual(['released']);
    expect(told).toBe(1);
  });

  test('starts another worker over the same Chrome, told which page is which and that a secret was typed, never its value', async () => {
    const w = world();
    const browser = await w.launcher.launch(VIEWPORT);
    const closed: string[] = [];
    browser.onPageClosed?.(page => void closed.push(page));
    w.workers[0]?.say('{"type":"page-target","pageId":"pg-1","targetId":"T1"}');
    w.workers[0]?.say('{"type":"page-target","pageId":"pg-2","targetId":"T2"}');
    w.workers[0]?.say('{"type":"page-closed","pageId":"pg-2"}');
    await Bun.sleep(0);
    void browser
      .inputType('pg-1', { kind: 'page', fields: [] } as never, [{ field: 'f', text: 'hunter2' }] as never, false)
      .catch(() => undefined);
    w.workers[0]?.exit(1);
    await Bun.sleep(0);

    await browser.reattach?.();

    expect(w.workerStarts).toHaveLength(2);
    expect(w.workerStarts[1]?.args).toEqual(w.workerStarts[0]?.args ?? []);
    const memory = w.workerStarts[1]?.env.FY_BROWSER_WORKER_MEMORY ?? '';
    expect(JSON.parse(memory)).toEqual({ pages: { T1: 'pg-1' }, serial: PAGE_SERIAL_BLOCK, secrets: true });
    expect(memory).not.toContain('hunter2');
    expect(w.workerStarts[0]?.env).not.toHaveProperty('FY_BROWSER_WORKER_MEMORY');
    expect(w.chrome.signals).toEqual([]);
    // The new one is followed like the first: its page closes are heard, and its death is told.
    let told = 0;
    browser.onWorkerLost?.(() => {
      told += 1;
    });
    w.workers[1]?.say('{"type":"page-closed","pageId":"pg-1"}');
    await Bun.sleep(0);
    w.workers[1]?.exit(1);
    await Bun.sleep(0);
    expect(closed).toEqual(['pg-2', 'pg-1']);
    expect(told).toBe(1);
    await browser.close();
  });

  test('no two workers over one Chrome are given the same page ids, one that never started included', async () => {
    const w = world();
    const browser = await w.launcher.launch(VIEWPORT);
    const serials = (): number[] =>
      w.workerStarts.slice(1).map(({ env }) => JSON.parse(env.FY_BROWSER_WORKER_MEMORY ?? '{}').serial as number);
    for (let worker = 0; worker < 3; worker += 1) {
      w.workers[worker]?.exit(1);
      await Bun.sleep(0);
      await browser.reattach?.();
    }
    expect(serials()).toEqual([1, 2, 3].map(block => block * PAGE_SERIAL_BLOCK));
    await browser.close();
  });

  test('a stop while another worker is being started ends that one too, before the profile is free', async () => {
    const w = world();
    const browser = await w.launcher.launch(VIEWPORT);
    w.workers[0]?.exit(1);
    await Bun.sleep(0);

    const attaching = browser.reattach?.().then(
      () => 'attached',
      () => 'refused',
    );
    const closing = browser.close();

    expect(await attaching).toBe('refused');
    await closing;
    expect(await w.workers[1]?.handle.exited).toBe(0);
    expect(w.released).toEqual(['released']);
  });

  test('escalates to SIGKILL on a Chrome that ignores SIGTERM, and keeps the lease until it is gone', async () => {
    // Arrange
    const w = world({ chromeIgnoresTerm: true });
    const browser = await w.launcher.launch(VIEWPORT);

    // Act
    w.workers[0]?.exit(1);
    await browser.close();

    // Assert
    expect(w.chrome.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(w.released).toEqual(['released']);
  });

  test('closes the worker and reaps Chrome on an ordinary stop', async () => {
    // Arrange
    const w = world();
    const browser = await w.launcher.launch(VIEWPORT);

    // Act
    await browser.close();

    // Assert — the worker was asked to close over its stdin, and Chrome was reaped by the daemon.
    expect(w.workers[0]?.written.join('')).toContain('"method":"close"');
    expect(w.chrome.signals).toEqual(['SIGTERM']);
    expect(w.released).toEqual(['released']);
  });

  test('refuses a pipe launch with the sentence, before leasing the profile or starting anything (GAP: kernel spawn)', async () => {
    // Arrange
    const w = world({ modes: { transport: async () => 'pipe' } });

    // Act + Assert
    await expect(w.launcher.launch(VIEWPORT)).rejects.toThrow(PIPE_TRANSPORT_REFUSAL);
    expect(w.acquired).toEqual([]);
    expect(w.spawned).toEqual([]);
    expect(w.workerStarts).toEqual([]);
  });

  describe('an identity whose profile lives on another machine', () => {
    const remote = (state?: MachineState) =>
      world({
        modes: {
          machine: identity => (identity === 'work' ? 'mac-mini' : undefined),
          ...(state === undefined ? {} : { machineState: () => state }),
        },
      });

    test.each([
      ['unknown', undefined, /"mac-mini", which this daemon does not know/u],
      ['unknown (named by the registry)', 'unknown' as const, /"mac-mini", which this daemon does not know/u],
      ['offline', 'offline' as const, /"mac-mini", which is offline/u],
    ])(
      'refuses a launch on a machine that is %s, naming it, before leasing or starting anything',
      async (_name, state, sentence) => {
        // Arrange
        const w = remote(state);

        // Act + Assert — no silent fallback to this machine: nothing leased, spawned or started.
        await expect(w.launcher.launch(VIEWPORT, 'work')).rejects.toThrow(sentence);
        expect(w.acquired).toEqual([]);
        expect(w.spawned).toEqual([]);
        expect(w.workerStarts).toEqual([]);
      },
    );

    test('refuses with a launch_failed control error that names the identity and the way back to local', async () => {
      // Act
      const error = await remote('offline')
        .launcher.launch(VIEWPORT, 'work')
        .catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(BrowserControlError);
      expect((error as BrowserControlError).message).toContain('The work browser identity');
      expect((error as BrowserControlError).message).toContain('machine: local');
    });

    test('does not touch an identity whose machine is local, absent or another identity', () => {
      // Act + Assert
      expect(machineRefusal('agent', undefined, 'unknown')).toBeUndefined();
      expect(machineRefusal('agent', 'local', 'offline')).toBeUndefined();
      expect(machineRefusal('work', 'mac-mini', 'online')).toBeUndefined();
    });

    test('with no remote machines bound at all, an online-looking machine still refuses in a sentence and starts nothing', async () => {
      // Arrange
      const w = remote('online');

      // Act + Assert
      await expect(w.launcher.launch(VIEWPORT, 'work')).rejects.toThrow(/"mac-mini", which this daemon does not know/u);
      expect(w.acquired).toEqual([]);
    });

    test('the sign-in window never opens on this machine for it, online or not', () => {
      // Act + Assert
      expect(signInRefusal('work', 'mac-mini', 'online')).toContain('sign-in window cannot open here');
      expect(signInRefusal('work', 'mac-mini', 'offline')).toContain('which is offline');
      expect(signInRefusal('work', undefined, 'unknown')).toBeUndefined();
    });
  });

  describe('a browser on a worker machine that is online', () => {
    const PROXY: ResolvedBrowserProxy = {
      setting: { url: 'http://proxy.example:8080', bypass: ['<local>'] },
      credentials: { username: 'u', password: 'p' },
    };

    /** A far end that is the worker program itself: it says ready at once and records what it is sent. */
    function farWorld(answer: 'ok' | { refuse: string } = 'ok', modes: Partial<SessionBrowserModeOptions> = {}) {
      const launches: string[] = [];
      const options: (RemoteOpenOptions | undefined)[] = [];
      const audits: AuditDraft[] = [];
      const far = fakeChild(0);
      const closed: string[] = [];
      const w = world({
        modes: {
          machine: identity => (identity === 'work' ? 'mac-mini' : undefined),
          machineState: () => 'online',
          audit: async draft => void audits.push(draft),
          remote: async (machine, launch, given) => {
            launches.push(`${machine}:${launch}`);
            options.push(given);
            await given?.before?.('fy_device_id_w1');
            if (answer !== 'ok') return { ok: false, sentence: answer.refuse };
            queueMicrotask(() => far.say('{"type":"ready"}'));
            return {
              ok: true,
              process: {
                output: far.handle.stdout,
                write: line => void far.written.push(line),
                close: () => {
                  closed.push('close');
                  far.exit(0);
                },
                ended: far.handle.exited.then(code => ({ code, sentence: 'it ended' })),
              },
            };
          },
          ...modes,
        },
      });
      return { ...w, far, launches, closed, options, audits };
    }

    test('starts nothing here: the daemon decides the launch, the worker machine carries it out, and Chrome stays there', async () => {
      // Arrange
      const w = farWorld('ok', {
        mode: async () => 'window',
        proxy: async () => PROXY,
        stealth: async () => ({ timezone: 'Europe/Berlin' }),
      });

      // Act
      const browser = await w.launcher.launch(VIEWPORT, 'work');

      // Assert — no lease, no Chrome, no local worker; one document went to the machine, and it is a valid launch.
      expect(w.acquired).toEqual([]);
      expect(w.spawned).toEqual([]);
      expect(w.workerStarts).toEqual([]);
      const [machine, ...rest] = (w.launches[0] ?? '').split(':');
      expect(machine).toBe('mac-mini');
      expect(RemoteBrowserLaunchSchema.parse(JSON.parse(rest.join(':')))).toEqual({
        v: 1,
        identity: 'work',
        viewport: VIEWPORT,
        mode: 'window',
        engine: 'chromium',
        stealth: { timezone: 'Europe/Berlin' },
        pagePrefix: 'work-',
        proxy: { url: 'http://proxy.example:8080', bypass: ['<local>'], credentials: { username: 'u', password: 'p' } },
      });
      // A worker machine has no private display: the window is on its own screen.
      expect(browser.onDesktop).toBe(true);
      await browser.close();
      expect(w.closed).toEqual(['close']);
      // The proxy sign-in went only to a worker named by its id, and its record (identity and worker id, no value) came first.
      expect(w.options[0]?.byId).toBe(true);
      expect(w.audits).toEqual([
        {
          event: AUDIT.proxyCredentialSent,
          actor: { kind: 'host' },
          outcome: 'succeeded',
          detail: { identity: 'work', worker: 'fy_device_id_w1' },
        },
      ]);
      expect(JSON.stringify(w.audits)).not.toContain('"p"');
    });

    test('a proxy sign-in is not sent where it cannot be recorded, and a launch without one needs no id and writes no record', async () => {
      // Arrange
      const unrecorded = farWorld('ok', { proxy: async () => PROXY, audit: undefined });

      // Act + Assert
      await expect(unrecorded.launcher.launch(VIEWPORT, 'work')).rejects.toThrow('cannot be recorded here');
      expect(unrecorded.launches).toEqual([]);

      const plain = farWorld();
      await (await plain.launcher.launch(VIEWPORT, 'work')).close();
      expect(plain.options[0]).toEqual({});
      expect(plain.audits).toEqual([]);
    });

    test('a launch with no proxy and no stealth carries neither, and the default identity has no page prefix', async () => {
      // Arrange
      const w = farWorld('ok', { machine: () => 'mac-mini' });

      // Act
      await (await w.launcher.launch(VIEWPORT)).close();

      // Assert
      expect(JSON.parse((w.launches[0] ?? '').slice('mac-mini:'.length))).toEqual({
        v: 1,
        identity: 'agent',
        viewport: VIEWPORT,
        mode: 'headless',
        engine: 'chromium',
      });
    });

    test('a worker that refuses gives its sentence as the launch failure, and nothing starts anywhere else', async () => {
      // Arrange
      const w = farWorld({ refuse: 'Chrome is not installed on this machine.' });

      // Act + Assert
      await expect(w.launcher.launch(VIEWPORT, 'work')).rejects.toThrow('Chrome is not installed on this machine.');
      expect(w.spawned).toEqual([]);
      expect(w.workerStarts).toEqual([]);
    });

    test('a machine that goes offline mid-session ends the browser, tells what was waiting why, and never falls back here', async () => {
      // Arrange
      const w = farWorld();
      const browser = await w.launcher.launch(VIEWPORT, 'work');

      // Act — a request is in flight when the link drops.
      const waiting = browser.navigate('p1', 'https://example.test').catch((caught: unknown) => caught);
      w.far.exit(null);

      // Assert
      expect(((await waiting) as Error).message).toBe('The machine "mac-mini" went offline, so its browser ended.');
      expect(await browser.unexpectedExit).toBe(-1);
      expect(w.spawned).toEqual([]);
      expect(w.acquired).toEqual([]);
    });

    test('files cannot cross the link yet: downloads, PDFs and uploads say so in a sentence naming the machine', async () => {
      // Arrange
      const w = farWorld();
      const browser = await w.launcher.launch(VIEWPORT, 'work');

      // Act + Assert
      for (const attempt of [
        browser.pdf('p1'),
        browser.download('p1', 'd1'),
        browser.upload('p1', { kind: 'ref', ref: 'e1' }, ['/tmp/a'], 'input'),
      ])
        await expect(attempt).rejects.toThrow('This browser runs on the machine "mac-mini"');
      await browser.close();
    });
  });

  test('refuses before leasing when this host has no worker to start, naming the fix', async () => {
    // Arrange
    const refusal = workerCommand({ kind: 'missing', message: 'no worker beside the daemon' }, '/usr/bin/node');
    const w = world({ modes: { workerRefusal: () => ('refused' in refusal ? refusal.refused : undefined) } });

    // Act + Assert
    await expect(w.launcher.launch(VIEWPORT)).rejects.toThrow('no worker beside the daemon');
    expect(w.acquired).toEqual([]);
    expect(w.spawned).toEqual([]);
  });
});

describe('a stealth identity’s launch', () => {
  const DISPLAY = { display: async () => ':77', authority: () => '/fake/x11/cookie', close: async () => undefined };

  test('is a real window on the private display with the hygiene switches, the exit’s zone and language, and a worker told so — whatever Browser mode says', async () => {
    // Arrange — Browser mode is headless; the identity is stealth, with the zone and language its proxy exit gave.
    const w = world({
      modes: {
        mode: async () => 'headless',
        display: DISPLAY,
        stealth: async () => ({ timezone: 'Europe/Berlin', locale: 'de-DE' }),
      },
    });

    // Act
    const browser = await w.launcher.launch(VIEWPORT);

    // Assert
    const chrome = w.spawned[1];
    expect(chrome?.args).toContain('--disable-blink-features=AutomationControlled');
    expect(chrome?.args).toContain('--lang=de-DE');
    expect(chrome?.args.some(argument => argument.startsWith('--headless'))).toBe(false);
    expect(chrome?.args).toContain('--ozone-platform=x11');
    expect(chrome?.options?.env).toMatchObject({
      DISPLAY: ':77',
      XAUTHORITY: '/fake/x11/cookie',
      TZ: 'Europe/Berlin',
      LANGUAGE: 'de_DE',
    });
    expect(w.workerStarts[0]?.env).toMatchObject({ FY_BROWSER_WORKER_STEALTH: '1' });
    await browser.close();
  });

  const NOT_STEALTH: readonly [string, SessionBrowserModeOptions['stealth']][] = [
    ['no answer at all', undefined],
    ['an answer that cannot be read', async () => await Promise.reject(new Error('unreadable'))],
  ];
  test.each(NOT_STEALTH)(
    'leaves a launch that is not one byte for byte as it was (%s): no switch, no zone, headless, the stock worker',
    async (_name, stealth) => {
      // Arrange
      const w = world({
        modes: { mode: async () => 'headless', display: DISPLAY, ...(stealth === undefined ? {} : { stealth }) },
      });

      // Act
      const browser = await w.launcher.launch(VIEWPORT);

      // Assert
      const chrome = w.spawned[1];
      expect(chrome?.args).toContain('--headless=new');
      expect(chrome?.args.some(argument => /AutomationControlled|^--lang=|^--accept-lang=/u.test(argument))).toBe(
        false,
      );
      expect(chrome?.options?.env).not.toHaveProperty('TZ');
      expect(chrome?.options?.env).not.toHaveProperty('LANGUAGE');
      expect(w.workerStarts[0]?.env).not.toHaveProperty('FY_BROWSER_WORKER_STEALTH');
      await browser.close();
    },
  );

  test('keeps the machine’s own zone and language when its proxy gave no exit to match', async () => {
    const w = world({ modes: { display: DISPLAY, stealth: async () => ({}) } });

    const browser = await w.launcher.launch(VIEWPORT);

    expect(w.spawned[1]?.args).toContain('--disable-blink-features=AutomationControlled');
    expect(w.spawned[1]?.options?.env).not.toHaveProperty('TZ');
    expect(w.spawned[1]?.args.some(argument => argument.startsWith('--lang='))).toBe(false);
    await browser.close();
  });
});

describe('the worker program', () => {
  test('runs the compiled worker directly, and the source entry under Node with the type-transform flags', () => {
    expect(workerCommand({ kind: 'executable', path: '/opt/fy/fyd-browser-worker' }, '/usr/bin/node')).toEqual({
      program: '/opt/fy/fyd-browser-worker',
      args: [],
    });
    expect(workerCommand({ kind: 'source', entry: '/src/main.ts' }, '/usr/bin/node')).toEqual({
      program: '/usr/bin/node',
      args: ['--experimental-transform-types', '--no-warnings', '/src/main.ts'],
    });
    expect(workerCommand({ kind: 'source', entry: '/src/main.ts' }, undefined)).toHaveProperty('refused');
  });
});

describe('the agent browser’s clipboard, by where its window is drawn', () => {
  test('answers shared, asking the worker nothing, for a real window on a desktop (the computer’s own clipboard)', async () => {
    const w = world({ modes: { mode: async () => 'window', platform: 'darwin' } });
    const browser = await w.launcher.launch(VIEWPORT);

    const read = await browser.copyClipboard('pg-1');

    expect(read).toEqual({ ok: false, reason: 'shared' });
    // Not one request about the clipboard reached the worker.
    expect(w.workers[0]?.written.join('')).not.toContain('clipboardRead');
    await browser.close();
  });

  test('says its windows are on a person’s desktop only where they are: what keeps Ferretry from closing it', async () => {
    const desktop = async (mode: 'window' | 'headless', platform: NodeJS.Platform): Promise<boolean | undefined> => {
      const browser = await world({ modes: { mode: async () => mode, platform } }).launcher.launch(VIEWPORT);
      await browser.close();
      return browser.onDesktop;
    };
    expect(await desktop('window', 'darwin')).toBe(true);
    expect(await desktop('headless', 'darwin')).toBe(false);
    expect(await desktop('headless', 'linux')).toBe(false);
  });
});
