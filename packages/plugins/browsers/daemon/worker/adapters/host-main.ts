import { secretMemoryRefusal } from '@ferretry/kernel/worker';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { existsSync, writeSync } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { arch, homedir, platform } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex, Readable } from 'node:stream';
import { CDP_PIPE_FROM_CHROME_FD, CDP_PIPE_TO_CHROME_FD } from '../cdp-pipe.ts';
import { UNDER_A_YES } from '../elsewhere.ts';
import { type HostChild, type HostPipe, type HostPorts, type RunningHost, startHost } from '../host.ts';
import { startUnderYes } from '../under-yes.ts';

/** The real ports of the browser host: this machine's processes, files, clock and stdio. The only place that names them. */

const env = process.env as Readonly<Record<string, string | undefined>>;

/** Where this machine keeps browser profiles and staged files: the worker's own state, never the daemon's. */
export const stateDirectory = (
  host: { readonly platform: NodeJS.Platform; readonly home: string } = { platform: platform(), home: homedir() },
): string =>
  join(
    env.FYW_STATE ??
      (host.platform === 'darwin'
        ? join(host.home, 'Library', 'Application Support', 'fyw')
        : join(env.XDG_STATE_HOME ?? join(host.home, '.local', 'state'), 'fyw')),
    'browsers',
  );

/** How long one `/json/version` probe may take: Chrome announced the port, so a healthy one answers at once. */
const DEBUGGER_PROBE_MS = 2_000;
/** `/json/version` is a few hundred bytes; a Chrome that sends more is not answering it. */
const DEBUGGER_ANSWER_BYTES = 64 * 1024;

/**
 * Asks `/json/version` once, and ends the request the moment `signal` aborts or the deadline passes: a Chrome that accepted the
 * connection and never answers cannot hold the host. The request is destroyed, not abandoned. It is `node:http` rather than
 * `fetch` so a DOM library that replaced the global abort classes (a test process) cannot make the probe refuse its own signal.
 */
const probeDebugger = async (port: number, signal: AbortSignal): Promise<string | undefined> =>
  await new Promise<string | undefined>(resolve => {
    let over = false;
    const stop = (): void => end(undefined);
    const timer = setTimeout(stop, DEBUGGER_PROBE_MS);
    const call = request({ host: '127.0.0.1', port, path: '/json/version', method: 'GET' }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > DEBUGGER_ANSWER_BYTES) return end(undefined);
        chunks.push(chunk);
      });
      response.once('error', stop);
      response.once('end', () => {
        try {
          const answer = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { webSocketDebuggerUrl?: unknown };
          end(typeof answer.webSocketDebuggerUrl === 'string' ? answer.webSocketDebuggerUrl : undefined);
        } catch {
          end(undefined);
        }
      });
    });
    function end(value: string | undefined): void {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      call.destroy();
      resolve(value);
    }
    call.once('error', stop);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    call.end();
  });

/** How often a leader's group is asked whether any member is left. */
const GROUP_POLL_MS = 50;

/** Whether any process still belongs to the group. Not being allowed to ask is not an answer: that counts as present. */
const groupPresent = (group: number): boolean => {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * The worker that started this host may give it a pipe (the descriptor this names) to tell which process groups the host leaves
 * behind it: `+<pgid>` once Chrome's group exists, `-<pgid>` once it is confirmed gone. If this host is killed, the worker signals
 * the groups still named and waits for them to end before it says the browser is over. Absent, nothing is told.
 */
const groupReports = (): ((line: string) => void) => {
  const fd = Number(env.FYW_GROUPS_FD);
  if (!Number.isInteger(fd) || fd < 3) return () => undefined;
  return line => {
    try {
      writeSync(fd, `${line}\n`);
    } catch {
      // The worker is gone: its pipe has nobody to tell.
    }
  };
};

function child(
  program: string,
  args: readonly string[],
  environment: Readonly<Record<string, string>>,
  stdout: boolean,
  group = false,
  devtools: 'none' | 'own' | HostPipe = 'none',
): HostChild {
  // A group leader: a signal then reaches every process Chrome started, not only its first.
  const run = spawn(program, [...args], {
    env: { ...environment },
    stdio: ['pipe', 'pipe', 'pipe', ...(devtools === 'none' ? [] : (['pipe', 'pipe'] as const))],
    detached: group,
  });
  const [out, err] = [run.stdout as Readable, run.stderr as Readable];
  const stream = stdout ? out : err;
  // The pipe nobody reads is drained, or a chatty child would block on it.
  (stdout ? err : out).resume();
  // The same two numbers on both sides: what the worker writes on the one goes to Chrome's, what Chrome writes on the other comes back.
  const ends =
    devtools === 'none'
      ? undefined
      : {
          toChrome: run.stdio[CDP_PIPE_TO_CHROME_FD] as unknown as Duplex,
          fromChrome: run.stdio[CDP_PIPE_FROM_CHROME_FD] as unknown as Duplex,
        };
  for (const end of ends === undefined ? [] : [ends.toChrome, ends.fromChrome]) end.on('error', () => undefined);
  if (ends !== undefined && typeof devtools === 'object') {
    ends.toChrome.pipe(devtools.toChrome);
    devtools.fromChrome.pipe(ends.fromChrome);
  }
  stream.setEncoding('utf8');
  const leader = new Promise<number | null>(resolve => run.once('close', code => resolve(code)));
  run.once('error', () => undefined);
  const pgid = run.pid;
  let exited = leader;
  if (group && pgid !== undefined) {
    const report = groupReports();
    // Told in the same turn as the spawn, so no await lies between a running Chrome and its record.
    report(`+${pgid}`);
    // The leader closing is not the group ending: a member can outlive it without holding its pipes. The group is retracted, and
    // the child is "exited", only once no member is left to be confirmed; until then the worker keeps the group for its sweep.
    exited = leader.then(async code => {
      while (groupPresent(pgid)) await new Promise(resolve => setTimeout(resolve, GROUP_POLL_MS));
      report(`-${pgid}`);
      return code;
    });
  }
  return {
    output: stream as unknown as AsyncIterable<string>,
    ...(ends === undefined || devtools !== 'own' ? {} : { devtools: ends }),
    write: text => void run.stdin?.write(text),
    exited,
    kill: signal => {
      try {
        if (group && run.pid !== undefined) process.kill(-run.pid, signal);
        else run.kill(signal);
      } catch {
        // The group is already gone.
      }
    },
  };
}

/** This program as the browser worker: the compiled worker is its own command; a source checkout runs the script under the same runtime. */
const workerCommand = (): readonly string[] =>
  basename(process.execPath).startsWith('fyd-browser-worker')
    ? [process.execPath]
    : [process.execPath, ...process.execArgv, process.argv[1] ?? ''];

/** The lock file holds the pid of the process that owns the profile: a few digits, so a bounded read. */
const LOCK_READ_BYTES = 32;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Takes the identity's profile: one process at a time, a lock whose owner is gone is taken over. */
async function lease(directory: string): ReturnType<HostPorts['lease']> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, '.fyw-lock');
  const taken = 'This browser identity is already running on this machine.';
  const take = async (): Promise<boolean> => {
    try {
      const file = await open(lock, 'wx', 0o600);
      await file.writeFile(String(process.pid));
      await file.close();
      return true;
    } catch {
      return false;
    }
  };
  if (!(await take())) {
    // A lock whose owner is gone is stale; one whose owner lives is a Chrome that may be on this profile.
    const file = await open(lock, 'r').catch(() => undefined);
    const read = await file?.read(Buffer.alloc(LOCK_READ_BYTES), 0, LOCK_READ_BYTES, 0);
    await file?.close();
    const owner = Number(read?.buffer.subarray(0, read.bytesRead).toString('utf8'));
    if (Number.isInteger(owner) && owner > 0 && alive(owner)) return taken;
    await rm(lock, { force: true });
    if (!(await take())) return taken;
  }
  return { path: directory, release: async () => await rm(lock, { force: true }) };
}

/** This machine's real ports for the browser host. */
export const hostPorts = (): HostPorts => ({
  environment: env,
  platform: platform(),
  arch: arch(),
  root: process.getuid?.() === 0,
  stateDirectory: stateDirectory(),
  exists: existsSync,
  which: (name, path) =>
    (path ?? env.PATH ?? '')
      .split(':')
      .filter(directory => directory !== '')
      .map(directory => join(directory, name))
      .find(candidate => existsSync(candidate)),
  version: async program =>
    await new Promise<string>((resolve, reject) => {
      const run = spawn(program, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      run.stdout.on('data', chunk => (out += String(chunk)));
      run.once('error', reject);
      run.once('close', code =>
        code === 0 && out.trim() !== '' ? resolve(out.trim()) : reject(new Error('Chrome did not report a version')),
      );
    }),
  lease,
  stage: async identity => {
    const directory = join(stateDirectory(), '.stage', identity);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return directory;
  },
  startChrome: (program, args, environment, piped) =>
    child(program, args, environment, false, true, piped === true ? 'own' : 'none'),
  startWorker: (args, environment, over) =>
    child(workerCommand()[0] ?? '', [...workerCommand().slice(1), ...args], environment, true, false, over?.devtools),
  freePort: async () =>
    await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        server.close(() =>
          typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port')),
        );
      });
    }),
  debuggerUrl: probeDebugger,
  sleep: async ms => void (await new Promise(resolve => setTimeout(resolve, ms))),
  now: Date.now,
  say: record => void process.stdout.write(`${JSON.stringify(record)}\n`),
  pass: text => void process.stdout.write(text),
});

export async function runBrowserHost(
  protect = secretMemoryRefusal,
  /** What stands after `--host`. */
  word?: string,
): Promise<void> {
  // Before constructing a reader: even a rejected first line can carry a complete sign-in.
  const refusal = protect();
  if (refusal !== undefined) {
    process.stdout.write(JSON.stringify({ type: 'fatal', error: refusal }) + '\n');
    process.exitCode = 2;
    return;
  }
  // `--host` with nothing after it: a profile of the owner's. A word this program does not know starts nothing.
  if (word !== undefined && word !== UNDER_A_YES) {
    const error = 'The browser program on this computer is older than its worker. Update Ferretry there.';
    process.stdout.write(JSON.stringify({ type: 'fatal', error }) + '\n');
    process.exitCode = 2;
    return;
  }
  // Its first words, before anything is read: a program from before this list does not say them, and then the worker opens nothing with it.
  if (word === UNDER_A_YES) process.stdout.write(JSON.stringify({ type: 'list', list: UNDER_A_YES }) + '\n');
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const first = await iterator.next();
  const ports = hostPorts();
  // The stop handling exists BEFORE Chrome does: a stop during the up-to-20 s startup must reach it, or Chrome is left running.
  const abort = new AbortController();
  let running: RunningHost | undefined;
  const stop = (): void => {
    abort.abort();
    running?.stop();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);
  // The daemon going away (stdin ending) and a broken stdout pipe are both the end of the browser, never a crash that leaves Chrome.
  lines.once('close', stop);
  process.stdout.on('error', stop);
  const start = word === UNDER_A_YES ? startUnderYes : startHost;
  const host = first.done ? undefined : await start(ports, first.value, abort.signal);
  if (host === undefined) {
    process.exitCode = 2;
    process.exit();
  }
  running = host;
  if (abort.signal.aborted) host.stop();
  // What the daemon sends next are the worker's own request lines, passed on untouched; its end is the browser's end.
  void (async () => {
    for await (const line of { [Symbol.asyncIterator]: () => iterator }) host.toWorker(`${line}\n`);
    host.stop();
  })();
  process.exitCode = await host.ended;
  process.exit();
}
