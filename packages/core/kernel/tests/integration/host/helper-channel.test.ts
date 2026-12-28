/**
 * `kernel.helperChannel` over the REAL machine (Linux): a real Unix socket opened through `bun:ffi`, real processes, real
 * `/proc` reads, a real sealed run folder. The stand-in for docker is a `sh` the test spawns and names with `parent()`;
 * the helper is a child of it, found through the run folder's `bin/` link (so it is the bound program, this runtime's own
 * binary, run under the name `docker-credential-fy`). Every path docker is given goes THROUGH the daemon's descriptor of
 * the run folder (`folder.anchored`). A peer the channel must refuse is a REAL peer: a sibling, the test itself, a copy of
 * the program, a child with a loader or runtime variable, a helper whose link was replaced after the seal.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readdirSync,
  readlinkSync,
  writeSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoundProgram, HelperChannel, HelperRefusal, ScratchDirectory } from '../../../contract/ports.ts';
import { hostProcessFacts, type ProcessFactsReader } from '../../../host/adapters/process-facts.ts';
import { helperChannelPort } from '../../../host/helper-channel.ts';
import { scratchPort } from '../../../host/scratch.ts';
import { helperClientSource } from '../../support/helper-channel-client.ts';

const SERVER = 'https://index.docker.io/v1/';
const REPLY = '{"ServerURL":"x","Username":"u","Secret":"s"}';
const CONFIG = '{"credHelpers":{"https://index.docker.io/v1/":"fy"}}';
const NAME = 'docker-credential-fy';
const uid = process.getuid?.() ?? -1;
const facts = hostProcessFacts();

let work: string;
let client: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-hc-'));
  client = join(work, 'client.ts');
  // The helper: connect to HELPER_SOCKET, then by HELPER_MODE send the line (send), one byte at a time (slow) or nothing (silent).
  writeFileSync(client, helperClientSource);
});

const statOf = (path: string) => statSync(path, { bigint: true });
const bound = (program: string): BoundProgram => ({
  program,
  identity: { device: statOf(program).dev, inode: statOf(program).ino },
  check: { argv: [], expected: '' },
  verify: async () => true,
});
const HELPER = bound(realpathSync(process.execPath));

interface Rig {
  readonly folder: ScratchDirectory;
  readonly channel: HelperChannel;
  readonly refused: HelperRefusal[];
  readonly calls: { reason: HelperRefusal; count: number }[];
  readonly answered: string[];
}
const open: ScratchDirectory[] = [];
const channels: HelperChannel[] = [];
afterEach(async () => {
  for (const channel of channels.splice(0)) await channel.close();
  for (const folder of open.splice(0)) await folder.close();
});

interface RigOptions {
  max?: 1 | 2 | 3 | 4;
  deadlineMs?: number;
  reader?: ProcessFactsReader;
  parentWaitMs?: number;
  connectionMs?: number;
  sealed?: boolean;
  /** Make the run folder inside this folder (through TMPDIR), so a test can swap the folder it lives in. */
  under?: string;
  /** The bound helper program (default: this runtime's own binary, always verifying). */
  helper?: BoundProgram;
  /** The daemon's own uid as the channel is told it (default: the real one). */
  uid?: number;
  /** The clock the seal's tick wait reads (default: this machine's). */
  now?: () => number;
}

/** A run folder as the caller writes it, a channel over it and, unless told not to, the seal. */
async function rig(
  options: RigOptions = {},
  answer: () => Promise<Uint8Array | undefined> = async () => new TextEncoder().encode(REPLY),
): Promise<Rig> {
  const before = process.env.TMPDIR;
  if (options.under !== undefined) process.env.TMPDIR = options.under;
  const folder = await scratchPort('fy-hc-')
    .open()
    .finally(() => {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    });
  open.push(folder);
  const refused: HelperRefusal[] = [];
  const calls: { reason: HelperRefusal; count: number }[] = [];
  const answered: string[] = [];
  const channel = await helperChannelPort({
    uid: options.uid ?? uid,
    facts: options.reader ?? facts,
    ...(options.parentWaitMs === undefined ? {} : { parentWaitMs: options.parentWaitMs }),
    ...(options.connectionMs === undefined ? {} : { connectionMs: options.connectionMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  }).open(folder, {
    helper: options.helper ?? HELPER,
    server: SERVER,
    maxDeliveries: options.max ?? 1,
    deadlineMs: options.deadlineMs ?? 30_000,
    arguments: [NAME, client],
    environment: [
      { name: 'PATH', value: folder.anchored('bin') },
      { name: 'HELPER_SOCKET', value: folder.anchored('h.sock') },
      { name: 'HELPER_LINE' },
      { name: 'HELPER_MODE' },
      { name: 'PWD' },
    ],
    refused: (reason, count) => {
      refused.push(reason);
      calls.push({ reason, count });
    },
  });
  channels.push(channel);
  // The entry docker finds is a link to the channel's OWN descriptor of the bound program, never to a path.
  await folder.makeDirectory('bin');
  await folder.symlink(`bin/${NAME}`, channel.program);
  await folder.makeDirectory('docker-config');
  await folder.makeDirectory('home');
  channel.serve(async request => {
    answered.push(request.server);
    return await answer();
  });
  if (options.sealed !== false) await seal(channel);
  return { folder, channel, refused, calls, answered };
}

const seal = async (channel: HelperChannel): Promise<void> =>
  await channel.seal({
    directories: ['bin', 'docker-config'],
    helper: `bin/${NAME}`,
    files: [{ rel: 'docker-config/config.json', bytes: new TextEncoder().encode(CONFIG) }],
    unsealed: ['home'],
  });

interface DockerOptions {
  line?: string;
  mode?: 'send' | 'slow' | 'silent' | 'deaf';
  env?: Record<string, string>;
  /** Run this program (by absolute path) instead of the one the link names. */
  program?: string;
  /** Run the helper this many times, one after another (default 1), or this many at once. */
  times?: number;
  parallel?: boolean;
  /** After all of them ended, the same docker runs the helper once more as an ordinary `send` (the parent can be named only once). */
  thenOne?: boolean;
}

/** A stand-in for docker (a `sh`) whose child runs the helper against the channel; its stdout is what the helper got. */
function dockerWith(rig: Rig, options: DockerOptions = {}): { readonly docker: number; readonly got: Promise<string> } {
  const run = options.program === undefined ? `${NAME} "$@"` : `"${options.program}" "$@"`;
  const times = options.times ?? 1;
  const body = options.parallel
    ? `for i in ${Array.from({ length: times }, (_, i) => i).join(' ')}; do ${run} & done; wait`
    : Array.from({ length: times }, () => run).join('; ');
  const tail = options.thenOne ? `; HELPER_MODE=send ${run}` : '';
  const child = Bun.spawn(['/bin/sh', '-c', `${body}${tail}; exit 0`, 'sh', client], {
    env: {
      PATH: rig.folder.anchored('bin'),
      HELPER_SOCKET: rig.channel.path,
      HELPER_LINE: options.line ?? `get ${SERVER}`,
      HELPER_MODE: options.mode ?? 'send',
      ...options.env,
    },
    stdout: 'pipe',
    stderr: 'ignore',
    stdin: 'ignore',
  });
  rig.channel.parent({ pid: child.pid });
  return { docker: child.pid, got: new Response(child.stdout).text() };
}

/**
 * A docker stand-in that stays alive, named as the parent; the test then connects as something that is not its child. `exec` makes the
 * `sleep` THE process: where `sh` is dash (Ubuntu) `sh -c 'sleep 30'` forks it, and ending the `sh` left the `sleep` running for 30 s.
 */
function idleDocker(channel: HelperChannel): () => void {
  const child = Bun.spawn(['/bin/sh', '-c', 'exec sleep 30'], { stdout: 'ignore', stderr: 'ignore' });
  channel.parent({ pid: child.pid });
  return () => child.kill();
}

/** This test process connects and sends `payload` (or nothing), then holds the connection `holdMs` before it ends. */
async function raw(channel: HelperChannel, payload: string | undefined, holdMs: number): Promise<void> {
  const socket = await Bun.connect({ unix: channel.path, socket: { data() {}, error() {}, close() {} } }).catch(
    () => undefined,
  );
  if (payload !== undefined) socket?.write(payload);
  await Bun.sleep(holdMs + 100);
  socket?.end();
}

/** The same program started by THIS test, not by the docker stand-in: a sibling of the helper. */
async function sibling(rig: Rig, line: string): Promise<string> {
  const child = Bun.spawn([process.execPath, client], {
    env: { HELPER_SOCKET: rig.channel.path, HELPER_LINE: line, HELPER_MODE: 'send' },
    stdout: 'pipe',
    stderr: 'ignore',
  });
  return await new Response(child.stdout).text();
}

/**
 * What a helper printed once its connection ENDED, or 'still open' if it did not within 5 s: the proof that the channel closed the
 * descriptor, not only that it told a refusal (a peer that is still connected prints nothing and keeps waiting).
 */
const endedWithin5s = async (docker: { readonly got: Promise<string> }): Promise<string> =>
  await Promise.race([docker.got, Bun.sleep(5000).then(() => 'still open')]);

const eventually = async (done: () => boolean, ms = 5000): Promise<void> => {
  for (let waited = 0; !done() && waited < ms; waited += 20) await Bun.sleep(20);
};

describe('the right peer', () => {
  test('a child of the named parent, running the bound program, gets the bytes once', async () => {
    const r = await rig();
    expect(await dockerWith(r).got).toBe(REPLY);
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual([]);
  });

  test('the delivery cap really holds: the second get of the same helper gets nothing', async () => {
    const r = await rig({ max: 1 });
    expect(await dockerWith(r, { times: 2 }).got).toBe(REPLY);
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual(['deliveries']);
  });

  test('a cap of two serves two and refuses the third', async () => {
    const r = await rig({ max: 2 });
    expect(await dockerWith(r, { times: 3 }).got).toBe(REPLY + REPLY);
    expect(r.refused).toEqual(['deliveries']);
  });

  test('a sibling that is not a child of the named parent never reaches the cap, and is refused as its parent', async () => {
    const r = await rig({ max: 1 });
    const stop = idleDocker(r.channel);
    expect(await sibling(r, `get ${SERVER}`)).toBe('');
    stop();
    expect(r.answered).toEqual([]);
  });

  test('list, store and erase are answered with nothing and never reach the answer', async () => {
    for (const verb of ['list', 'store', 'erase']) {
      const r = await rig();
      expect(await dockerWith(r, { line: verb }).got).toBe('');
      expect(r.answered).toEqual([]);
      expect(r.refused).toEqual([]);
    }
  });

  test('an attested get before serve() is recorded as unserved and does not use up the delivery', async () => {
    const r = await rig();
    r.channel.serve(undefined as never);
    const first = dockerWith(r);
    expect(await first.got).toBe('');
    expect(r.refused).toEqual(['unserved']);
  });
});

describe('a peer the channel refuses gets nothing and is told by reason code', () => {
  test('a sibling of the helper (same user, same program, not a child of the named parent)', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    expect(await sibling(r, `get ${SERVER}`)).toBe('');
    stop();
    expect(r.refused).toEqual(['parent']);
    expect(r.answered).toEqual([]);
  });

  test('a peer that connects before the parent is named, and the parent never is: early', async () => {
    const r = await rig({ parentWaitMs: 50 });
    expect(await sibling(r, `get ${SERVER}`)).toBe('');
    expect(r.refused).toEqual(['early']);
  });

  test('SWAPPED HELPER: a copy of the program at another inode, run by the right parent, gets nothing', async () => {
    const swapped = join(work, 'swapped');
    copyFileSync(process.execPath, swapped);
    chmodSync(swapped, 0o755);
    const r = await rig();
    expect(await dockerWith(r, { program: swapped }).got).toBe('');
    expect(r.refused).toEqual(['executable']);
    expect(r.answered).toEqual([]);
  });

  test('every environment name outside the list refuses: a loader, the runtime’s own, anything', async () => {
    for (const name of [
      'LD_LIBRARY_PATH',
      'LD_PRELOAD',
      'GLIBC_TUNABLES',
      'BUN_OPTIONS',
      'BUN_BE_BUN',
      'NODE_OPTIONS',
      'SOMETHING',
    ]) {
      const r = await rig();
      expect(await dockerWith(r, { env: { [name]: name === 'BUN_BE_BUN' ? '1' : '' } }).got).toBe('');
      expect(r.refused).toEqual(['environment']);
      expect(r.answered).toEqual([]);
    }
  });

  test('another argument list refuses: an extra argument', async () => {
    const r = await rig();
    const child = Bun.spawn(['/bin/sh', '-c', `${NAME} "$@" extra; exit 0`, 'sh', client], {
      env: {
        PATH: r.folder.anchored('bin'),
        HELPER_SOCKET: r.channel.path,
        HELPER_LINE: `get ${SERVER}`,
        HELPER_MODE: 'send',
      },
      stdout: 'pipe',
    });
    r.channel.parent({ pid: child.pid });
    expect(await new Response(child.stdout).text()).toBe('');
    expect(r.refused).toEqual(['arguments']);
  });

  test('PID REUSE: a named parent whose start time is not the one recorded at spawn', async () => {
    let reads = 0;
    const lying: ProcessFactsReader = {
      read: async pid => {
        const real = await facts.read(pid);
        // The first look is the one `parent()` records; a later look at the same pid sees a younger process.
        reads += 1;
        return real === undefined || reads === 1 ? real : { ...real, startedAt: real.startedAt + 1 };
      },
    };
    const r = await rig({ reader: lying });
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['reused']);
  });

  test('a peer whose facts cannot be read is refused, never assumed', async () => {
    const blind: ProcessFactsReader = { read: async () => undefined };
    const r = await rig({ reader: blind });
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['unreadable']);
  });

  test('a get for another server is refused as the server, and gets nothing', async () => {
    const r = await rig({ max: 3 });
    expect(await dockerWith(r, { line: 'get https://evil.example/v1/' }).got).toBe('');
    expect(r.refused).toEqual(['server']);
    expect(r.answered).toEqual([]);
  });

  test('a request that is not a request is refused as such', async () => {
    const r = await rig();
    expect(await dockerWith(r, { line: 'nonsense' }).got).toBe('');
    expect(r.refused).toEqual(['request']);
  });
});

describe('connections: judged before a byte is read, one time limit, a few at once, all ended by close', () => {
  test('a wrong peer is closed at once, before it has sent a thing', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    const socket = await Bun.connect({ unix: r.channel.path, socket: { data() {}, error() {}, close() {} } });
    // It says nothing at all. The connection's own limit is 5 s, so a refusal as `parent` inside the 1.5 s the test waits can only
    // come from a daemon that judged first (one that read first would end it as `timeout` at 5 s). The elapsed time is in realworld.
    await eventually(() => r.refused.length > 0, 1500);
    socket.end();
    stop();
    expect(r.refused).toEqual(['parent']);
  });

  test('a right peer that sends one byte at a time is let go at the one total limit', async () => {
    const r = await rig({ connectionMs: 400 });
    const docker = dockerWith(r, { mode: 'slow' });
    expect(await docker.got).toBe('');
    expect(r.refused).toEqual(['timeout']);
    expect(r.answered).toEqual([]);
  });

  test('an answer that never settles is waited for only until the connection’s limit', async () => {
    const r = await rig({ connectionMs: 400 }, () => new Promise<never>(() => undefined));
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['timeout']);
  });

  test('at most 8 connections are open: the rest are refused as busy, and close() ends every open one', async () => {
    // Neither the connection limit nor the deadline is near (2 min): only close() can end the silent helpers.
    const r = await rig({ connectionMs: 120_000, deadlineMs: 120_000 });
    const docker = dockerWith(r, { mode: 'silent', times: 10, parallel: true });
    await eventually(() => r.refused.includes('busy'));
    expect(r.refused).toContain('busy');
    await r.channel.close();
    // Every silent helper saw its connection end and exited: docker's output is complete, within the 5 s this test waits for it.
    expect(await endedWithin5s(docker)).toBe('');
  });

  test('repeated refusals of one code are counted, not told one by one', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    for (let i = 0; i < 40; i += 1) void raw(r.channel, undefined, 0);
    await eventually(() => r.calls.length >= 3);
    await Bun.sleep(600);
    stop();
    expect(r.calls.length).toBeLessThan(16);
    expect(r.calls.every(({ count }) => (count & (count - 1)) === 0)).toBe(true);
    expect(r.calls[0]).toEqual({ reason: r.calls[0]!.reason, count: 1 });
  });

  test('a peer that connects and says nothing, closes at once, or never ends its line is let go with nothing', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    await raw(r.channel, undefined, 0);
    await raw(r.channel, 'x'.repeat(5000), 0);
    // `raw` returns when the peer has been let go; the channel reports each refusal a turn later.
    await eventually(() => r.refused.length >= 2);
    stop();
    expect(r.refused).toEqual(['parent', 'parent']);
    expect(r.answered).toEqual([]);
  });
});

describe('ITEM 4: the one time limit ENDS the connection, with the channel still open', () => {
  const big = async (): Promise<Uint8Array> => new Uint8Array(16 * 1024 * 1024).fill(97);

  for (const mode of ['silent', 'slow', 'deaf'] as const) {
    test(`a ${mode} peer is ended by a 400 ms limit while the channel stays open (the elapsed time is in realworld)`, async () => {
      // The deadline is 2 min: only the 400 ms connection limit can explain the end the test waits 8 s for.
      const r = await rig({ connectionMs: 400, deadlineMs: 120_000 }, big);
      const docker = dockerWith(r, { mode });
      await eventually(() => r.refused.length > 0, 8000);
      expect(r.refused).toEqual(['timeout']);
      expect(r.refused).not.toContain('busy');
      expect(existsSync(r.channel.path)).toBe(true);
      // The 'deaf' client leaves by itself after 4 s and so proves nothing about the descriptor: only the other two are asked.
      if (mode !== 'deaf') expect(await endedWithin5s(docker)).toBe('');
    });
  }

  test('eight silent peers hold eight slots only until the limit: all eight are timed out, none refused as busy', async () => {
    const r = await rig({ connectionMs: 400, deadlineMs: 120_000 });
    const docker = dockerWith(r, { mode: 'silent', times: 8, parallel: true, thenOne: true });
    await eventually(() => r.calls.some(call => call.reason === 'timeout' && call.count === 8), 8000);
    expect(r.calls.some(call => call.reason === 'timeout' && call.count === 8)).toBe(true);
    expect(existsSync(r.channel.path)).toBe(true);
    // The same docker waits for all eight silent helpers to see their descriptor close (they only do when the channel ended
    // the connection), and only then runs a ninth: so it answers at all only if the eight ended, and it is judged and answered on
    // its own, never refused as busy, only if their slots are FREE.
    expect(await endedWithin5s(docker)).not.toBe('still open');
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).not.toContain('busy');
  });

  test('a fact read that never settles is ended by the limit too, and the refusal is a timeout', async () => {
    let docker = -1;
    const hung: ProcessFactsReader = {
      read: async (pid, depth) => {
        const found = await facts.read(pid, depth);
        // Any look at the helper (a child of docker) waits for ever.
        if (found !== undefined && found.parent === docker) return await new Promise<never>(() => undefined);
        return found;
      },
    };
    const r = await rig({ reader: hung, connectionMs: 400, deadlineMs: 120_000 });
    const run = dockerWith(r);
    docker = run.docker;
    await eventually(() => r.refused.length > 0, 8000);
    expect(r.refused).toEqual(['timeout']);
    expect(existsSync(r.channel.path)).toBe(true);
    expect(await endedWithin5s(run)).toBe('');
  });

  test('STAGES: a peer of another uid is never read at all; a peer that is not the parent\u2019s child is never asked for its file, arguments or environment', async () => {
    const asked: string[] = [];
    const spy: ProcessFactsReader = {
      read: async (pid, depth) => {
        asked.push(depth ?? 'full');
        return await facts.read(pid, depth);
      },
    };
    const other = await rig({ uid: uid + 1, reader: spy });
    asked.length = 0;
    expect(await dockerWith(other).got).toBe('');
    expect(other.refused).toEqual(['uid']);
    // Only the parent was read (when it was named), and only for its start time.
    expect(asked.filter(depth => depth !== 'stat')).toEqual([]);

    asked.length = 0;
    const r = await rig({ reader: spy });
    const stop = idleDocker(r.channel);
    expect(await sibling(r, `get ${SERVER}`)).toBe('');
    stop();
    expect(r.refused).toEqual(['parent']);
    expect(asked.filter(depth => depth !== 'stat')).toEqual([]);
  });
});

describe('the sealed run folder', () => {
  test('a folder that was never sealed delivers nothing', async () => {
    const r = await rig({ sealed: false });
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['folder']);
    expect(r.answered).toEqual([]);
  });

  test('SWAP AND SWAP BACK: a folder changed and changed back after the seal delivers nothing', async () => {
    const r = await rig();
    renameSync(`${r.folder.path}/bin`, `${r.folder.path}/bin.x`);
    renameSync(`${r.folder.path}/bin.x`, `${r.folder.path}/bin`);
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['folder']);
    expect(r.answered).toEqual([]);
  });

  test('config.json replaced by a plain file with the same bytes after the seal delivers nothing', async () => {
    const r = await rig();
    unlinkSync(`${r.folder.path}/docker-config/config.json`);
    writeFileSync(`${r.folder.path}/docker-config/config.json`, CONFIG);
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['folder']);
  });

  test('REPLACED HELPER: a link swapped after the seal for a wrapper that hands over to the genuine helper delivers nothing', async () => {
    const r = await rig();
    unlinkSync(`${r.folder.path}/bin/${NAME}`);
    const wrapper = `${r.folder.path}/bin/${NAME}`;
    // Not through `folder.writeFile` (create only, and the point is that it is another process of this user): it runs the
    // right file, so its pid, parent, start time and file would all match; only the folder says it was put there.
    writeFileSync(wrapper, `#!/bin/bash\nexec -a ${NAME} "${HELPER.program}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['folder']);
    expect(r.answered).toEqual([]);
  });

  test('a change made while the caller’s answer is being made delivers nothing (the look after answer)', async () => {
    const folder = { current: undefined as ScratchDirectory | undefined };
    const r = await rig({}, async () => {
      writeFileSync(`${folder.current!.path}/docker-config/added`, 'x');
      return new TextEncoder().encode(REPLY);
    });
    folder.current = r.folder;
    expect(await dockerWith(r).got).toBe('');
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual(['folder']);
  });

  test('the run folder itself renamed away and back after the seal delivers nothing', async () => {
    const r = await rig();
    renameSync(r.folder.path, `${r.folder.path}.moved`);
    renameSync(`${r.folder.path}.moved`, r.folder.path);
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['folder']);
  });

  test('THE FOLDER THE RUN FOLDER LIVES IN IS SWAPPED AND RESTORED AROUND THE START: docker\u2019s child is still the genuine helper', async () => {
    const parent = mkdtempSync(join(work, 'parent-'));
    const r = await rig({ under: parent });
    const name = r.folder.path.slice(parent.length + 1);
    const moved = `${parent}.moved`;
    const evilMarker = join(work, `evil-ran-${Math.random().toString(16).slice(2)}`);
    // Another process of this user moves the parent away and puts a look-alike with the same names in its place.
    renameSync(parent, moved);
    mkdirSync(`${parent}/${name}/bin`, { recursive: true });
    writeFileSync(`${parent}/${name}/bin/${NAME}`, `#!/bin/sh\necho ran > ${evilMarker}\n`);
    chmodSync(`${parent}/${name}/bin/${NAME}`, 0o755);
    try {
      // Docker was given paths through the daemon\u2019s descriptor, so the swapped names change nothing it resolves.
      const got = await dockerWith(r).got;
      expect([got, r.refused]).toEqual([REPLY, []]);
      expect(existsSync(evilMarker)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
      renameSync(moved, parent);
    }
  });

  test('ITEM 1: THE FOLDER ABOVE THE PROGRAM IS SWAPPED BEFORE THE START AND RESTORED BEFORE THE LOOK: the look-alike never runs, the genuine helper does', async () => {
    // The helper lives in a folder this user owns (the `sibling` install). Another process swaps the folder above it for a
    // look-alike, and the look-alike puts the folder back itself, so everything reads as it was when the channel looks.
    const parent = mkdtempSync(join(work, 'above-'));
    const dir = join(parent, 'inst');
    mkdirSync(dir);
    const program = join(dir, 'program');
    copyFileSync(process.execPath, program);
    chmodSync(program, 0o755);
    const own = bound(program);
    const r = await rig({ helper: own });
    const marker = join(work, `decoy-ran-${Math.random().toString(16).slice(2)}`);
    renameSync(dir, `${dir}.away`);
    mkdirSync(dir);
    writeFileSync(
      program,
      `#!/bin/bash\necho ran > ${marker}\n/bin/mv ${dir} ${dir}.decoy\n/bin/mv ${dir}.away ${dir}\nexec -a ${NAME} ${program} "$@"\n`,
    );
    chmodSync(program, 0o755);
    try {
      const got = await dockerWith(r).got;
      expect(existsSync(marker)).toBe(false);
      expect([got, r.refused]).toEqual([REPLY, []]);
    } finally {
      if (existsSync(`${dir}.away`)) {
        rmSync(dir, { recursive: true, force: true });
        renameSync(`${dir}.away`, dir);
      }
    }
  });

  test('ITEM 1: the entry\u2019s text must be exactly the channel\u2019s program path, not the program\u2019s own path', async () => {
    const r = await rig({ sealed: false });
    unlinkSync(`${r.folder.path}/bin/${NAME}`);
    symlinkSync(HELPER.program, `${r.folder.path}/bin/${NAME}`);
    await expect(seal(r.channel)).rejects.toThrow(/not what was sealed/u);
  });

  test('ITEM 1: the program path names the bound file through a descriptor that is close-on-exec, and stays so past the deadline', async () => {
    const r = await rig({ deadlineMs: 150 });
    const program = String(r.channel.program);
    expect(program.startsWith(`/proc/${process.pid}/fd/`)).toBe(true);
    const same = (): boolean => {
      const file = statOf(program);
      return file.dev === HELPER.identity?.device && file.ino === HELPER.identity?.inode;
    };
    expect(same()).toBe(true);
    const fd = program.slice(program.lastIndexOf('/') + 1);
    const flags = /flags:\s*(\d+)/u.exec(readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))?.[1] ?? '0';
    expect(parseInt(flags, 8) & 0o2000000).not.toBe(0);
    // The channel stops listening at its deadline; the caller's close() ends the descriptor, because docker may still run.
    await Bun.sleep(500);
    expect(existsSync(r.channel.path)).toBe(false);
    expect(same()).toBe(true);
    await r.channel.close();
  });

  test('ITEM 2: config.json is served from a sealed memory file: its entry is a link through the daemon\u2019s descriptor, and nothing can change it', async () => {
    const r = await rig();
    const route = readlinkSync(`${r.folder.path}/docker-config/config.json`);
    expect(route.startsWith(`/proc/${process.pid}/fd/`)).toBe(true);
    expect(readFileSync(r.folder.anchored('docker-config/config.json'), 'utf8')).toBe(CONFIG);
    // Another process of this user may OPEN it for writing; it can neither write, nor map it writable, nor shrink or grow it.
    const writer = openSync(route, constants.O_RDWR);
    try {
      expect(() => writeSync(writer, 'x', 0)).toThrow();
      const { mmap } = dlopen('libc.so.6', {
        mmap: {
          args: [FFIType.ptr, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i64],
          returns: FFIType.i64,
        },
      }).symbols;
      expect(mmap(null, 4096n, 3, 1, writer, 0n)).toBe(-1n);
      expect(() => ftruncateSync(writer, 0)).toThrow();
      expect(() => ftruncateSync(writer, 1 << 20)).toThrow();
    } finally {
      closeSync(writer);
    }
    expect(readFileSync(r.folder.anchored('docker-config/config.json'), 'utf8')).toBe(CONFIG);
    expect(await dockerWith(r).got).toBe(REPLY);
  });

  test('ITEM 2: a file already at config.json (its writer may still hold it open) refuses the seal, and nothing is delivered', async () => {
    const r = await rig({ sealed: false });
    const planted = `${r.folder.path}/docker-config/config.json`;
    writeFileSync(planted, CONFIG);
    const writer = openSync(planted, constants.O_RDWR);
    try {
      await expect(seal(r.channel)).rejects.toThrow(/not what was sealed/u);
      expect(await dockerWith(r).got).toBe('');
      expect(r.refused).toEqual(['folder']);
      expect(r.answered).toEqual([]);
    } finally {
      closeSync(writer);
    }
  });

  test('ITEM 2: past the deadline the program path and config.json still name the same files; the caller\u2019s close() ends them', async () => {
    const r = await rig({ deadlineMs: 150 });
    await Bun.sleep(500);
    expect(existsSync(r.channel.path)).toBe(false);
    expect(readFileSync(r.folder.anchored('docker-config/config.json'), 'utf8')).toBe(CONFIG);
    const file = statOf(String(r.channel.program));
    expect([file.dev, file.ino]).toEqual([
      (HELPER.identity as { device: bigint }).device,
      (HELPER.identity as { inode: bigint }).inode,
    ]);
    await r.channel.close();
    expect(() => readFileSync(r.folder.anchored('docker-config/config.json'))).toThrow();
  });

  test('ITEM 3: a name nobody declared, present before the seal, refuses it: in the run folder, in bin, in docker-config', async () => {
    for (const where of ['stray', 'bin/stray', 'docker-config/cli-plugins']) {
      const r = await rig({ sealed: false });
      if (where.endsWith('cli-plugins')) mkdirSync(`${r.folder.path}/${where}`);
      else writeFileSync(`${r.folder.path}/${where}`, 'x');
      await expect(seal(r.channel)).rejects.toThrow(/not what was sealed/u);
      expect(await dockerWith(r).got).toBe('');
      expect(r.refused).toEqual(['folder']);
      expect(r.answered).toEqual([]);
    }
  });

  test('ITEM 3: the caller\u2019s home is declared, and must be an empty real folder', async () => {
    const sealedOk = await rig();
    expect(await dockerWith(sealedOk).got).toBe(REPLY);
    for (const spoil of ['missing', 'not empty', 'a link']) {
      const r = await rig({ sealed: false });
      const home = `${r.folder.path}/home`;
      if (spoil === 'missing') rmSync(home, { recursive: true });
      else if (spoil === 'not empty') writeFileSync(`${home}/x`, 'x');
      else {
        rmSync(home, { recursive: true });
        symlinkSync(work, home);
      }
      await expect(seal(r.channel)).rejects.toThrow(/not what was sealed/u);
    }
  });

  test('ITEM 3: the clock-tick wait has an upper limit that refuses, and does not wait for it', async () => {
    // A clock far behind the run folder\u2019s change times (set back after the write): the wait would be a minute.
    const r = await rig({ sealed: false, now: () => Date.now() - 60_000 });
    const outcome = await Promise.race([
      seal(r.channel).then(
        () => 'sealed',
        (error: Error) => error.message,
      ),
      Bun.sleep(5000).then(() => 'still waiting'),
    ]);
    expect(outcome).toMatch(/clock/u);
  });

  test('seal(): a name that cannot be unsealed is a type error, and a file declared twice or a seal after close is refused', async () => {
    const r = await rig({ sealed: false });
    const base = { directories: ['bin', 'docker-config'], helper: `bin/${NAME}` };
    for (const unsealed of [[''], ['h.sock'], ['a/b'], ['bin']])
      await expect(r.channel.seal({ ...base, files: [], unsealed })).rejects.toThrow(TypeError);
    const file = { rel: 'docker-config/config.json', bytes: new Uint8Array(1) };
    await expect(r.channel.seal({ ...base, files: [file, file], unsealed: ['home'] })).rejects.toThrow(
      /not what was sealed/u,
    );
    await r.channel.close();
    await expect(seal(r.channel)).rejects.toThrow(/closed/u);
  });

  test('seal(): a link to another program or a missing folder are refused', async () => {
    const wrongLink = await rig({ sealed: false });
    unlinkSync(`${wrongLink.folder.path}/bin/${NAME}`);
    symlinkSync('/bin/sh', `${wrongLink.folder.path}/bin/${NAME}`);
    await expect(seal(wrongLink.channel)).rejects.toThrow(/not what was sealed/u);

    const missing = await rig({ sealed: false });
    await expect(
      missing.channel.seal({ directories: ['bin', 'absent'], helper: `bin/${NAME}`, files: [] }),
    ).rejects.toThrow();
    await expect(
      missing.channel.seal({ directories: ['docker-config'], helper: `bin/${NAME}`, files: [] }),
    ).rejects.toThrow(TypeError);
  });

  test('seal() returns only after the clock tick of the newest recorded change time has passed, and only once', async () => {
    const r = await rig({ sealed: false });
    await seal(r.channel);
    const newest = [''].concat(['bin', 'docker-config', `bin/${NAME}`, 'docker-config/config.json']);
    const times = await Promise.all(newest.map(async rel => (await r.folder.identify(rel)).ctimeNs));
    const latest = Number(times.reduce((a, b) => (a > b ? a : b)) / 1_000_000n);
    expect(Date.now() - latest).toBeGreaterThanOrEqual(20);
    await expect(seal(r.channel)).rejects.toThrow(/once/u);
  });
});

describe('the approval is rechecked at delivery', () => {
  test('an answer that says "not found" (the lease no longer holds) writes nothing', async () => {
    const r = await rig({}, async () => undefined);
    expect(await dockerWith(r).got).toBe('');
    expect(r.answered).toEqual([SERVER]);
  });

  test('a close while the answer is being made writes nothing', async () => {
    let release: (() => void) | undefined;
    const r = await rig({}, async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return new TextEncoder().encode(REPLY);
    });
    const docker = dockerWith(r);
    while (release === undefined) await Bun.sleep(5);
    await r.channel.close();
    release();
    expect(await docker.got).toBe('');
    expect(r.refused).toEqual(['closed']);
  });

  test('the answer’s own bytes are wiped once they were written', async () => {
    const bytes = new TextEncoder().encode(REPLY);
    const r = await rig({}, async () => bytes);
    expect(await dockerWith(r).got).toBe(REPLY);
    expect([...bytes].every(byte => byte === 0)).toBe(true);
  });
});

describe('the socket', () => {
  test('is 0600, named through the daemon’s descriptor, and gone after close and after the deadline', async () => {
    const r = await rig();
    expect(String(r.channel.path)).toBe(`${r.folder.anchored()}/h.sock`);
    expect(String(r.channel.path).startsWith(`/proc/${process.pid}/fd/`)).toBe(true);
    expect(realpathSync(join(String(r.channel.path), '..'))).toBe(r.folder.path);
    expect(statSync(r.channel.path).mode & 0o777).toBe(0o600);
    await r.channel.close();
    await r.channel.close();
    expect(existsSync(r.channel.path)).toBe(false);
    // The deadline starts when the channel opens, and opening takes as long as the machine takes: a 50 ms deadline could
    // pass before the rig was even returned. Give it room, then wait for the socket to be gone, not for a fixed time.
    const short = await rig({ deadlineMs: 1_000 });
    for (let waited = 0; existsSync(short.channel.path) && waited < 30_000; waited += 20) await Bun.sleep(20);
    expect(existsSync(short.channel.path)).toBe(false);
    expect(await sibling(short, `get ${SERVER}`)).toBe('');
  });

  test('a failed bind removes nothing that was not made by it', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    writeFileSync(`${folder.path}/h.sock`, 'someone else');
    await expect(
      helperChannelPort({ uid, facts }).open(folder, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
        arguments: [NAME],
        environment: [{ name: 'PATH' }],
        refused: () => undefined,
      }),
    ).rejects.toThrow(/could not bind/u);
    expect(existsSync(`${folder.path}/h.sock`)).toBe(true);
  });

  test('a path longer than a socket address holds is refused with a sentence', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    const deep = {
      ...folder,
      anchored: () => `${folder.path}/${'x'.repeat(100)}/h.sock`,
    } as unknown as ScratchDirectory;
    await expect(
      helperChannelPort({ uid, facts }).open(deep, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
        arguments: [NAME],
        environment: [{ name: 'PATH' }],
        refused: () => undefined,
      }),
    ).rejects.toThrow(/longer than 103 bytes/u);
  });

  test('a folder that is closed cannot be bound', async () => {
    const folder = await scratchPort('fy-hc-').open();
    await folder.close();
    await expect(
      helperChannelPort({ uid, facts }).open(folder, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
        arguments: [NAME],
        environment: [{ name: 'PATH' }],
        refused: () => undefined,
      }),
    ).rejects.toThrow(/closed/u);
  });

  test('a helper that is no longer the bound program, one with no identity, or a deadline out of range, is refused before listening', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    const port = helperChannelPort({ uid, facts });
    const spec = {
      helper: HELPER,
      server: SERVER,
      maxDeliveries: 1 as const,
      deadlineMs: 1000,
      arguments: [NAME],
      environment: [{ name: 'PATH' }],
      refused: () => undefined,
    };
    await expect(port.open(folder, { ...spec, helper: { ...HELPER, verify: async () => false } })).rejects.toThrow(
      /not the one that was bound/u,
    );
    const { identity: _identity, ...nameless } = HELPER;
    await expect(port.open(folder, { ...spec, helper: nameless })).rejects.toThrow(/no identity/u);
    await expect(port.open(folder, { ...spec, deadlineMs: 0 })).rejects.toThrow(RangeError);
    await expect(port.open(folder, { ...spec, deadlineMs: 11 * 60_000 })).rejects.toThrow(RangeError);
    expect(existsSync(`${folder.path}/h.sock`)).toBe(false);
  });

  test('the parent is named once', async () => {
    const r = await rig();
    r.channel.parent({ pid: process.pid });
    expect(() => r.channel.parent({ pid: process.pid })).toThrow(/already has its parent/u);
  });
});

describe('macOS: the channel does not open', () => {
  test('open() refuses with a code and a sentence that says what to use instead, and nothing listens', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    const error = await helperChannelPort({ uid, facts, platform: 'darwin' })
      .open(folder, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
        arguments: [NAME],
        environment: [{ name: 'PATH' }],
        refused: () => undefined,
      })
      .then(
        () => undefined,
        (caught: unknown) => caught as Error & { code?: string },
      );
    expect(error?.code).toBe('linux_only');
    expect(error?.message).toMatch(/Linux only for now/u);
    expect(error?.message).toMatch(/docker login/u);
    expect(existsSync(`${folder.path}/h.sock`)).toBe(false);
  });
});

describe('protections that no other test held (each fails without its line in helper-channel.ts)', () => {
  test('the bound program is re-read from its path at every judgement: a path that no longer verifies is refused as executable', async () => {
    let still = true;
    const r = await rig({ helper: { ...HELPER, verify: async () => still } });
    // The channel opened and sealed while the path still named the bound program; the peer below IS the genuine file.
    still = false;
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['executable']);
    expect(r.answered).toEqual([]);
  });

  test('a peer of another uid than the daemon’s is refused as uid and gets nothing', async () => {
    const r = await rig({ uid: uid + 1 });
    expect(await dockerWith(r).got).toBe('');
    expect(r.refused).toEqual(['uid']);
    expect(r.answered).toEqual([]);
  });

  test('a channel closed at the last look refuses as closed and writes nothing, and the refusal is told', async () => {
    let docker = -1;
    let peerLooks = 0;
    let reached: () => void = () => undefined;
    let letGo: () => void = () => undefined;
    const atThird = new Promise<void>(resolve => {
      reached = resolve;
    });
    const gate = new Promise<void>(resolve => {
      letGo = resolve;
    });
    // The third look at the helper (the one right before the write) is held until the channel has been closed.
    const reader: ProcessFactsReader = {
      read: async (pid, depth) => {
        const found = await facts.read(pid, depth);
        if (found !== undefined && found.parent === docker && (depth ?? 'full') === 'full') {
          peerLooks += 1;
          if (peerLooks === 3) {
            reached();
            await gate;
          }
        }
        return found;
      },
    };
    const r = await rig({ reader });
    const run = dockerWith(r);
    docker = run.docker;
    await atThird;
    await r.channel.close();
    letGo();
    expect(await run.got).toBe('');
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual(['closed']);
  });

  test('the one total limit ends a connection near itself: a slow sender and an answer that never settles, 0.4 s each', async () => {
    // The deadline is 2 min, so only the 400 ms limit can explain a refusal inside the 8 s each part waits.
    const slow = await rig({ connectionMs: 400, deadlineMs: 120_000 });
    const slowRun = dockerWith(slow, { mode: 'slow' });
    await eventually(() => slow.refused.length > 0, 8000);
    expect(slow.refused).toEqual(['timeout']);
    expect(slow.answered).toEqual([]);
    expect(await endedWithin5s(slowRun)).toBe('');

    const waiting = await rig({ connectionMs: 400, deadlineMs: 120_000 }, () => new Promise<never>(() => undefined));
    const waitingRun = dockerWith(waiting);
    await eventually(() => waiting.refused.length > 0, 8000);
    expect(waiting.refused).toEqual(['timeout']);
    expect(await endedWithin5s(waitingRun)).toBe('');
  });
});

describe('ROUND 3', () => {
  test('a socket that cannot be removed is no unhandled rejection at the deadline, and close() closes every descriptor and then still tells its caller', async () => {
    const stray: unknown[] = [];
    const note = (reason: unknown): void => void stray.push(reason);
    process.on('unhandledRejection', note);
    const r = await rig({ deadlineMs: 150 });
    // The run folder can no longer be written to, so the socket file cannot be unlinked.
    chmodSync(r.folder.path, 0o500);
    try {
      await Bun.sleep(600);
      expect(stray).toEqual([]);
      const program = String(r.channel.program);
      const fd = Number(program.slice(program.lastIndexOf('/') + 1));
      await expect(r.channel.close()).rejects.toThrow();
      expect(() => fstatSync(fd)).toThrow();
      // Told once, here: the test's own cleanup must not ask the same closed channel again.
      channels.splice(channels.indexOf(r.channel), 1);
    } finally {
      chmodSync(r.folder.path, 0o700);
      process.off('unhandledRejection', note);
    }
  });

  /** A reader that holds the n-th FULL look at the helper (a child of docker) for `holdMs`, or for ever when `holdMs` is `undefined`. */
  const holding = (nth: number, holdMs: number | undefined, docker: () => number): ProcessFactsReader => {
    let fulls = 0;
    return {
      read: async (pid, depth) => {
        const found = await facts.read(pid, depth);
        if (found !== undefined && found.parent === docker() && (depth ?? 'full') === 'full') {
          fulls += 1;
          if (fulls === nth) {
            if (holdMs === undefined) return await new Promise<never>(() => undefined);
            await Bun.sleep(holdMs);
          }
        }
        return found;
      },
    };
  };

  test('a connection that timed out during its second look uses up no delivery, and answer() is not called', async () => {
    let docker = -1;
    const r = await rig({ reader: holding(2, 900, () => docker), connectionMs: 400 });
    const run = dockerWith(r);
    docker = run.docker;
    expect(await run.got).toBe('');
    await Bun.sleep(1200);
    expect(r.answered).toEqual([]);
    expect(r.refused).toEqual(['timeout']);
  });

  test('when the connection stops while the third look is stuck, the answer is wiped then, not when the look settles', async () => {
    let docker = -1;
    const bytes = new TextEncoder().encode(REPLY);
    const r = await rig({ reader: holding(3, undefined, () => docker), connectionMs: 400 }, async () => bytes);
    const run = dockerWith(r);
    docker = run.docker;
    await eventually(() => r.refused.length > 0, 8000);
    await Bun.sleep(200);
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual(['timeout']);
    expect([...bytes].every(byte => byte === 0)).toBe(true);
    await run.got;
  });

  test('an answer that arrives AFTER the limit is wiped and never written', async () => {
    const bytes = new TextEncoder().encode(REPLY);
    const r = await rig({ connectionMs: 400 }, async () => {
      await Bun.sleep(900);
      return bytes;
    });
    expect(await dockerWith(r).got).toBe('');
    await eventually(() => bytes.every(byte => byte === 0), 4000);
    expect([...bytes].every(byte => byte === 0)).toBe(true);
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual(['timeout']);
  });
});

describe('ROUND 4: nothing stays open when a step fails or the channel is closed in the middle of one', () => {
  const descriptors = (): number => readdirSync('/proc/self/fd').length;
  const memories = (): number =>
    readdirSync('/proc/self/fd').filter(name => {
      try {
        return readlinkSync(`/proc/self/fd/${name}`).includes('memfd:ferretry-sealed');
      } catch {
        return false;
      }
    }).length;

  test('open() that fails after the program was held leaves no descriptor open', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    // A directory where the socket's file must go: the bind fails, after the program was already held.
    await folder.makeDirectory('h.sock');
    const before = descriptors();
    await expect(
      helperChannelPort({ uid, facts }).open(folder, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 30_000,
        arguments: [NAME, client],
        environment: [{ name: 'PATH', value: folder.anchored('bin') }],
        refused: () => undefined,
      }),
    ).rejects.toThrow();
    expect(descriptors()).toBe(before);
  });

  test('close() while seal() is still working leaves no sealed copy and no program descriptor open, and the seal refuses', async () => {
    const before = descriptors();
    const r = await rig({ sealed: false });
    const sealing = seal(r.channel).then(
      () => 'sealed',
      (error: Error) => error.message,
    );
    // Same tick: seal() is waiting for the folder's change time when close() runs.
    await r.channel.close();
    expect(await sealing).toMatch(/closed|sealed copy/u);
    expect(memories()).toBe(0);
    await r.folder.close();
    open.splice(open.indexOf(r.folder), 1);
    expect(descriptors()).toBeLessThanOrEqual(before);
  });
});
