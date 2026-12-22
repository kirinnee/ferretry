import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TailEvent } from '@ferretry/core-ferrets/contract';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  type CallMeterPorts,
  callMeterClient,
  parseProcessIdentity,
} from '../../../../daemon/adapters/call-meter/client.ts';
import { procReads } from '../../../../daemon/adapters/call-meter/proc-reads.ts';
import { serveMeter } from '../../../../daemon/adapters/call-meter/serve.ts';
import type { FromMeter, ToMeter } from '../../../../daemon/adapters/call-meter/wire.ts';
import { RowsStore } from '../../../../daemon/lib/call-meter/rows-store.ts';

const SECRET = 'sk-live-TOPSECRET-4242';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sqlite = (): SqliteHandle => {
  const db = new Database(':memory:');
  return {
    query: <R>(sql: string, params: readonly unknown[] = []) => db.query(sql).all(...(params as never[])) as R[],
    run: (sql, params = []) => ({ changes: db.query(sql).run(...(params as never[])).changes }),
    transaction: fn => db.transaction(fn)(),
    close: () => db.close(),
  };
};

/** One process of a made-up /proc: the name and the command line both carry the secret. */
function proc(root: string, pid: number, ppid: number, start: number, children: number[], sid = pid, tasks = 1): void {
  for (let t = 0; t < tasks; t++) mkdirSync(join(root, String(pid), 'task', String(pid + t)), { recursive: true });
  const stat = [
    pid,
    `(${SECRET})`,
    'S',
    ppid,
    0,
    sid,
    ...Array(7).fill(0),
    7,
    0,
    0,
    0,
    ...Array(4).fill(0),
    start,
  ].join(' ');
  writeFileSync(join(root, String(pid), 'stat'), stat);
  writeFileSync(join(root, String(pid), 'statm'), '100 50 30 0 0 0 0'); // 50 resident, 30 of them shared with its siblings
  writeFileSync(join(root, String(pid), 'cmdline'), `run\0--token=${SECRET}\0`);
  writeFileSync(join(root, String(pid), 'task', String(pid), 'children'), children.join(' '));
}

describe('what the call meter reads', () => {
  it('reads numbers only, stamps after reading, reads a known leader alone, and refuses a reused pid or a capped tree', async () => {
    const root = mkdtempSync(join(tmpdir(), 'meter-proc-'));
    dirs.push(root);
    writeFileSync(join(root, 'uptime'), '100.00 5.00');
    proc(root, 1, 0, 100, [2, 3], 1);
    proc(root, 2, 1, 9_000, [4]);
    proc(root, 3, 1, 9_100, [], 1);
    proc(root, 4, 2, 9_200, [], 2);
    const reads = procReads(root);
    const full = await reads.look({ pid: 1, start: 100 });
    expect(full?.procs.map(p => [p.pid, p.sid])).toEqual([
      [1, 1],
      [2, 2],
      [3, 1],
      [4, 2],
    ]);
    expect(JSON.stringify(full)).not.toContain(SECRET);
    // two workers share 30 pages each: their sum counts the private 20 + 20, never the shared ones twice
    expect(full?.procs.map(p => p.pages)).toEqual([20, 20, 20, 20]);
    expect(full?.procs[1]?.startMs).toBeCloseTo((full?.at ?? 0) - 100_000 + 90_000, -1);
    expect(await reads.look({ pid: 1, start: 100 }, [2])).toMatchObject({
      partial: true,
      procs: [{ pid: 2 }, { pid: 4 }],
    });
    expect(await reads.look({ pid: 1, start: 101 })).toBeUndefined(); // another process now
    const instant = (full?.at ?? 0) - 100_000 + 1_000; // an ACP runner records the start as an instant
    expect(await reads.look({ pid: 1, start: instant + 500 })).toBeDefined();
    expect(await reads.look({ pid: 1, start: instant + 5_000 })).toBeUndefined();
    proc(root, 3, 1, 9_100, [], 1, 257); // a process with more threads than the cap: no look, never a cut tree
    expect(await reads.look({ pid: 1, start: 100 })).toBeUndefined();
  });
});

const record = (
  id: string,
  kind: 'tool-call' | 'tool-result',
  name: string,
  text = `curl -H "Authorization: ${SECRET}"`,
): TailEvent => ({
  type: 'record',
  record: {
    recordId: id,
    version: { epoch: 1, seq: 1 },
    kind,
    text,
    tool: { name, id },
    at: instantFromEpochMs(5_000),
    source: { via: 'transcript', identity: 'b'.repeat(16), offset: 10, length: 99 },
  } as never,
});

function ports(
  over: Partial<CallMeterPorts>,
  onPost: (m: ToMeter) => void = () => undefined,
  exits: (() => void)[] = [],
): CallMeterPorts {
  return {
    workers: {
      start: () => ({
        post: m => onPost(m as ToMeter),
        onMessage: () => () => undefined,
        onExit: l => {
          exits.push(() => l({ code: 1 }));
          return () => undefined;
        },
        terminate: async () => undefined,
      }),
    },
    clock: { nowMs: () => 6_000, after: () => () => undefined, every: () => () => undefined },
    feed: () => undefined,
    identity: async () => '%3:4242:777',
    shed: () => false,
    live: async () => ['f'],
    all: async () => ['f', 'g'],
    warn: () => undefined,
    ...over,
  };
}

describe('what the daemon hands the worker', () => {
  it('hands ids, places and one yes/no for shell tools only, never a call’s text or a tool name', async () => {
    const heard: ToMeter[] = [];
    const events = [
      record('a', 'tool-call', 'Bash', `{"command":"echo ${SECRET}","run_in_background":true}`),
      record('a', 'tool-result', 'Bash'),
      record('b', 'tool-call', 'Bash', `{"command":"echo \\"run_in_background\\":true"}`),
      record('r', 'tool-call', 'Read'),
      record('r', 'tool-result', 'Read'),
      record('x', 'tool-call', 'exec_command'),
      // Codex answers a command that outlives its yield with a session; the same words from Claude's tool mean nothing
      record(
        'x',
        'tool-result',
        'exec_command',
        `Chunk ID: 1\nWall time: 10.0 seconds\nProcess running with session ID 4242\nOutput:\n${SECRET}`,
      ),
      record('b', 'tool-result', 'Bash', 'Process running with session ID 4242'),
    ];
    const client = callMeterClient(
      ports(
        {
          feed: () => ({
            subscribe: async function* () {
              yield* events;
            },
          }),
        },
        m => heard.push(m),
      ),
    );
    await client.adopt();
    await new Promise(r => setTimeout(r, 20));
    expect(heard.map(m => (m.t === 'start' ? `${m.id}:${m.bg}` : m.t === 'end' ? `end ${m.id}:${m.bg}` : m.t))).toEqual(
      ['known', 'root', 'a:true', 'end a:false', 'b:false', 'x:false', 'end x:true', 'end b:false'],
    );
    expect(JSON.stringify(heard)).not.toContain(SECRET);
    expect(heard.find(m => m.t === 'root')).toMatchObject({ pid: 4242, start: 777 });
    expect(heard.find(m => m.t === 'known')).toMatchObject({ ferrets: ['f', 'g'] });
    expect(parseProcessIdentity('%3:abc:1')).toBeUndefined();
    client.close();
  });

  it('starts a dead or hung worker again after 1, 5 and 25 minutes, then follows nothing until the next daemon start', async () => {
    const exits: (() => void)[] = [];
    const waits: [number, () => void][] = [];
    const every: (() => void)[] = [];
    let now = 1_000;
    const client = callMeterClient(
      ports(
        {
          clock: {
            nowMs: () => now,
            after: (d, fn) => {
              waits.push([d as number, fn]);
              return () => undefined;
            },
            every: (_, fn) => {
              every.push(fn);
              return () => undefined;
            },
          },
          feed: () => ({
            subscribe: async function* () {
              await new Promise(() => undefined);
            },
          }),
        },
        () => undefined,
        exits,
      ),
    );
    await client.adopt();
    every[0]?.(); // a tick the worker never answers
    now = 62_000;
    every[0]?.(); // 60 s later: it is hung, and is ended like a dead one
    waits.at(-1)?.[1]();
    for (let i = 0; i < 2; i++) {
      exits.at(-1)?.();
      waits.at(-1)?.[1]();
    }
    exits.at(-1)?.();
    expect(waits.map(([ms]) => ms / 60_000).filter(m => m >= 1)).toEqual([1, 5, 25]);
    expect(exits).toHaveLength(4);
    await client.adopt();
    expect(exits).toHaveLength(4); // down for good: no new worker, and no feed held for nothing
  });
});

describe('what the worker keeps', () => {
  const row = (i: number, ferret: string, start: number) => ({
    ferret,
    file: 'x',
    offset: i,
    start,
    end: null,
    cpuMs: 1,
    peakBytes: 1,
    seenMs: 1,
    how: 'seen' as const,
    why: null,
  });

  it('answers with numbers and words only, retries a failed write once and then drops it counted, and removes ferrets that are gone', async () => {
    const store = new RowsStore(sqlite(), { days: 30, rows: 12, step: 5 });
    const out: FromMeter[] = [];
    let failures = 2;
    const write = store.write.bind(store);
    store.write = rows =>
      failures-- > 0
        ? (() => {
            throw new Error('disk');
          })()
        : write(rows);
    const handle = serveMeter({ look: async () => undefined, clock: () => 20_000 }, store, m => out.push(m));
    handle({ t: 'root', ferret: 'f', pid: 1, start: 1 });
    handle({ t: 'start', ferret: 'f', id: SECRET, file: 'c'.repeat(16), offset: 1, at: 1_000, bg: false });
    handle({ t: 'end', ferret: 'f', id: SECRET, at: 1_100, bg: false });
    handle({ t: 'tick', shed: false });
    handle({ t: 'rows', req: 1, ferret: 'f', file: 'c'.repeat(16) });
    await new Promise(r => setTimeout(r, 20));
    expect(out.filter(m => m.t !== 'ticked')).toEqual([
      { t: 'dropped', n: 1 },
      { t: 'rows', req: 1, rows: [] },
    ]);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    store.write([row(1, 'gone', 1), row(2, 'kept', 1)]);
    handle({ t: 'known', ferrets: ['kept'] });
    handle({ t: 'tick', shed: false });
    await new Promise(r => setTimeout(r, 20));
    expect(store.rows('gone', 'x')).toEqual([]);
    expect(store.rows('kept', 'x')).toHaveLength(1);
  });

  it('keeps 30 days and a bounded count, oldest first, five rows a step', () => {
    const store = new RowsStore(sqlite(), { days: 30, rows: 12, step: 5 });
    const day = 86_400_000;
    store.write(Array.from({ length: 12 }, (_, i) => row(i, 'old', 1_000 + i)));
    store.write(Array.from({ length: 12 }, (_, i) => row(i, 'new', 40 * day + i)));
    let steps = 0;
    while (store.trim(40 * day + 1_000)) steps++;
    expect(steps).toBeGreaterThan(0);
    expect(store.rows('old', 'x')).toEqual([]); // past 30 days: gone, five at a time
    expect(store.rows('new', 'x')).toHaveLength(12);
    store.write(Array.from({ length: 10 }, (_, i) => row(100 + i, 'new', 40 * day + 100 + i)));
    while (store.trim(40 * day + 1_000)) steps++;
    expect(store.rows('new', 'x').length).toBeLessThanOrEqual(12); // the oldest go first
    expect(store.rows('new', 'x').at(-1)?.offset).toBe(109);
    while (store.removeFerret('new')) steps++;
    expect(store.rows('new', 'x')).toEqual([]);
  });
});
