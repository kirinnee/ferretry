/**
 * `kernel.helperChannel` over the REAL machine: a real Unix socket opened through `bun:ffi`, real processes, real
 * `/proc` reads (macOS: real `ps`, run by the `kernel-darwin` step). The stand-in for docker is a `sh` the test spawns
 * and names with `parent()`; the helper is a child of it that connects to the socket with the bound program (this
 * runtime's own binary, so a copy of it is a swapped helper at another inode). A peer the channel must refuse is
 * a REAL peer: a sibling, the test itself, a copy of the program, a child with a loader variable in its environment.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoundProgram, HelperChannel, HelperRefusal, ScratchDirectory } from '../../../contract/ports.ts';
import { hostProcessFacts, type ProcessFactsReader } from '../../../host/adapters/process-facts.ts';
import { helperChannelPort } from '../../../host/helper-channel.ts';
import { scratchPort } from '../../../host/scratch.ts';

const SERVER = 'https://index.docker.io/v1/';
const REPLY = '{"ServerURL":"x","Username":"u","Secret":"s"}';
const uid = process.getuid?.() ?? -1;
const facts = hostProcessFacts({ platform: process.platform });

let work: string;
let client: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-hc-'));
  client = join(work, 'client.ts');
  // The helper: connect, send the line it was given, print what comes back until the socket closes.
  writeFileSync(
    client,
    `const out: Uint8Array[] = [];
await Bun.connect({
  unix: process.argv[2]!,
  socket: {
    open(s) { s.write(process.argv[3]! + '\\n'); },
    data(_s, d) { out.push(d); },
    close() { process.stdout.write(Buffer.concat(out)); process.exit(0); },
    error() { process.exit(2); },
  },
}).catch(() => process.exit(3));
`,
  );
});

const bound = (program: string): BoundProgram => ({
  program,
  check: { argv: [], expected: '' },
  verify: async () => true,
});
const HELPER = bound(process.execPath);

interface Rig {
  readonly folder: ScratchDirectory;
  readonly channel: HelperChannel;
  readonly refused: HelperRefusal[];
  readonly answered: string[];
}
const open: ScratchDirectory[] = [];
const channels: HelperChannel[] = [];
afterEach(async () => {
  for (const channel of channels.splice(0)) await channel.close();
  for (const folder of open.splice(0)) await folder.close();
});

async function rig(
  options: { max?: 1 | 2 | 3 | 4; deadlineMs?: number; reader?: ProcessFactsReader; parentWaitMs?: number } = {},
  answer: () => Promise<Uint8Array | undefined> = async () => new TextEncoder().encode(REPLY),
): Promise<Rig> {
  const folder = await scratchPort('fy-hc-').open();
  open.push(folder);
  const refused: HelperRefusal[] = [];
  const answered: string[] = [];
  const channel = await helperChannelPort({
    uid,
    facts: options.reader ?? facts,
    ...(options.parentWaitMs === undefined ? {} : { parentWaitMs: options.parentWaitMs }),
  }).open(folder, {
    helper: HELPER,
    server: SERVER,
    maxDeliveries: options.max ?? 1,
    deadlineMs: options.deadlineMs ?? 30_000,
    refused: reason => refused.push(reason),
  });
  channels.push(channel);
  channel.serve(async request => {
    answered.push(request.server);
    return await answer();
  });
  return { folder, channel, refused, answered };
}

/** A stand-in for docker (a `sh`) whose child runs `program` against the channel; its stdout is what the helper got. */
function dockerWith(
  channel: HelperChannel,
  line: string,
  options: { program?: string; env?: Record<string, string> } = {},
): { readonly docker: number; readonly got: Promise<string> } {
  const child = Bun.spawn(
    ['/bin/sh', '-c', '"$@"; exit 0', 'sh', options.program ?? process.execPath, client, channel.path, line],
    {
      env: { PATH: process.env.PATH ?? '/usr/bin', ...options.env },
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
    },
  );
  channel.parent({ pid: child.pid });
  return { docker: child.pid, got: new Response(child.stdout).text() };
}

/** A docker stand-in that stays alive, named as the parent; the test then connects as something that is not its child. */
function idleDocker(channel: HelperChannel): () => void {
  const child = Bun.spawn(['/bin/sh', '-c', 'sleep 30'], { stdout: 'ignore', stderr: 'ignore' });
  channel.parent({ pid: child.pid });
  return () => child.kill();
}

/** This test process connects and sends `payload` (or nothing), then holds the connection `holdMs` before it ends. */
async function raw(channel: HelperChannel, payload: string | undefined, holdMs: number): Promise<void> {
  const socket = await Bun.connect({ unix: channel.path, socket: { data() {}, error() {}, close() {} } });
  if (payload !== undefined) socket.write(payload);
  await Bun.sleep(holdMs + 100);
  socket.end();
}

/** The same program started by THIS test, not by the docker stand-in: a sibling of the helper. */
async function sibling(channel: HelperChannel, line: string): Promise<string> {
  const child = Bun.spawn([process.execPath, client, channel.path, line], { stdout: 'pipe', stderr: 'ignore' });
  return await new Response(child.stdout).text();
}

describe('the right peer', () => {
  test('a child of the named parent, running the bound program, gets the bytes once', async () => {
    const r = await rig();
    expect(await dockerWith(r.channel, `get ${SERVER}`).got).toBe(REPLY);
    expect(r.answered).toEqual([SERVER]);
    expect(r.refused).toEqual([]);
  });

  test('the delivery cap holds: a second get after the one delivery gets nothing', async () => {
    const r = await rig({ max: 1 });
    const stop = idleDocker(r.channel);
    expect(await sibling(r.channel, `get ${SERVER}`)).toBe('');
    stop();
    expect(r.answered).toEqual([]);
  });

  test('list, store and erase are answered with nothing and never reach the answer', async () => {
    for (const verb of ['list', 'store', 'erase']) {
      const r = await rig();
      expect(await dockerWith(r.channel, verb).got).toBe('');
      expect(r.answered).toEqual([]);
      expect(r.refused).toEqual([]);
    }
  });
});

describe('a peer the channel refuses gets nothing and is told by reason code', () => {
  test('a sibling of the helper (same user, same program, not a child of the named parent)', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    expect(await sibling(r.channel, `get ${SERVER}`)).toBe('');
    stop();
    expect(r.refused).toEqual(['parent']);
    expect(r.answered).toEqual([]);
  });

  test('a peer that connects before the parent is named, and the parent never is: early', async () => {
    const r = await rig({ parentWaitMs: 50 });
    expect(await sibling(r.channel, `get ${SERVER}`)).toBe('');
    expect(r.refused).toEqual(['early']);
  });

  test('SWAPPED HELPER: a copy of the program at another inode, run by the right parent, gets nothing', async () => {
    const swapped = join(work, 'swapped');
    copyFileSync(process.execPath, swapped);
    chmodSync(swapped, 0o755);
    const r = await rig();
    expect(await dockerWith(r.channel, `get ${SERVER}`, { program: swapped }).got).toBe('');
    expect(r.refused).toEqual(['executable']);
    expect(r.answered).toEqual([]);
  });

  test('a loader variable in the helper’s environment: the right file, run with LD_LIBRARY_PATH, gets nothing', async () => {
    const r = await rig();
    expect(await dockerWith(r.channel, `get ${SERVER}`, { env: { LD_LIBRARY_PATH: tmpdir() } }).got).toBe('');
    expect(r.refused).toEqual(['loader']);
  });

  test('PID REUSE: a named parent whose start time is not the one recorded at spawn', async () => {
    let reads = 0;
    const lying: ProcessFactsReader = {
      identityOf: facts.identityOf,
      read: async pid => {
        const real = await facts.read(pid);
        // The first look is the one `parent()` records; a later look at the same pid sees a younger process.
        reads += 1;
        return real === undefined || reads === 1 ? real : { ...real, startedAt: real.startedAt + 1 };
      },
    };
    const r = await rig({ reader: lying });
    expect(await dockerWith(r.channel, `get ${SERVER}`).got).toBe('');
    expect(r.refused).toEqual(['reused']);
  });

  test('a peer whose facts cannot be read is refused, never assumed', async () => {
    const blind: ProcessFactsReader = { identityOf: facts.identityOf, read: async () => undefined };
    const r = await rig({ reader: blind });
    expect(await dockerWith(r.channel, `get ${SERVER}`).got).toBe('');
    expect(r.refused).toEqual(['unreadable']);
  });

  test('a get for another server is refused as the server, and gets nothing', async () => {
    const r = await rig({ max: 3 });
    expect(await dockerWith(r.channel, 'get https://evil.example/v1/').got).toBe('');
    expect(r.refused).toEqual(['server']);
    expect(r.answered).toEqual([]);
  });

  test('a request that is not a request is refused as such', async () => {
    const r = await rig();
    expect(await dockerWith(r.channel, 'nonsense').got).toBe('');
    expect(r.refused).toEqual(['request']);
  });

  test('a peer that connects and says nothing, closes at once, or never ends its line is let go with nothing', async () => {
    const r = await rig();
    const stop = idleDocker(r.channel);
    await raw(r.channel, undefined, 0);
    await raw(r.channel, 'x'.repeat(5000), 0);
    await raw(r.channel, undefined, 2500);
    stop();
    expect(r.refused).toEqual(['parent', 'parent', 'parent']);
    expect(r.answered).toEqual([]);
  });
});

describe('the approval is rechecked at delivery', () => {
  test('an answer that says "not found" (the lease no longer holds) writes nothing', async () => {
    const r = await rig({}, async () => undefined);
    expect(await dockerWith(r.channel, `get ${SERVER}`).got).toBe('');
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
    const docker = dockerWith(r.channel, `get ${SERVER}`);
    while (release === undefined) await Bun.sleep(5);
    await r.channel.close();
    release();
    expect(await docker.got).toBe('');
    expect(r.refused).toEqual(['closed']);
  });
});

describe('the socket', () => {
  test('is 0600, in the scratch folder, and gone after close and after the deadline', async () => {
    const r = await rig();
    expect(String(r.channel.path)).toBe(`${r.folder.path}/h.sock`);
    expect(statSync(r.channel.path).mode & 0o777).toBe(0o600);
    await r.channel.close();
    await r.channel.close();
    expect(existsSync(r.channel.path)).toBe(false);
    const short = await rig({ deadlineMs: 50 });
    await Bun.sleep(300);
    expect(existsSync(short.channel.path)).toBe(false);
    expect(await sibling(short.channel, `get ${SERVER}`)).toBe('');
  });

  test('a path longer than a socket address holds is refused with a sentence', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    await folder.makeDirectory('x'.repeat(100));
    const deep = {
      ...folder,
      path: `${folder.path}/${'x'.repeat(100)}` as ScratchDirectory['path'],
    } as ScratchDirectory;
    await expect(
      helperChannelPort({ uid, facts }).open(deep, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
      }),
    ).rejects.toThrow(/longer than 103 bytes/u);
  });

  test('a folder that does not exist cannot be bound', async () => {
    const folder = await scratchPort('fy-hc-').open();
    await folder.close();
    await expect(
      helperChannelPort({ uid, facts }).open(folder, {
        helper: HELPER,
        server: SERVER,
        maxDeliveries: 1,
        deadlineMs: 1000,
      }),
    ).rejects.toThrow(/could not bind/u);
  });

  test('a helper that is no longer the bound program, or a deadline out of range, is refused before listening', async () => {
    const folder = await scratchPort('fy-hc-').open();
    open.push(folder);
    const port = helperChannelPort({ uid, facts });
    const spec = { helper: HELPER, server: SERVER, maxDeliveries: 1 as const, deadlineMs: 1000 };
    await expect(port.open(folder, { ...spec, helper: { ...HELPER, verify: async () => false } })).rejects.toThrow(
      /not the one that was bound/u,
    );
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
