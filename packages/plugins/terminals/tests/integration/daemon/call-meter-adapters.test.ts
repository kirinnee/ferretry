/** The call meter's adapters, whole: the reader on a made-up /proc folder, the worker's loop with a real sqlite file in a temp folder, and the client with made-up ports. */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretsApi, TailEvent } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, SqliteHandle } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  type CallMeterPorts,
  callMeterClient,
  parseProcessIdentity,
  startCallMeter,
} from '../../../daemon/adapters/call-meter/client.ts';
import { procReads } from '../../../daemon/adapters/call-meter/proc-reads.ts';
import { serveMeter } from '../../../daemon/adapters/call-meter/serve.ts';
import type { FromMeter, ToMeter } from '../../../daemon/adapters/call-meter/wire.ts';
import { RowsStore } from '../../../daemon/lib/call-meter/rows-store.ts';

const SECRET = 'sk-live-TOPSECRET-4242';
const FILE = 'c'.repeat(16);
const dirs: string[] = [];
afterEach(() => {
  setSystemTime(); // the real clock again
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'meter-'));
  dirs.push(d);
  return d;
};
const sqliteFile = (): SqliteHandle => {
  const db = new Database(join(tmp(), 'meter.sqlite'));
  return {
    query: <R>(sql: string, params: readonly unknown[] = []) => db.query(sql).all(...(params as never[])) as R[],
    run: (sql, params = []) => ({ changes: db.query(sql).run(...(params as never[])).changes }),
    transaction: fn => db.transaction(fn)(),
    close: () => db.close(),
  };
};

/** One process of a made-up /proc: the name and the command line both carry the secret. */
function proc(
  root: string,
  pid: number,
  ppid: number,
  start: number,
  children: number[],
  over: { sid?: number; cpu?: number; tasks?: number } = {},
): void {
  for (let t = 0; t < (over.tasks ?? 1); t++)
    mkdirSync(join(root, String(pid), 'task', String(pid + t)), { recursive: true });
  const stat = [
    pid,
    `(${SECRET})`,
    'S',
    ppid,
    0,
    over.sid ?? pid,
    ...Array(7).fill(0),
    over.cpu ?? 7,
    0,
    0,
    0,
    ...Array(4).fill(0),
    start,
  ].join(' ');
  writeFileSync(join(root, String(pid), 'stat'), stat);
  writeFileSync(join(root, String(pid), 'statm'), '100 50 30 0 0 0 0');
  writeFileSync(join(root, String(pid), 'cmdline'), `run\0--token=${SECRET}\0`);
  writeFileSync(join(root, String(pid), 'task', String(pid), 'children'), children.join(' '));
}
const settle = async (ms = 30) => await new Promise(r => setTimeout(r, ms));

describe('what the call meter reads', () => {
  it('reads numbers only, stamps after reading, stamps with the wall clock of its own thread, and refuses a reused pid or a capped tree', async () => {
    const root = tmp();
    writeFileSync(join(root, 'uptime'), '100.00 5.00');
    proc(root, 1, 0, 100, [2, 3], { sid: 1 });
    proc(root, 2, 1, 9_000, [4]);
    proc(root, 3, 1, 9_100, [60], { sid: 1 });
    proc(root, 4, 2, 9_200, [], { sid: 2 });
    proc(root, 60, 3, 9_300, [], { sid: 60 });
    rmSync(join(root, '60', 'task'), { recursive: true }); // a process whose threads cannot be listed has no children
    const reads = procReads(root);
    const before = Date.now();
    const full = await reads.look({ pid: 1, start: 100 });
    expect(full?.procs.map(p => [p.pid, p.sid, p.pages])).toEqual([
      [1, 1, 50],
      [2, 2, 50],
      [3, 1, 50],
      [4, 2, 50],
      [60, 60, 50],
    ]);
    expect(full?.at).toBeGreaterThanOrEqual(before);
    expect(full?.at).toBeLessThanOrEqual(Date.now());
    expect(JSON.stringify(full)).not.toContain(SECRET);
    expect(full?.procs[1]?.startMs).toBeCloseTo((full?.at ?? 0) - 100_000 + 90_000, -1);
    expect(await reads.look({ pid: 1, start: 101 })).toBeUndefined(); // another process now
    expect(await reads.look({ pid: 77, start: 1 })).toBeUndefined(); // gone
    proc(root, 3, 1, 9_100, [], { sid: 1, tasks: 257 }); // more threads than the cap: no look, never a cut tree
    expect(await reads.look({ pid: 1, start: 100 })).toBeUndefined();
    proc(root, 3, 1, 9_100, [], { sid: 1 });
    const many = Array.from({ length: 510 }, (_, i) => 1_000 + i);
    for (const pid of many) proc(root, pid, 1, 9_500, []);
    proc(root, 1, 0, 100, many);
    expect(await reads.look({ pid: 1, start: 100 })).toBeUndefined(); // more processes than the cap
    writeFileSync(join(root, 'uptime'), 'nope');
    expect(await procReads(root).look({ pid: 1, start: 100 })).toBeUndefined();
  });
});

describe('what the worker does with what it is told', () => {
  it('measures a command on a made-up /proc, keeps its row in a real file, and drops what it cannot write or answer', async () => {
    const root = tmp();
    // The clock stands still: the made-up uptime does too, so a look on a busy computer still finds the command where it began.
    const now = Date.now();
    setSystemTime(new Date(now));
    const skew = { ms: 0 }; // the test moves the worker's clock; a look stamps with the standing one
    const reads = { ...procReads(root), clock: () => Date.now() + skew.ms };
    // the uptime and the start ticks put the command's start 9.9 s ago; the agent is pid 1
    writeFileSync(join(root, 'uptime'), '1000.00 5.00');
    const begin = (1000 - 9.9) * 100;
    proc(root, 1, 0, 100, [50], { sid: 1 });
    proc(root, 50, 1, begin, [], { sid: 50, cpu: 700 });
    const store = new RowsStore(sqliteFile());
    const out: FromMeter[] = [];
    let blow = 0;
    const handle = serveMeter(reads, store, m => {
      if (blow > 0 && m.t === 'ticked') {
        blow--;
        throw new Error('the post failed');
      }
      out.push(m);
    });
    // The worker takes one message at a time, in order: its answer means that everything sent before it is done.
    const asked = async (req: number): Promise<FromMeter | undefined> => {
      const answer = () => out.find(m => m.t === 'rows' && m.req === req);
      handle({ t: 'rows', req, ferret: 'f', file: FILE });
      while (answer() === undefined) await settle(1);
      return answer();
    };
    handle({ t: 'root', ferret: 'f', pid: 1, start: 100 });
    handle({ t: 'root', ferret: 'g' }); // a pane that is unknown
    handle({ t: 'start', ferret: 'f', id: SECRET, file: FILE, offset: 3, at: now - 10_000, mode: 'stamped' });
    handle({ t: 'end', ferret: 'f', id: SECRET, at: now - 100, startedAt: now - 9_920 });
    await asked(0);
    proc(root, 1, 0, 100, [], { sid: 1 }); // the command is over
    writeFileSync(join(root, '50', 'stat'), 'gone');
    skew.ms += 1_000; // a look is due
    handle({ t: 'tick', shed: false });
    expect(await asked(1)).toMatchObject({
      t: 'rows',
      req: 1,
      rows: [{ offset: 3, how: 'seen', why: null, cpuMs: 7_000, peakBytes: 50 * 4096 }],
    });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    // a store that fails to write: tried twice, then the rows are dropped and counted
    store.write = () => {
      throw new Error('disk');
    };
    handle({ t: 'start', ferret: 'f', id: 'x', file: FILE, offset: 4, at: now, mode: 'stamped' });
    handle({ t: 'end', ferret: 'f', id: 'x', at: now + 10 });
    handle({ t: 'ended', ferret: 'f', gone: false });
    blow = 1; // a post that throws is answered once more
    skew.ms += 100_000;
    handle({ t: 'tick', shed: false });
    await asked(2);
    expect(out.filter(m => m.t === 'dropped').length).toBeGreaterThan(0);
    // a removed ferret's rows go, a step at a time; a store that cannot read answers nothing
    handle({ t: 'ended', ferret: 'f', gone: true });
    skew.ms += 100_000;
    handle({ t: 'tick', shed: false });
    skew.ms += 100_000;
    handle({ t: 'tick', shed: false });
    store.rows = () => {
      throw new Error('disk');
    };
    expect(await asked(3)).toEqual({ t: 'rows', req: 3, rows: [] });
    expect(store.removeFerret('f')).toBe(false);
  });
});

const call = (id: string, name: string, text = `curl -H "Authorization: ${SECRET}"`, at = Date.now()): TailEvent => ({
  type: 'record',
  record: {
    recordId: id,
    version: { epoch: 1, seq: 1 },
    kind: 'tool-call',
    text,
    tool: { name, id },
    at: instantFromEpochMs(at),
    source: { via: 'transcript', identity: 'b'.repeat(16), offset: 10, length: 99 },
  } as never,
});
const result = (id: string, name: string, startedAt?: string): TailEvent => {
  const e = call(id, name) as { record: { kind: string; startedAt?: string } };
  e.record.kind = 'tool-result';
  if (startedAt !== undefined) e.record.startedAt = startedAt;
  return e as TailEvent;
};

interface Fake {
  posted: ToMeter[];
  exits: (() => void)[];
  starts: number;
  terminated: number;
  failPost: boolean;
  every: (() => void)[];
  waits: [number, () => void][];
  now: number;
  answer?: (m: FromMeter) => void;
}
function ports(over: Partial<CallMeterPorts> = {}): { ports: CallMeterPorts; fake: Fake; warned: string[] } {
  const fake: Fake = {
    posted: [],
    exits: [],
    starts: 0,
    terminated: 0,
    failPost: false,
    every: [],
    waits: [],
    now: 1_000_000,
  };
  const warned: string[] = [];
  return {
    fake,
    warned,
    ports: {
      workers: {
        start: () => {
          fake.starts++;
          return {
            post: m => {
              if (fake.failPost) throw new Error('the worker is ending');
              fake.posted.push(m as ToMeter);
            },
            onMessage: l => {
              fake.answer = m => l(m);
              return () => undefined;
            },
            onExit: l => {
              fake.exits.push(() => l({ code: 1 }));
              return () => undefined;
            },
            terminate: async () => void fake.terminated++,
          };
        },
      },
      clock: {
        nowMs: () => fake.now,
        after: (d, fn) => {
          fake.waits.push([d as number, fn]);
          return () => undefined;
        },
        every: (_, fn) => {
          fake.every.push(fn);
          return () => undefined;
        },
      },
      feed: () => undefined,
      identity: async () => '%3:4242:777',
      shed: () => false,
      live: async () => ['f'],
      warn: s => void warned.push(s),
      ...over,
    },
  };
}
const feedOf =
  (...events: TailEvent[]) =>
  () => ({
    subscribe: async function* () {
      yield { type: 'reset', epoch: 2 } as TailEvent;
      yield { type: 'record', record: { recordId: 'n', version: { epoch: 1, seq: 1 }, kind: 'note' } } as TailEvent;
      yield* events;
    },
  });

describe('what the daemon hands the worker', () => {
  it('hands ids, places and a word for shell tools only, never a call’s text or a tool name, and forgets what is stale or too many', async () => {
    const {
      ports: p,
      fake,
      warned,
    } = ports({
      feed: feedOf(
        call('a', 'Bash', `{"command":"echo ${SECRET}","run_in_background":true}`),
        result('a', 'Bash', '2026-12-22T09:00:00.250Z'),
        call('b', 'Bash'),
        call('r', 'Read'),
        result('r', 'Read'),
        call('x', 'exec_command'),
        call('s', 'exec'),
        call('old', 'Bash', '{}', 1_000_000 - 9_000), // heard 9 s after its own time: a replay
        ...Array.from({ length: 70 }, (_, i) => call(`m${i}`, 'Bash')), // more than 64 open
        result('m69', 'Bash'),
      ),
    });
    const client = callMeterClient(p);
    await client.adopt();
    await settle();
    const modes = fake.posted
      .filter(m => m.t === 'start')
      .slice(0, 4)
      .map(m => (m.t === 'start' ? `${m.id}:${m.mode}` : ''));
    expect(modes).toEqual(['a:stamped', 'b:stamped', 'x:codex', 's:script']);
    expect(fake.posted.some(m => m.t === 'start' && m.id === 'old')).toBe(false);
    expect(fake.posted.filter(m => m.t === 'end').map(m => m.t === 'end' && [m.id, m.startedAt])).toEqual([
      ['a', Date.parse('2026-12-22T09:00:00.250Z')],
      ['m69', undefined],
    ]);
    expect(fake.posted.find(m => m.t === 'root')).toMatchObject({ pid: 4242, start: 777 });
    expect(JSON.stringify(fake.posted)).not.toContain(SECRET);
    expect(warned.filter(w => w.includes('forgot its oldest'))).toHaveLength(1); // said once, not six times
    expect(parseProcessIdentity('%3:abc:1')).toBeUndefined();
    expect(parseProcessIdentity(undefined)).toBeUndefined();
    client.ended('f', false);
    client.close();
  });

  it('forgets a call with no result after six hours and at a relaunch, and asks for the pane again when it may have changed', async () => {
    let identity = '%3:4242:777';
    const { ports: p, fake } = ports({
      identity: async () => identity,
      feed: () => ({
        subscribe: async function* () {
          yield call('a', 'Bash');
          fake.now += 7 * 3_600_000; // six hours and more later
          identity = '%3:4243:778'; // relaunched
          yield call('b', 'Bash', '{}', fake.now);
          yield result('a', 'Bash'); // forgotten at the relaunch: no end
          yield call('c', 'Bash', '{}', fake.now);
          yield call('d', 'Bash', '{}', fake.now);
        },
      }),
    });
    const client = callMeterClient(p);
    await client.adopt();
    await settle();
    expect(fake.posted.filter(m => m.t === 'root')).toHaveLength(2);
    expect(fake.posted.some(m => m.t === 'end')).toBe(false);
    client.close();
  });

  it('hands over nothing for a ferret that was removed while its pane identity was asked', async () => {
    let release: (text: string) => void = () => undefined;
    const { ports: p, fake } = ports({
      identity: () => new Promise<string>(resolve => (release = resolve)),
      feed: feedOf(call('a', 'Bash')),
    });
    const client = callMeterClient(p);
    await client.adopt();
    await settle();
    client.ended('f', true); // removed while the identity is still being asked
    release('%3:4242:777');
    await settle();
    expect(fake.posted.filter(m => m.t === 'start' || m.t === 'root')).toEqual([]);
    client.close();
  });

  it('answers rows, and answers none when the worker is down or slow, ticks one at a time, and ends a hung worker', async () => {
    const {
      ports: p,
      fake,
      warned,
    } = ports({ shed: () => true, live: async () => Promise.reject(new Error('no roster')) });
    const client = callMeterClient(p);
    expect(await client.rows('f', FILE)).toEqual([]); // no worker yet
    await client.adopt();
    fake.every[0]?.(); // a tick the worker answers
    expect(fake.posted.at(-1)).toEqual({ t: 'tick', shed: true });
    fake.every[0]?.(); // not answered yet: no second tick
    expect(fake.posted.filter(m => m.t === 'tick')).toHaveLength(1);
    fake.answer?.({ t: 'ticked' });
    fake.answer?.({ t: 'dropped', n: 3 });
    fake.answer?.({ t: 'dropped', n: 4 }); // logged once an hour
    expect(warned.filter(w => w.includes('turned away'))).toHaveLength(1);
    const asked = client.rows('f', FILE);
    fake.answer?.({ t: 'rows', req: 0, rows: [{ offset: 1 } as never] });
    expect(await asked).toEqual([{ offset: 1 } as never]);
    const slow = client.rows('f', FILE);
    fake.waits
      .filter(([ms]) => ms === 5_000)
      .at(-1)?.[1]();
    expect(await slow).toEqual([]);
    fake.failPost = true; // a worker that cannot be posted to is ending: nothing throws here
    client.ended('f', false);
    fake.failPost = false;
    fake.every[0]?.();
    fake.now += 61_000;
    fake.every[0]?.(); // 60 s without an answer: the worker is hung
    expect(fake.terminated).toBe(1);
    client.close();
  });

  it('starts a dead or hung worker again after 1, 5 and 25 minutes, then follows nothing until the next daemon start', async () => {
    const { ports: p, fake } = ports({
      feed: () => ({
        subscribe: async function* () {
          await new Promise(() => undefined);
          yield { type: 'reset', epoch: 1 } as TailEvent;
        },
      }),
    });
    const client = callMeterClient(p);
    await client.adopt();
    fake.every[0]?.();
    fake.now += 62_000;
    fake.every[0]?.(); // hung: ended like a dead one
    fake.waits.at(-1)?.[1]();
    for (let i = 0; i < 2; i++) {
      fake.exits.at(-1)?.();
      fake.waits.at(-1)?.[1]();
    }
    fake.exits.at(-1)?.();
    expect(fake.waits.map(([ms]) => ms / 60_000).filter(m => m >= 1)).toEqual([1, 5, 25]);
    expect(fake.starts).toBe(4);
    await client.adopt();
    expect(fake.starts).toBe(4); // down for good: no new worker, and no feed held for nothing
    client.close();
    fake.exits[0]?.();
  });

  it('follows a ferret again when its feed ended, and nothing while the feed is not wired', async () => {
    let wired = false;
    let subscriptions = 0;
    const { ports: p } = ports({
      feed: () =>
        wired
          ? {
              subscribe: async function* () {
                subscriptions++;
                if (subscriptions > 0) throw new Error('the feed refused');
                yield { type: 'reset', epoch: 1 } as TailEvent;
              },
            }
          : undefined,
    });
    const client = callMeterClient(p);
    await client.adopt();
    wired = true;
    await client.adopt();
    await settle();
    await client.adopt();
    await settle();
    expect(subscriptions).toBe(2);
    client.close();
  });

  it('goes on the daemon’s ports on Linux only, and stops with it', async () => {
    const stops: (() => void)[] = [];
    const cancelled: string[] = [];
    const kernel = {
      workers: ports().ports.workers,
      clock: {
        nowMs: () => 1,
        after: (_d: unknown, fn: () => void) => {
          fn();
          return () => undefined;
        },
        every: (_d: unknown, fn: () => void) => {
          fn();
          return () => void cancelled.push('every');
        },
      },
      loop: { machineHold: () => ({ shedOptional: true }) },
      lifecycle: { onStop: (fn: () => void) => void stops.push(fn) },
    } as unknown as KernelPorts;
    const ferrets = {
      tailFeed: undefined,
      harness: async () => ({ processIdentity: async () => '%1:2:3' }),
      list: async () => [{ id: 'f' }],
    } as unknown as FerretsApi;
    expect(startCallMeter(kernel, ferrets, () => undefined, 'darwin')).toBeUndefined();
    const client = startCallMeter(kernel, ferrets, () => undefined, 'linux');
    expect(client).toBeDefined();
    await settle();
    for (const stop of stops) stop();
    expect(cancelled).toContain('every');
  });
});
