import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { REMOTE_BROWSER_LAUNCH_VERSION } from '../../../contract/index.ts';
import { hostPorts, runBrowserHost, stateDirectory } from '../../../daemon/worker/adapters/host-main.ts';

/**
 * THE BROWSER HOST'S REAL PORTS, on this machine: the processes it spawns, the files it leases and stages, the loopback port
 * it asks for, the clock and the daemon's stdio. Chrome and the browser worker are two small stand-in PROGRAMS (a script that
 * announces a DevTools endpoint and answers `/json/version`; a script that says it is ready and echoes every line), so every
 * port runs for real and no browser is needed. `runBrowserHost` runs in this process with `process.stdin`, `process.stdout`
 * and `process.exit` stood in for, because it is the only reader of all three.
 */

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

const FAKE_CHROME = `#!${process.execPath}
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const mode = existsSync(join(import.meta.dir, 'mode')) ? readFileSync(join(import.meta.dir, 'mode'), 'utf8').trim() : 'serve';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  if (mode === 'no-version') process.exit(1);
  console.log('Google Chrome 131.0.6778.85');
  process.exit(0);
}
const port = Number(args.find(arg => arg.startsWith('--remote-debugging-port='))?.split('=')[1]);
const url = 'ws://127.0.0.1:' + port + '/devtools/browser/abc-123';
// Announced first and served a moment later: the host asks the port before it answers, and must go on asking.
process.stderr.write('DevTools listening on ' + url + '\\n');
setTimeout(() => {
  Bun.serve({ hostname: '127.0.0.1', port, fetch: () => Response.json({ webSocketDebuggerUrl: url }) });
  if (mode === 'quits') setTimeout(() => process.exit(0), 300);
}, 300);
`;

const FAKE_WORKER = `
process.stdout.write(JSON.stringify({ type: 'ready', args: process.argv.slice(2) }) + '\\n');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', text => {
  buffer += text;
  for (let end = buffer.indexOf('\\n'); end >= 0; end = buffer.indexOf('\\n')) {
    process.stdout.write('echo:' + buffer.slice(0, end) + '\\n');
    buffer = buffer.slice(end + 1);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const LAUNCH = JSON.stringify({
  v: REMOTE_BROWSER_LAUNCH_VERSION,
  proxy: null,
  identity: 'work',
  viewport: { width: 800, height: 600 },
  mode: 'headless',
  engine: 'chromium',
});

const roots: string[] = [];
const touched = ['FYW_STATE', 'XDG_STATE_HOME', 'FY_CHROME_BIN', 'PATH'] as const;
const saved = new Map<string, string | undefined>();
const realExecPath = process.execPath;
const realArgv1 = process.argv[1];
const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
let said: string[] = [];
let stdin: PassThrough;

interface World {
  readonly root: string;
  readonly state: string;
  readonly chrome: string;
  readonly profile: string;
}

/** A state folder, a Chrome stand-in named as Chrome must be, and a worker stand-in this program starts as itself. */
async function world(mode = 'serve'): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'ferretry-host-main-'));
  roots.push(root);
  const bin = join(root, 'bin');
  await mkdir(bin);
  const chrome = join(bin, 'google-chrome');
  await writeFile(chrome, FAKE_CHROME);
  await chmod(chrome, 0o755);
  await writeFile(join(bin, 'mode'), mode);
  const worker = join(root, 'worker.mjs');
  await writeFile(worker, FAKE_WORKER);
  process.argv[1] = worker;
  const state = join(root, 'state');
  process.env.FYW_STATE = state;
  process.env.FY_CHROME_BIN = chrome;
  return { root, state, chrome, profile: join(state, 'browsers', 'work') };
}

/** Starts the host over the stand-in stdio; the returned promise rejects with the exit it asked for. */
function start(): Promise<void> {
  // The process-level protection is proved in a child by core-dumps.test.ts; this fixture lends its own stdin to the host.
  const settled = runBrowserHost(() => undefined);
  settled.catch(() => undefined);
  return settled;
}

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; said: ${said.join('')}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

const heard = (needle: string): boolean => said.join('').includes(needle);

async function expectExit(run: Promise<void>, code: number | undefined): Promise<void> {
  const error = await run.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(Exited);
  expect((error as Exited).code).toBe(code);
}

beforeEach(() => {
  for (const key of touched) saved.set(key, process.env[key]);
  said = [];
  stdin = new PassThrough();
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
  spyOn(process.stdout, 'write').mockImplementation(((text: string | Uint8Array) => {
    said.push(String(text));
    return true;
  }) as never);
  spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Exited(code);
  }) as never);
});

afterEach(async () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeAllListeners(signal);
  process.stdout.removeAllListeners('error');
  (process.stdout.write as unknown as { mockRestore: () => void }).mockRestore();
  (process.exit as unknown as { mockRestore: () => void }).mockRestore();
  if (stdinDescriptor === undefined) Reflect.deleteProperty(process, 'stdin');
  else Object.defineProperty(process, 'stdin', stdinDescriptor);
  process.exitCode = 0;
  process.execPath = realExecPath;
  if (realArgv1 !== undefined) process.argv[1] = realArgv1;
  for (const [key, value] of saved) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('browser host — the whole program on this machine', () => {
  test('a word after --host that it does not know starts nothing', async () => {
    const { profile } = await world();
    await runBrowserHost(() => undefined, 'another-kind');
    expect(process.exitCode).toBe(2);
    expect(said.join('')).toBe(
      '{"type":"fatal","error":"The browser program on this computer is older than its worker. Update Ferretry there."}\n',
    );
    expect(existsSync(profile)).toBe(false);
  });

  test('starts Chrome and the worker, passes lines both ways, and frees the profile when the daemon goes away', async () => {
    const { profile, state } = await world();
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await until(() => heard('"type":"ready"'), 'the worker to say it is ready');
    expect(await readFile(join(profile, '.fyw-lock'), 'utf8')).toBe(String(process.pid));
    expect(existsSync(join(state, 'browsers', '.stage', 'work'))).toBe(true);
    const ready = JSON.parse(said.join('').split('\n')[0] ?? '{}') as { args: string[] };
    expect(ready.args[0]).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/abc-123$/u);
    expect(ready.args[1]).toBe(join(state, 'browsers', '.stage', 'work'));

    stdin.write('{"id":"1","method":"ping"}\n');
    await until(() => heard('echo:{"id":"1","method":"ping"}'), 'the request to come back');

    stdin.end();
    await expectExit(run, undefined);
    expect(existsSync(join(profile, '.fyw-lock'))).toBe(false);
    expect(typeof process.exitCode).toBe('number');
  }, 60_000);

  test('a stop signal ends it, a dead owner’s lock is taken over and a compiled worker is its own command', async () => {
    const { root, profile } = await world();
    await mkdir(profile, { recursive: true });
    // A pid that belonged to a process that has finished: nobody lives there.
    const gone = spawnSync('true').pid;
    await writeFile(join(profile, '.fyw-lock'), String(gone));
    const compiled = join(root, 'fyd-browser-worker-stand-in');
    await writeFile(compiled, `#!/bin/sh\nexec "${realExecPath}" "${process.argv[1]}" "$@"\n`);
    await chmod(compiled, 0o755);
    process.execPath = compiled;
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await until(() => heard('"type":"ready"'), 'the worker to say it is ready');
    expect(await readFile(join(profile, '.fyw-lock'), 'utf8')).toBe(String(process.pid));

    process.emit('SIGTERM');
    await expectExit(run, undefined);
    expect(existsSync(join(profile, '.fyw-lock'))).toBe(false);
  }, 60_000);

  test('a lock with nothing readable in it is taken over', async () => {
    const { profile } = await world();
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, '.fyw-lock'), 'not a pid');
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await until(() => heard('"type":"ready"'), 'the worker to say it is ready');

    stdin.end();
    await expectExit(run, undefined);
  }, 60_000);

  test('a profile a live process holds is refused with one sentence and the exit code 2', async () => {
    const { profile } = await world();
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, '.fyw-lock'), String(process.pid));
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await expectExit(run, undefined);

    expect(JSON.parse(said.join('').trim())).toEqual({
      type: 'fatal',
      error: 'This browser identity is already running on this machine.',
    });
    expect(process.exitCode).toBe(2);
    expect(await readFile(join(profile, '.fyw-lock'), 'utf8')).toBe(String(process.pid));
  }, 60_000);

  test('Chrome ending by itself ends the browser, and the worker with it', async () => {
    const { profile } = await world('quits');
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await until(() => heard('"type":"ready"'), 'the worker to say it is ready');
    await expectExit(run, undefined);

    expect(existsSync(join(profile, '.fyw-lock'))).toBe(false);
  }, 60_000);

  test('a Chrome that reports no version is one sentence, and nothing is leased', async () => {
    const { profile } = await world('no-version');
    const run = start();

    stdin.write(`${LAUNCH}\n`);
    await expectExit(run, undefined);

    expect(JSON.parse(said.join('').trim())).toEqual({
      type: 'fatal',
      error: 'Chrome could not be started on this machine.',
    });
    expect(existsSync(profile)).toBe(false);
  }, 60_000);

  test('a daemon that sends no launch at all ends it with the exit code 2', async () => {
    await world();
    const run = start();

    stdin.end();
    await expectExit(run, undefined);

    expect(process.exitCode).toBe(2);
    expect(said.join('')).toBe('');
  }, 60_000);
});

describe('browser host — each real port', () => {
  test('keeps its state in the worker’s own folder: named, in the user’s state folder, or under Application Support', () => {
    process.env.FYW_STATE = '/named/state';
    expect(stateDirectory()).toBe('/named/state/browsers');

    Reflect.deleteProperty(process.env, 'FYW_STATE');
    process.env.XDG_STATE_HOME = '/xdg';
    expect(stateDirectory({ platform: 'linux', home: '/home/me' })).toBe('/xdg/fyw/browsers');

    Reflect.deleteProperty(process.env, 'XDG_STATE_HOME');
    expect(stateDirectory({ platform: 'linux', home: '/home/me' })).toBe('/home/me/.local/state/fyw/browsers');
    expect(stateDirectory({ platform: 'darwin', home: '/Users/me' })).toBe(
      '/Users/me/Library/Application Support/fyw/browsers',
    );
  });

  test('looks a program up on the path it is given, or on its own', async () => {
    const { root } = await world();
    const ports = hostPorts();

    expect(ports.which('google-chrome', join(root, 'bin'))).toBe(join(root, 'bin', 'google-chrome'));
    expect(ports.which('google-chrome', `:${join(root, 'nowhere')}`)).toBeUndefined();
    process.env.PATH = join(root, 'bin');
    expect(hostPorts().which('google-chrome')).toBe(join(root, 'bin', 'google-chrome'));
    Reflect.deleteProperty(process.env, 'PATH');
    expect(hostPorts().which('google-chrome')).toBeUndefined();
  });

  test('reads a program’s version, and refuses one that has none or cannot start', async () => {
    const { root, chrome } = await world();
    const ports = hostPorts();
    const empty = join(root, 'bin', 'chromium');
    await writeFile(empty, '#!/bin/sh\nexit 0\n');
    await chmod(empty, 0o755);

    expect(await ports.version(chrome)).toBe('Google Chrome 131.0.6778.85');
    await expect(ports.version(empty)).rejects.toThrow('Chrome did not report a version');
    await expect(ports.version(join(root, 'bin', 'absent'))).rejects.toThrow();
  });

  test('hands out a loopback port nobody holds', async () => {
    const ports = hostPorts();

    const port = await ports.freePort();

    expect(port).toBeGreaterThan(0);
    await new Promise<void>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => server.close(() => resolve()));
    });
  });

  test('asks a port for Chrome’s debugger address, and has none for one that does not answer that', async () => {
    const ports = hostPorts();
    const signal = new AbortController().signal;
    const answers = [{ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x' }, { webSocketDebuggerUrl: 7 }];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json(answers.shift() ?? {}) });
    try {
      expect(await ports.debuggerUrl(server.port as number, signal)).toBe('ws://127.0.0.1:1/devtools/browser/x');
      expect(await ports.debuggerUrl(server.port as number, signal)).toBeUndefined();
    } finally {
      await server.stop(true);
    }
    expect(await ports.debuggerUrl(await ports.freePort(), signal)).toBeUndefined();
  });

  test('a debugger probe takes no answer that is not JSON, is too large, or arrives after a stop', async () => {
    const ports = hostPorts();
    const bodies = [
      'not json',
      'x'.repeat(70_000),
      JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x' }),
    ];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(bodies.shift() ?? '') });
    try {
      const signal = new AbortController().signal;
      expect(await ports.debuggerUrl(server.port as number, signal)).toBeUndefined();
      expect(await ports.debuggerUrl(server.port as number, signal)).toBeUndefined();
      // Already stopped: nothing is asked of the port at all.
      const stopped = new AbortController();
      stopped.abort();
      expect(await ports.debuggerUrl(server.port as number, stopped.signal)).toBeUndefined();
      expect(bodies).toHaveLength(1);
    } finally {
      await server.stop(true);
    }
  });

  test('a debugger probe that is never answered ends when it is stopped, and ends on its own deadline', async () => {
    const ports = hostPorts();
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Promise<Response>(() => undefined) });
    try {
      // Stopped: ends at once.
      const stop = new AbortController();
      const stopped = ports.debuggerUrl(server.port as number, stop.signal);
      await new Promise(resolve => setTimeout(resolve, 50));
      stop.abort();
      expect(await stopped).toBeUndefined();
      // Never stopped: the probe's own deadline ends it.
      const before = Date.now();
      expect(await ports.debuggerUrl(server.port as number, new AbortController().signal)).toBeUndefined();
      expect(Date.now() - before).toBeGreaterThanOrEqual(1_500);
    } finally {
      await server.stop(true);
    }
  }, 30_000);

  test('tells the worker which group Chrome runs in and when it is gone, and tells nobody when there is no worker to tell', async () => {
    const { root } = await world();
    const ports = hostPorts();
    const program = join(root, 'short.sh');
    await writeFile(program, '#!/bin/sh\nexit 0\n');
    await chmod(program, 0o755);
    const report = join(root, 'groups.txt');
    const fd = openSync(report, 'w');
    const before = process.env.FYW_GROUPS_FD;
    try {
      // Told by descriptor: `+pid` in the turn of the spawn, `-pid` once it is gone.
      process.env.FYW_GROUPS_FD = String(fd);
      const reported = ports.startChrome(program, [], { PATH: process.env.PATH ?? '' });
      await reported.exited;
      await new Promise(resolve => setTimeout(resolve, 20));
      const lines = (await readFile(report, 'utf8')).trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]?.startsWith('+')).toBe(true);
      expect(lines[1]).toBe(`-${(lines[0] ?? '').slice(1)}`);
      // A descriptor that is closed (the worker is gone) is not an error.
      closeSync(fd);
      const orphan = ports.startChrome(program, [], { PATH: process.env.PATH ?? '' });
      expect(await orphan.exited).toBe(0);
      // No descriptor named: nothing is told.
      delete process.env.FYW_GROUPS_FD;
      expect(await ports.startChrome(program, [], { PATH: process.env.PATH ?? '' }).exited).toBe(0);
    } finally {
      if (before === undefined) delete process.env.FYW_GROUPS_FD;
      else process.env.FYW_GROUPS_FD = before;
    }
  }, 30_000);

  test('does not say its group is gone, or exit, while a process of that group outlives the leader', async () => {
    // Arrange: the leader exits and every pipe it held closes; a descendant of the same group, with no pipes, goes on running.
    const { root } = await world();
    const ports = hostPorts();
    const program = join(root, 'leaves-one-behind.sh');
    const descendantFile = join(root, 'descendant.pid');
    await writeFile(
      program,
      `#!/bin/sh\n( trap '' TERM; exec sleep 300 ) >/dev/null 2>&1 </dev/null &\necho $! > ${descendantFile}\nexit 0\n`,
    );
    await chmod(program, 0o755);
    const report = join(root, 'groups-held.txt');
    const fd = openSync(report, 'w');
    const before = process.env.FYW_GROUPS_FD;
    process.env.FYW_GROUPS_FD = String(fd);
    let descendant = 0;
    try {
      // Act
      const chrome = ports.startChrome(program, [], { PATH: process.env.PATH ?? '' });
      let exited = false;
      void chrome.exited.then(() => {
        exited = true;
      });
      await until(
        () => existsSync(descendantFile) && Number(readFileSync(descendantFile, 'utf8')) > 0,
        'the descendant',
      );
      descendant = Number(readFileSync(descendantFile, 'utf8'));
      await new Promise(resolve => setTimeout(resolve, 400));
      // Assert: the leader is gone, but the group is not, so nothing was retracted and nothing has ended.
      expect(exited).toBe(false);
      const held = (await readFile(report, 'utf8')).trim().split('\n');
      expect(held).toHaveLength(1);
      expect(held[0]?.startsWith('+')).toBe(true);
      // A signal to the group still reaches the descendant after the leader is gone.
      chrome.kill('SIGKILL');
      await chrome.exited;
      expect(exited).toBe(true);
      const done = (await readFile(report, 'utf8')).trim().split('\n');
      expect(done).toEqual([held[0] ?? '', `-${(held[0] ?? '').slice(1)}`]);
    } finally {
      if (descendant > 0)
        try {
          process.kill(descendant, 'SIGKILL');
        } catch {
          // Already gone.
        }
      closeSync(fd);
      if (before === undefined) delete process.env.FYW_GROUPS_FD;
      else process.env.FYW_GROUPS_FD = before;
    }
  }, 30_000);

  test('keeps the clock and the sleep honest', async () => {
    const ports = hostPorts();
    const before = ports.now();

    await ports.sleep(20);

    expect(ports.now() - before).toBeGreaterThanOrEqual(15);
  });

  test('runs a process in a group of its own and reaches it with a signal, once and again after it is gone', async () => {
    const { root } = await world();
    const ports = hostPorts();
    const program = join(root, 'chatty.sh');
    await writeFile(program, '#!/bin/sh\necho out\necho err >&2\ntrap "exit 0" TERM\nwhile true; do sleep 0.1; done\n');
    await chmod(program, 0o755);

    const chrome = ports.startChrome(program, [], { PATH: process.env.PATH ?? '' });
    const heardFromIt: string[] = [];
    const reading = (async () => {
      for await (const text of chrome.output) heardFromIt.push(text);
    })();
    chrome.write('anything\n');
    await until(() => heardFromIt.join('').includes('err'), 'the process to speak');
    chrome.kill('SIGTERM');
    expect(await chrome.exited).toBe(0);
    await reading;
    // The group is gone: a second signal finds nobody, and that is not an error.
    chrome.kill('SIGKILL');
  }, 30_000);

  test('stages a private folder for an identity', async () => {
    await world();

    const directory = await hostPorts().stage('work');

    expect(existsSync(directory)).toBe(true);
    expect(directory.endsWith(join('browsers', '.stage', 'work'))).toBe(true);
  });
});

test('dump protection is confirmed before the host reads any stdin, and refusal has a sentence', async () => {
  const previous = process.exitCode;
  const reason = 'Crash dumps are not confirmed off; the sign-in was refused.';
  let reads = 0;
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    get: () => {
      reads += 1;
      throw new Error('must not read a sign-in');
    },
  });
  try {
    await runBrowserHost(() => reason);
    expect(reads).toBe(0);
    expect(said.join('')).toContain(reason);
    expect(process.exitCode).toBe(2);
  } finally {
    process.exitCode = previous;
  }
});

test.skipIf(process.platform !== 'linux')(
  'the real browser-host entry closes piped dumps before its first stdin access',
  () => {
    const entry = new URL('../../../daemon/worker/adapters/host-main.ts', import.meta.url).href;
    const child = Bun.spawnSync(
      [
        process.execPath,
        '--eval',
        `
    import { dlopen, FFIType } from 'bun:ffi';
    import { runBrowserHost } from ${JSON.stringify(entry)};
    let dumpable;
    Object.defineProperty(process,'stdin',{configurable:true,get(){
      const lib=dlopen('libc.so.6',{prctl:{args:[FFIType.i32,FFIType.u64,FFIType.u64,FFIType.u64,FFIType.u64],returns:FFIType.i32}});
      dumpable=lib.symbols.prctl(3,0n,0n,0n,0n);lib.close();throw new Error('stop after the protected read');
    }});
    try { await runBrowserHost(); } catch {}
    console.log(JSON.stringify({dumpable}));
  `,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual({ dumpable: 0 });
  },
);
