import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import should from 'should';
import {
  type BrowserDisplayPort,
  NodeBrowserLoginRuntime,
  type XvfbChild,
  XvfbDisplay,
} from '../../../../daemon/worker/control/adapters/login-runtime.ts';
import type { BrowserLoginChild } from '../../../../daemon/worker/control/adapters/login-window.ts';
import { ProcListenerProver } from '../../../../daemon/worker/control/adapters/listener-prover.ts';
import { BrowserControlError } from '../../../../daemon/worker/control/policy.ts';
import { hostListenerProver, REFUSING_FACTS, unprovenListenerProver } from '../../../support/listener-prover.ts';
import { loginProcesses } from '../../../support/process-workers.ts';

/** The window's processes and time on real children (`kernel.spawn` and the clock, as the daemon half binds them). */
const PROCESSES = loginProcesses();

/**
 * The host effects the human login window performs, over real spawns of FAKE executables.
 *
 * NOTHING REAL IS STARTED. Every program this adapter runs is a shell script this test writes into a
 * temp directory and points the adapter at — the same technique `BunTmuxProcess`'s test uses, and the
 * reason every executable here is injected rather than looked up inside the adapter. No X server, no
 * Chrome and no VNC listener is put on the machine running these tests, which matters more than usual:
 * the whole point of the subsystem is that a successful call puts all three on the host.
 *
 * The two readiness probes that CANNOT be faked by a script are exercised against the real thing at a
 * loopback address the test owns: a free port is taken by binding one, and "is the VNC server up" is
 * answered by a listener this test opened and closed — proven, from this host's `/proc`, to be held by
 * the process the runtime was told started it.
 */

const roots: string[] = [];

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ferretry-login-runtime-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A fresh, absent directory for a display's cookie file — the adapter must create it `0700` itself. */
async function x11Directory(): Promise<string> {
  return join(await workspace(), 'x11');
}

/** A script the adapter can spawn for real, with the mode the kernel needs to exec it. */
async function script(root: string, name: string, body: string): Promise<string> {
  const file = join(root, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o700);
  return file;
}

/** A child the test settles by hand: no process, so the readiness rules can be driven exactly. */
function fakeChild(exited: Promise<number>): BrowserLoginChild & { readonly signals: string[] } {
  const signals: string[] = [];
  return {
    pid: 4_242,
    exited,
    signals,
    kill: signal => {
      signals.push(signal);
    },
  };
}

/** A profile folder whose SingletonLock is a LINK with this text and no file behind it, as Chrome makes it. */
async function linkedProfile(root: string, text: string): Promise<string> {
  const profile = await mkdtemp(join(root, 'linked-'));
  await symlink(text, join(profile, 'SingletonLock'));
  return profile;
}

/** A prover that reads a staged process list: `parents` maps each pid to the pid that started it. */
function treeProver(parents: Readonly<Record<number, number>>): ProcListenerProver {
  return new ProcListenerProver({
    ...REFUSING_FACTS,
    pids: async () => Object.keys(parents).map(Number),
    procFile: async (pid, file) => {
      const parent = parents[Number(pid)];
      if (file !== 'stat' || parent === undefined) throw new Error('gone');
      return `${String(pid)} (chrome) S ${String(parent)} 1 1 0 -1`;
    },
  });
}

/** The runtime the lock rows drive: this computer is "host", the started child is pid 4242, a deadline is 7 ms. */
function lockRuntime(
  root: string,
  options: {
    readonly prover?: ProcListenerProver;
    readonly alive?: readonly number[];
    readonly sleep?: () => Promise<void>;
    readonly timeoutMs?: number;
  },
): NodeBrowserLoginRuntime {
  return new NodeBrowserLoginRuntime({
    listenerProver: options.prover ?? unprovenListenerProver(),
    processes: PROCESSES,
    display: fakeDisplay(),
    secretsDirectory: root,
    hostname: 'host',
    isProcessAlive: pid => options.alive?.includes(pid) === true,
    readinessTimeoutMs: options.timeoutMs ?? 7,
    pollIntervalMs: 1,
    now: tickingClock(1),
    sleep: options.sleep ?? noSleep,
  });
}

/** Never resolves: a child that is neither ready nor dead, which is what a deadline is for. */
const running = (): Promise<number> => new Promise<number>(() => undefined);

/** A clock that advances by a fixed step every time it is read, so a deadline is reached in a bounded
 *  number of polls without any wall-clock waiting. */
function tickingClock(stepMs: number): () => number {
  let current = 0;
  return () => {
    current += stepMs;
    return current;
  };
}

/** An Xvfb child whose stdout the test writes, so `-displayfd` can be simulated without a process. */
function fakeXvfb(chunks: readonly string[], options: { readonly error?: boolean } = {}): XvfbChild {
  const signals: string[] = [];
  // Like a real server, it is gone once it is signalled: close() waits for that exit.
  const exit = Promise.withResolvers<number>();
  return {
    pid: 77,
    exited: exit.promise,
    signals,
    kill: signal => {
      signals.push(signal);
      exit.resolve(0);
    },
    stdout: new ReadableStream<Uint8Array>({
      start(controller) {
        if (options.error === true) {
          controller.error(new Error('the display pipe broke'));
          return;
        }
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
  } as XvfbChild & { readonly signals: string[] };
}

const noSleep = async (): Promise<void> => undefined;

describe('XvfbDisplay', () => {
  it('should start a real Xvfb-shaped program, take the display it announces, and close it', async () => {
    // The default spawner is the code path production uses, so it is exercised for real here against a
    // script that behaves the way `-displayfd 1` does: the number, a newline, then a long-lived server.
    // Arrange
    const root = await workspace();
    const record = join(root, 'argv.txt');
    const executable = await script(root, 'Xvfb', `printf '%s\\n' "$@" > '${record}'\nprintf '99\\n'\nsleep 5`);
    const authorityDirectory = join(root, 'x11');
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory,
      executable: () => executable,
      pollIntervalMs: 1,
    });

    try {
      // Act
      const display = await subject.display();
      const again = await subject.display();

      // Assert
      should(display).equal(':99');
      // Memoized: a second caller shares the one X server rather than starting a second.
      should(again).equal(':99');
      const argv = (await readFile(record, 'utf8')).trimEnd().split('\n');
      should(argv.slice(0, -1)).deepEqual([
        '-displayfd',
        '1',
        '-screen',
        '0',
        // The default screen is the protocol's own maximum viewport, so the window can be as large as
        // any browser surface the product supports.
        '1920x1200x24',
        // Nothing off this machine may reach the screen: the VNC listener is the only published door.
        '-nolisten',
        'tcp',
        // Nothing ELSE on this machine may reach it either: the server admits only a client with the cookie.
        '-auth',
      ]);
      should(argv.at(-1)).equal(subject.authority());
      should(dirname(argv.at(-1) ?? '')).equal(authorityDirectory);
    } finally {
      await subject.close();
    }
  });

  it('should take the display even when the server error stream breaks, as a pipe closing with the child does', async () => {
    // The default spawner drains stderr for the child's whole life; a pipe that breaks mid-drain is the normal end
    // of that drain, never a failure of the display. The handle is scripted so the stream error is exact.
    // Arrange
    const root = await workspace();
    const stream = (bytes: string | undefined): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes === undefined) {
            controller.error(new Error('the stderr pipe broke'));
            return;
          }
          controller.enqueue(new TextEncoder().encode(bytes));
          controller.close();
        },
      });
    const started: string[][] = [];
    const exit = Promise.withResolvers<number>();
    const subject = new XvfbDisplay({
      processes: {
        ...PROCESSES,
        spawn: {
          run: PROCESSES.spawn.run,
          start: (program, args) => {
            started.push([program, ...args]);
            return {
              pid: 88,
              stdout: stream('41\n'),
              stderr: stream(undefined),
              write: () => undefined,
              kill: () => exit.resolve(0),
              exited: exit.promise,
              pipes: [],
              closePipes: () => undefined,
            };
          },
        },
      },
      authorityDirectory: join(root, 'x11'),
      executable: () => '/usr/bin/Xvfb',
      pollIntervalMs: 1,
    });

    try {
      // Act
      const display = await subject.display();

      // Assert
      should(display).equal(':41');
      should(started[0]?.[0]).equal('/usr/bin/Xvfb');
    } finally {
      await subject.close();
    }
  });

  it('should keep the cookie file private, encode it for the display it took, and remove it on close', async () => {
    // The script copies the file the moment the server starts, which is the only view of what the
    // SERVER was given: the placeholder entry must already hold the cookie the clients will present.
    // Arrange
    const root = await workspace();
    const seen = join(root, 'seen.bin');
    const executable = await script(
      root,
      'Xvfb',
      `for last; do :; done\ncp "$last" '${seen}'\nprintf '99\\n'\nsleep 5`,
    );
    const authorityDirectory = join(root, 'x11');
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory,
      executable: () => executable,
      pollIntervalMs: 1,
    });
    const display = await subject.display();
    const file = subject.authority() ?? '';

    try {
      // Act
      const entry = new Uint8Array(await readFile(file));
      const given = new Uint8Array(await readFile(seen));

      // Assert
      should(display).equal(':99');
      // The directory is the daemon's alone, and the file in it is readable by nobody else.
      should((await stat(authorityDirectory)).mode & 0o777).equal(0o700);
      should((await stat(file)).mode & 0o777).equal(0o600);
      should(await readdir(authorityDirectory)).deepEqual([basename(file)]);
      // family FamilyWild; empty address; number "99"; MIT-MAGIC-COOKIE-1; then 16 cookie bytes.
      const cookie = entry.slice(-16);
      should(Array.from(entry.slice(0, -16))).deepEqual([
        0xff,
        0xff,
        0x00,
        0x00,
        0x00,
        0x02,
        0x39,
        0x39,
        0x00,
        0x12,
        ...new TextEncoder().encode('MIT-MAGIC-COOKIE-1'),
        0x00,
        0x10,
      ]);
      should(cookie.some(byte => byte !== 0)).be.true();
      // The server started with the same cookie the finished file carries.
      should(Array.from(given.slice(-16))).deepEqual(Array.from(cookie));

      // Act
      await subject.close();

      // Assert
      should(subject.authority()).be.undefined();
      should(await readdir(authorityDirectory)).deepEqual([]);
    } finally {
      await subject.close();
    }
  });

  it.each([
    ['a server that takes a moment to exit on SIGTERM', "trap 'sleep 0.3; exit 0' TERM", 3_000],
    ['a server that ignores SIGTERM and has to be killed', "trap '' TERM", 200],
  ])('should not resolve close until the real server has exited: %s', async (_name, trap, terminateGraceMs) => {
    // The caller's slot and the daemon's shutdown both wait on close(), so a resolved close with the server
    // still alive leaves an X server behind. The pid is the one the display itself spawned (its own child
    // handle), read the instant close resolves — never found again by a later scan of the host.
    // Arrange
    const root = await workspace();
    const executable = await script(root, 'Xvfb', `${trap}\nprintf '99\\n'\nwhile :; do sleep 0.05; done`);
    let pid: number | undefined;
    const subject = new XvfbDisplay({
      processes: {
        ...PROCESSES,
        spawn: {
          run: PROCESSES.spawn.run,
          start: (program, args) => {
            const child = PROCESSES.spawn.start(program, args);
            pid = child.pid;
            return child;
          },
        },
      },
      authorityDirectory: join(root, 'x11'),
      executable: () => executable,
      pollIntervalMs: 5,
      terminateGraceMs,
    });
    await subject.display();
    const alive = (): boolean => {
      try {
        process.kill(pid ?? 0, 0);
        return true;
      } catch {
        return false;
      }
    };
    should(alive()).be.true();

    // Act
    await subject.close();

    // Assert
    should(alive()).be.false();
  });

  it('should mint a different cookie for every display it takes', async () => {
    // Arrange
    const root = await workspace();
    const executable = await script(root, 'Xvfb', `printf '5\\n'\nsleep 5`);
    const first = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: join(root, 'x11'),
      executable: () => executable,
      pollIntervalMs: 1,
    });
    const second = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: join(root, 'x11'),
      executable: () => executable,
      pollIntervalMs: 1,
    });

    try {
      // Act
      await first.display();
      await second.display();

      // Assert
      should(first.authority()).not.equal(second.authority());
      should(
        Buffer.compare(await readFile(first.authority() ?? ''), await readFile(second.authority() ?? '')),
      ).not.equal(0);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('should leave no cookie file behind when the server never comes up', async () => {
    // Arrange
    const root = await workspace();
    const executable = await script(root, 'Xvfb', 'exit 4');
    const authorityDirectory = join(root, 'x11');
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory,
      executable: () => executable,
      pollIntervalMs: 1,
    });

    // Act
    await subject.display().catch(() => undefined);

    // Assert
    should(subject.authority()).be.undefined();
    should(await readdir(authorityDirectory)).deepEqual([]);
  });

  it('should honour an explicit screen size', async () => {
    // Arrange
    const root = await workspace();
    const record = join(root, 'argv.txt');
    const executable = await script(root, 'Xvfb', `printf '%s\\n' "$@" > '${record}'\nprintf '7\\n'\nsleep 5`);
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => executable,
      screen: { width: 800, height: 600 },
      pollIntervalMs: 1,
    });

    try {
      // Act
      const display = await subject.display();

      // Assert
      should(display).equal(':7');
      should(await readFile(record, 'utf8')).match(/800x600x24/);
    } finally {
      await subject.close();
    }
  });

  it('should refuse with a sentence naming what to install when the host has no Xvfb', async () => {
    // Arrange
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => undefined,
    });

    // Act
    const failure = await subject.display().catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceof(BrowserControlError);
    should((failure as BrowserControlError).code).equal('launch_failed');
    should((failure as BrowserControlError).message).match(/Xvfb was not found/);
    // Nothing was taken, so nothing needs releasing.
    await subject.close();
  });

  it('should refuse in the words its owner gives it, when it serves something other than the login window', async () => {
    // Arrange
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => undefined,
      missing: () => 'install Xvfb for a real window',
    });

    // Act
    const failure = await subject.display().catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceof(BrowserControlError);
    should((failure as BrowserControlError).message).equal('install Xvfb for a real window');
  });

  it('should retry rather than replay a failure, once the host can serve one', async () => {
    // The memo is on the promise, so a failed attempt must clear it: an operator who installs Xvfb and
    // tries again should get a display, not the error the first `start` produced.
    // Arrange
    let present = false;
    const root = await workspace();
    const executable = await script(root, 'Xvfb', `printf '3\\n'\nsleep 5`);
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => (present ? executable : undefined),
      pollIntervalMs: 1,
    });

    try {
      // Act
      await should(subject.display()).be.rejectedWith(BrowserControlError);
      present = true;

      // Assert
      should(await subject.display()).equal(':3');
    } finally {
      await subject.close();
    }
  });

  it('should report an Xvfb that died before announcing anything as the launch failure it is', async () => {
    // Arrange
    const root = await workspace();
    const executable = await script(root, 'Xvfb', 'exit 4');
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => executable,
      pollIntervalMs: 1,
    });

    // Act
    const failure = await subject.display().catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceof(BrowserControlError);
    should((failure as BrowserControlError).message).match(/Xvfb exited with status 4/);
  });

  it('should refuse a display number it cannot read, and kill the server that failed to report one', async () => {
    // Three ways the announcement can be unusable while the server is still ALIVE, and all three must
    // end with the child killed rather than left running on a display nothing knows the number of. A
    // live Xvfb is why the deadline is what ends these waits — and why it reports what it learned
    // instead of how long it waited.
    // Arrange
    const closedWithoutNewline = fakeXvfb(['12']);
    const notANumber = fakeXvfb(['bogus\n']);
    const brokenPipe = fakeXvfb([], { error: true });

    // Act
    const outcomes = await Promise.all(
      [closedWithoutNewline, notANumber, brokenPipe].map(async child => {
        const subject = new XvfbDisplay({
          processes: PROCESSES,
          authorityDirectory: await x11Directory(),
          executable: () => '/usr/bin/Xvfb',
          spawn: () => child,
          readinessTimeoutMs: 5,
          pollIntervalMs: 1,
          now: tickingClock(4),
          sleep: noSleep,
        });
        return await subject.display().catch((error: unknown) => error);
      }),
    );

    // Assert
    for (const outcome of outcomes) {
      should(outcome).be.instanceof(BrowserControlError);
      should((outcome as BrowserControlError).message).match(/did not report the display number/);
    }
    for (const child of [closedWithoutNewline, notANumber, brokenPipe]) {
      should((child as XvfbChild & { readonly signals: string[] }).signals).deepEqual(['SIGKILL']);
    }
  });

  it('should give up on an Xvfb that neither announces nor dies, and kill it', async () => {
    // Arrange
    const child = fakeXvfb([]) as XvfbChild & { readonly signals: string[] };
    const hung: XvfbChild = { ...child, stdout: new ReadableStream<Uint8Array>({ start: () => undefined }) };
    const signals: string[] = [];
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => '/usr/bin/Xvfb',
      spawn: () => ({ ...hung, kill: signal => signals.push(signal) }),
      readinessTimeoutMs: 5,
      pollIntervalMs: 1,
      now: tickingClock(4),
      sleep: noSleep,
    });

    // Act
    const failure = await subject.display().catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceof(BrowserControlError);
    should((failure as BrowserControlError).message).match(/Xvfb was not ready within 5ms/);
    should(signals).deepEqual(['SIGKILL']);
  });

  it('should terminate the server it took when the daemon closes it', async () => {
    // Arrange
    const signals: string[] = [];
    const subject = new XvfbDisplay({
      processes: PROCESSES,
      authorityDirectory: await x11Directory(),
      executable: () => '/usr/bin/Xvfb',
      spawn: () => {
        const child = fakeXvfb(['5\n']);
        return {
          ...child,
          kill: signal => {
            signals.push(signal);
            child.kill(signal);
          },
        };
      },
      pollIntervalMs: 1,
      sleep: noSleep,
    });

    // Act
    should(await subject.display()).equal(':5');
    await subject.close();
    await subject.close();

    // Assert
    // SIGTERM once: a second close must not signal a child the first one already released.
    should(signals).deepEqual(['SIGTERM']);
  });
});

/** A display the runtime tests can hand out without an X server behind it. */
function fakeDisplay(): BrowserDisplayPort & { closed: number } {
  const port = {
    closed: 0,
    display: async () => ':9',
    authority: () => '/state/x11/xauthority',
    close: async () => {
      port.closed += 1;
    },
  };
  return port;
}

describe('NodeBrowserLoginRuntime', () => {
  it('should describe this host from its own environment by default', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
    });

    // Assert
    should(subject.platform).equal(process.platform);
    should(subject.environmentSource).equal(process.env);
    should(subject.hostname).be.a.String().and.not.empty();
    should(subject.sshUser).be.a.String().and.not.empty();
    // The clock is the wall clock the window stamps `openedAt` and `expiresAt` from.
    should(subject.now()).be.approximately(Date.now(), 5_000);
  });

  it('should delegate the display it renders on, and release it on close', async () => {
    // Arrange
    const root = await workspace();
    const display = fakeDisplay();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display,
      secretsDirectory: root,
    });

    // Act
    const resolved = await subject.display();
    await subject.close();

    // Assert
    should(resolved).equal(':9');
    should(subject.authority()).equal('/state/x11/xauthority');
    should(display.closed).equal(1);
  });

  it("should give another identity its own screen, taken once and released with that identity's window", async () => {
    // Arrange
    const root = await workspace();
    const shared = fakeDisplay();
    const own: Array<ReturnType<typeof fakeDisplay>> = [];
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: shared,
      identityDisplay: () => {
        const screen = fakeDisplay();
        own.push(screen);
        return screen;
      },
      secretsDirectory: root,
    });

    // Act
    await subject.display('work');
    await subject.display('work');
    await subject.display('play');
    const machines = await subject.display();
    await subject.releaseDisplay('work');
    await subject.releaseDisplay('never-opened');

    // Assert: one screen per identity, never the shared one; releasing closes only that identity's own.
    should(own).have.length(2);
    should(machines).equal(':9');
    should(own.map(screen => screen.closed)).deepEqual([1, 0]);
    should(shared.closed).equal(0);

    // A later close takes the rest, and a failing screen cannot keep the shared one open.
    own[1]!.close = async () => {
      throw new Error('already gone');
    };
    await subject.close();
    should(shared.closed).equal(1);
  });

  it("should prefer the operator's Chrome and otherwise this platform's candidates", async () => {
    // Arrange
    const root = await workspace();
    const override = join(root, 'chrome');
    await writeFile(override, '');
    const base = { display: fakeDisplay(), secretsDirectory: root, platform: 'linux' as const };

    // Act
    const chosen = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      ...base,
      chromeOverride: () => override,
      exists: candidate => candidate === override,
    }).chromeExecutable();
    const discovered = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      ...base,
      exists: candidate => candidate === '/usr/bin/chromium',
    }).chromeExecutable();
    const missing = () =>
      new NodeBrowserLoginRuntime({
        listenerProver: unprovenListenerProver(),
        processes: PROCESSES,
        ...base,
        environmentSource: { PATH: '' },
        exists: () => false,
      }).chromeExecutable();

    // Assert
    should(chosen).equal(override);
    should(discovered).equal('/usr/bin/chromium');
    should(missing).throw(
      'Chrome is not installed on this machine: open Settings, Computer tools (it installs Chrome for you, or shows the line to run), or install Google Chrome or Chromium, or set FY_CHROME_BIN to the path of a Chrome or Chromium program named one of "chrome", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "Google Chrome", "Chromium".',
    );
  });

  it('should name the missing program rather than spawning whatever answers to its name', async () => {
    // Arrange
    const root = await workspace();
    const absent = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
    });
    const present = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      x11vncExecutable: () => '/usr/bin/x11vnc',
      timeoutExecutable: () => '/usr/bin/timeout',
    });

    // Assert
    should(() => absent.x11vncExecutable()).throw(/x11vnc was not found/);
    should(() => absent.timeoutExecutable()).throw(/timeout\(1\) was not found/);
    should(present.x11vncExecutable()).equal('/usr/bin/x11vnc');
    should(present.timeoutExecutable()).equal('/usr/bin/timeout');
  });

  it('should read a real Chrome version, and refuse an answer it cannot use', async () => {
    // A blank or failed version is not cosmetic: the profile store refuses a profile primed by a newer
    // Chrome, so a downgrade must not be able to reuse a profile it can corrupt.
    // Arrange
    const root = await workspace();
    const good = await script(root, 'chrome', "printf 'Google Chrome 130.0.6723.116 \\n'");
    const failing = await script(root, 'broken', 'exit 3');
    const silent = await script(root, 'silent', 'exit 0');
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
    });

    // Act
    const version = await subject.chromeVersion(good);

    // Assert
    should(version).equal('Google Chrome 130.0.6723.116');
    await should(subject.chromeVersion(failing)).be.rejectedWith(/did not report a version \(status 3\)/);
    await should(subject.chromeVersion(silent)).be.rejectedWith(/did not report a version \(status 0\)/);
  });

  it('should spawn with a narrow environment and drop the variables the host does not set', async () => {
    // `browserEnvironment` deliberately produces a SPARSE record, and an absent variable must be absent
    // in the child rather than the string "undefined".
    // Arrange — the spawn has NO base environment: `loginProcesses()` hands the children this process's whole one
    // (the real Xvfb and `--version` runs inherit it), so on a host that sets LANG the "absent" variable would come
    // back from the base, and this test would pass or fail with the machine it ran on.
    const root = await workspace();
    const record = join(root, 'env.txt');
    const executable = await script(
      root,
      'chrome',
      `printf 'HOME=%s\\n' "$HOME" > '${record}'\nprintf 'LANG=[%s]\\n' "$LANG" >> '${record}'`,
    );
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: { ...PROCESSES, spawn: bunSpawn({}) },
      display: fakeDisplay(),
      secretsDirectory: root,
    });

    // Act
    const child = subject.spawn([executable], { HOME: root, LANG: undefined });
    const code = await child.exited;

    // Assert
    should(code).equal(0);
    should(child.pid).be.above(0);
    should(await readFile(record, 'utf8')).equal(`HOME=${root}\nLANG=[]\n`);
  });

  it('should take a port that is genuinely free on loopback', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
    });

    // Act
    const port = await subject.freePort();

    // Assert
    should(port).be.above(0).and.below(65_536);
    // Proof it is free: the test can bind it.
    const server = Bun.listen({ hostname: '127.0.0.1', port, socket: { data: () => undefined } });
    server.stop(true);
  });

  it('should give the VNC server the port the setting names, without looking for a free one', async () => {
    // Arrange
    const root = await workspace();
    const ports = { cdp: 20_004, relay: 20_005, vnc: 20_006 };
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      ports: async () => ({ kind: 'fixed', ports }),
    });

    // Act
    const actual = await subject.freePort();

    // Assert
    should(actual).equal(20_006);
  });

  it('should take a free port when the setting is random', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      ports: async () => ({ kind: 'random' }),
    });

    // Act
    const port = await subject.freePort();

    // Assert
    should(port).be.above(0).and.below(65_536);
  });

  it('should refuse to open the window, in the sentence the setting gave, when its ports cannot be had', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      ports: async () => ({ kind: 'refused', reason: 'uid 999 gets ports outside 1024–32767' }),
    });

    // Act
    const refused = await subject.freePort().catch((error: unknown) => error);

    // Assert
    should(refused).instanceOf(BrowserControlError);
    should((refused as Error).message).equal('uid 999 gets ports outside 1024–32767');
  });

  it('should write the VNC password where only this daemon can read it', async () => {
    // Arrange
    const root = await workspace();
    const directory = join(root, 'browser');
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: directory,
    });

    // Act
    const file = await subject.writePassword('abcd2345');

    // Assert
    should(file).equal(join(directory, 'vnc-password'));
    should(await readFile(file, 'utf8')).equal('abcd2345\n');
    // eslint-disable-next-line no-bitwise
    should((await stat(file)).mode & 0o777).equal(0o600);
    // eslint-disable-next-line no-bitwise
    should((await stat(directory)).mode & 0o777).equal(0o700);
  });

  it('should re-tighten a password file a crashed window left behind', async () => {
    // The mode argument applies only when the file is created, so a leftover file would otherwise keep
    // whatever mode it had.
    // Arrange
    const root = await workspace();
    const directory = join(root, 'browser');
    await mkdir(directory, { recursive: true });
    const stale = join(directory, 'vnc-password');
    await writeFile(stale, 'old\n');
    await chmod(stale, 0o644);
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: directory,
    });

    // Act
    await subject.writePassword('efgh6789');

    // Assert
    // eslint-disable-next-line no-bitwise
    should((await stat(stale)).mode & 0o777).equal(0o600);
    should(await readFile(stale, 'utf8')).equal('efgh6789\n');
  });

  it('should treat a password file x11vnc already deleted as a clean removal', async () => {
    // `-passwdfile rm:` deletes it after reading, so the usual case is a file that is already gone.
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
    });
    const file = await subject.writePassword('ijkl2345');

    // Act
    await subject.removePassword(file);
    await subject.removePassword(file);

    // Assert
    should(await Bun.file(file).exists()).be.false();
  });

  it("should take Chrome's startup link as ready though it leads to no file, as Chrome makes it on Linux", async () => {
    // Chrome's SingletonLock is a LINK "<computer>-<pid>" to no file: a check that follows it never sees it.
    // The link appears during the wait's first poll interval, so this is a wait rather than a check.
    // Arrange
    const root = await workspace();
    const profile = join(root, 'profile');
    await mkdir(profile, { recursive: true });
    let polls = 0;
    const subject = lockRuntime(root, {
      alive: [4242],
      sleep: async () => {
        polls += 1;
        if (polls === 1) await symlink('host-4242', join(profile, 'SingletonLock'));
      },
    });

    // Act
    await subject.waitForChrome(profile, fakeChild(running()), undefined);

    // Assert
    should(polls).equal(1);
  });

  it('should take the link as ready when its pid is a program the started one started', async () => {
    // A wrapper script (Nix's) runs the real Chrome below it: the link names the grandchild, not the child.
    // Arrange
    const root = await workspace();
    const profile = await linkedProfile(root, 'host-6000');
    const subject = lockRuntime(root, { prover: treeProver({ 5000: 4242, 6000: 5000 }), alive: [6000] });

    // Act + Assert
    await subject.waitForChrome(profile, fakeChild(running()), undefined);
  });

  it('should not take a link that names a living program the started one did not start', async () => {
    // Arrange
    const root = await workspace();
    const profile = await linkedProfile(root, 'host-7000');
    const subject = lockRuntime(root, { prover: treeProver({ 5000: 4242 }), alive: [7000] });

    // Act + Assert
    await should(subject.waitForChrome(profile, fakeChild(running()), undefined)).be.rejectedWith(
      /Chrome was not ready within 7ms/,
    );
  });

  it('should not take the link that was lying there before the start, even when its pid lives again', async () => {
    // Arrange: the pid of the old link is alive by chance and is even the started program's own number.
    const root = await workspace();
    const profile = await linkedProfile(root, 'host-4242');
    const subject = lockRuntime(root, { alive: [4242] });

    // Act + Assert
    await should(subject.waitForChrome(profile, fakeChild(running()), 'host-4242')).be.rejectedWith(
      /Chrome was not ready within 7ms/,
    );
    await subject.waitForChrome(profile, fakeChild(running()), 'host-1');
  });

  it('should wait out an old link of a dead program until Chrome replaces it by its own', async () => {
    // Arrange
    const root = await workspace();
    const profile = await linkedProfile(root, 'host-9000');
    let polls = 0;
    const subject = lockRuntime(root, {
      alive: [4242],
      sleep: async () => {
        polls += 1;
        if (polls === 2) {
          await rm(join(profile, 'SingletonLock'));
          await symlink('host-4242', join(profile, 'SingletonLock'));
        }
      },
      timeoutMs: 1_000,
    });

    // Act
    await subject.waitForChrome(profile, fakeChild(running()), 'host-9000');

    // Assert
    should(polls).equal(2);
  });

  it('should not take a link of another computer, a plain file or no link at all, and not throw', async () => {
    // Arrange
    const root = await workspace();
    const other = await linkedProfile(root, 'elsewhere-4242');
    const plain = join(root, 'plain');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'SingletonLock'), '');
    const empty = join(root, 'empty');
    await mkdir(empty, { recursive: true });
    const subject = lockRuntime(root, { alive: [4242] });

    // Act + Assert
    for (const profile of [other, plain, empty]) {
      await should(subject.waitForChrome(profile, fakeChild(running()), undefined)).be.rejectedWith(
        /Chrome was not ready within 7ms/,
      );
    }
  });

  it('should take a living pid as enough where the process tree cannot be read, and a dead one not', async () => {
    // Arrange: no /proc (macOS) \u2014 the links were cleared right before the start, so a living pid is the new Chrome.
    const root = await workspace();
    const living = await linkedProfile(root, 'host-8000');
    const dead = join(root, 'dead');
    await mkdir(dead, { recursive: true });
    await symlink('host-8001', join(dead, 'SingletonLock'));
    const subject = lockRuntime(root, { alive: [8000] });

    // Act + Assert
    await subject.waitForChrome(living, fakeChild(running()), undefined);
    await should(subject.waitForChrome(dead, fakeChild(running()), undefined)).be.rejectedWith(
      /Chrome was not ready within 7ms/,
    );
  });

  it("should read the profile's lock link before the start, and say nothing where there is none", async () => {
    // Arrange
    const root = await workspace();
    const linked = await linkedProfile(root, 'host-31');
    const subject = lockRuntime(root, {});

    // Act + Assert
    should(await subject.chromeLock(linked)).equal('host-31');
    should(await subject.chromeLock(join(root, 'nowhere'))).be.undefined();
  });

  it('should report a Chrome that exited before it started, however it exited', async () => {
    // Both shapes of "not running" must end the wait: a child that exited with a status, and one whose
    // exit could not even be observed. Waiting twenty seconds for a process that is already gone
    // reports a timeout in place of the launch failure the daemon already had.
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      pollIntervalMs: 1,
      sleep: noSleep,
      exists: () => false,
    });

    // Act + Assert
    await should(subject.waitForChrome('/nowhere', fakeChild(Promise.resolve(9)))).be.rejectedWith(
      /Chrome exited with status 9/,
    );
    await should(
      subject.waitForChrome('/nowhere', fakeChild(Promise.reject(new Error('unwatchable')))),
    ).be.rejectedWith(/Chrome exited with status -1/);
  });

  it('should give up on a Chrome that neither starts nor dies', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      readinessTimeoutMs: 7,
      pollIntervalMs: 1,
      now: tickingClock(5),
      sleep: noSleep,
      exists: () => false,
    });

    // Act + Assert
    await should(subject.waitForChrome('/nowhere', fakeChild(running()))).be.rejectedWith(
      /Chrome was not ready within 7ms/,
    );
  });

  it.if(process.platform === 'linux')(
    'should wait until the kernel shows the VNC port is held by the process it started',
    async () => {
      // The proof that cannot be faked by a script, so it runs against a real listener on this host's `/proc`:
      // the test's own process holds the socket, so it stands in as the "x11vnc" the window started.
      // Arrange
      const root = await workspace();
      const subject = new NodeBrowserLoginRuntime({
        listenerProver: unprovenListenerProver(),
        processes: PROCESSES,
        display: fakeDisplay(),
        secretsDirectory: root,
        pollIntervalMs: 1,
      });
      const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => undefined } });
      const vnc = { ...fakeChild(running()), pid: process.pid };

      try {
        // Act + Assert
        await subject.waitForVnc(server.port, vnc);
      } finally {
        server.stop(true);
      }
    },
  );

  it.if(process.platform === 'linux')(
    'should refuse, before the window announces anything, a VNC port another program holds',
    async () => {
      // Arrange: the port was taken before x11vnc (pid 4242, which holds nothing) could bind it.
      const root = await workspace();
      const subject = new NodeBrowserLoginRuntime({
        listenerProver: hostListenerProver(),
        processes: PROCESSES,
        display: fakeDisplay(),
        secretsDirectory: root,
        pollIntervalMs: 1,
      });
      const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => undefined } });

      try {
        // Act + Assert
        await should(subject.waitForVnc(server.port, fakeChild(running()))).be.rejectedWith(
          `port ${String(server.port)} is held by another program (uid ${String(process.getuid?.())}), not this browser — someone may be squatting it; pick another port base or free it`,
        );
      } finally {
        server.stop(true);
      }
    },
  );

  it('should fall back to connecting to the port on a host whose listeners cannot be proven', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      pollIntervalMs: 1,
    });
    const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => undefined } });

    try {
      // Act + Assert
      await subject.waitForVnc(server.port, fakeChild(running()));
    } finally {
      server.stop(true);
    }
  });

  it('should not mistake a closed port for a VNC server that is up', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      readinessTimeoutMs: 3,
      pollIntervalMs: 1,
      now: tickingClock(2),
      sleep: noSleep,
    });
    const port = await subject.freePort();

    // Act + Assert
    await should(subject.waitForVnc(port, fakeChild(running()))).be.rejectedWith(
      /the VNC server was not ready within 3ms/,
    );
  });

  it('should end a child politely, and kill the one that ignores it', async () => {
    // Arrange
    const root = await workspace();
    const subject = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: PROCESSES,
      display: fakeDisplay(),
      secretsDirectory: root,
      terminateGraceMs: 5,
      pollIntervalMs: 1,
      now: tickingClock(4),
      sleep: noSleep,
    });
    const polite = fakeChild(Promise.resolve(0));
    const politeVnc = fakeChild(Promise.resolve(0));
    const unreapable = fakeChild(Promise.reject(new Error('gone but unwatchable')));
    const stubborn = fakeChild(running());
    const stubbornChrome = fakeChild(running());

    // Act
    await subject.terminateChrome(polite);
    await subject.terminateChrome(stubbornChrome);
    await subject.terminateVnc(politeVnc);
    await subject.terminateVnc(unreapable);
    await subject.terminateVnc(stubborn);

    // Assert — Chrome is asked with SIGINT (its orderly shutdown writes what SIGTERM skips), the VNC server with SIGTERM; each is killed after the same grace.
    should(polite.signals).deepEqual(['SIGINT']);
    should(stubbornChrome.signals).deepEqual(['SIGINT', 'SIGKILL']);
    should(politeVnc.signals).deepEqual(['SIGTERM']);
    // A child whose exit cannot be observed is still a child that is not running: it is not killed
    // twice for the crime of being unwatchable.
    should(unreapable.signals).deepEqual(['SIGTERM']);
    should(stubborn.signals).deepEqual(['SIGTERM', 'SIGKILL']);
  });
});
