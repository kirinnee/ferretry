import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import type { TailEvent } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { callMeterClient, parseProcessIdentity } from '../../../../daemon/adapters/call-meter/client.ts';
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
function proc(root: string, pid: number, ppid: number, start: number, children: number[], cpu = 7): void {
  mkdirSync(join(root, String(pid), 'task', String(pid)), { recursive: true });
  const stat = [pid, `(${SECRET})`, 'S', ppid, ...Array(9).fill(0), cpu, 0, 0, 0, ...Array(4).fill(0), start].join(' ');
  writeFileSync(join(root, String(pid), 'stat'), stat);
  writeFileSync(join(root, String(pid), 'statm'), '100 50 10 0 0 0 0');
  writeFileSync(join(root, String(pid), 'cmdline'), `run\0--token=${SECRET}\0`);
  writeFileSync(join(root, String(pid), 'task', String(pid), 'children'), children.join(' '));
}

describe('what the call meter reads and keeps', () => {
  it('reads numbers only, skips another ferret’s tree, and refuses a reused pid', async () => {
    const root = mkdtempSync(join(tmpdir(), 'meter-proc-'));
    dirs.push(root);
    writeFileSync(join(root, 'uptime'), '100.00 5.00');
    proc(root, 1, 0, 100, [2, 3]);
    proc(root, 2, 1, 9_000, []);
    proc(root, 3, 1, 9_100, [4]); // a helper ferret's own pane, started under this one
    proc(root, 4, 3, 9_200, []);
    const look = procReads(root);
    const seen = await look({ pid: 1, start: 100 }, [{ pid: 3, start: 9_100 }], 1_000_000);
    expect(seen?.procs.map(p => p.pid)).toEqual([1, 2]);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    expect(seen?.procs[1]).toMatchObject({ startMs: 1_000_000 - 100_000 + 90_000, pages: 50 });
    expect(await look({ pid: 1, start: 101 }, [], 1_000_000)).toBeUndefined();
  });

  it('hands the worker ids and places, never a call’s text, a tool name or a process name', async () => {
    const heard: ToMeter[] = [];
    const record = (id: string, kind: 'tool-call' | 'tool-result'): TailEvent => ({
      type: 'record',
      record: {
        recordId: id,
        version: { epoch: 1, seq: 1 },
        kind,
        text: `curl -H "Authorization: ${SECRET}"`,
        tool: { name: `Bash ${SECRET}`, id },
        at: instantFromEpochMs(5_000),
        source: { via: 'transcript', identity: 'b'.repeat(16), offset: 10, length: 99 },
      } as never,
    });
    const client = callMeterClient({
      workers: {
        start: () => ({
          post: m => heard.push(m as ToMeter),
          onMessage: () => () => undefined,
          onExit: () => () => undefined,
          terminate: async () => undefined,
        }),
      },
      clock: { nowMs: () => 6_000, after: () => () => undefined, every: () => () => undefined },
      feed: () => ({
        subscribe: async function* () {
          yield record('t1', 'tool-call');
          yield record('t1', 'tool-result');
        },
      }),
      identity: async () => `%3:4242:777`,
      shed: () => false,
      live: async () => ['f'],
      warn: () => undefined,
    });
    await client.adopt();
    await new Promise(r => setTimeout(r, 20));
    expect(heard.map(m => m.t)).toEqual(['root', 'start', 'end']);
    expect(JSON.stringify(heard)).not.toContain(SECRET);
    expect(heard[0]).toMatchObject({ pid: 4242, start: 777 });
    expect(parseProcessIdentity('%3:abc:1')).toBeUndefined();
    client.close();
  });

  it('starts a dead worker again after 1, 5 and 25 minutes, then not until the next daemon start', async () => {
    const exits: (() => void)[] = [];
    const waits: [number, () => void][] = [];
    const client = callMeterClient({
      workers: {
        start: () => ({
          post: () => undefined,
          onMessage: () => () => undefined,
          onExit: l => {
            exits.push(() => l({ code: 1 }));
            return () => undefined;
          },
          terminate: async () => undefined,
        }),
      },
      clock: {
        nowMs: () => 0,
        after: (d, fn) => {
          waits.push([d as number, fn]);
          return () => undefined;
        },
        every: () => () => undefined,
      },
      feed: () => undefined,
      identity: async () => undefined,
      shed: () => false,
      live: async () => [],
      warn: () => undefined,
    });
    await client.adopt();
    for (let i = 0; i < 4; i++) {
      exits.at(-1)?.();
      waits.at(-1)?.[1]();
    }
    expect(waits.map(([ms]) => ms / 60_000)).toEqual([1, 5, 25]);
    expect(exits).toHaveLength(4);
  });

  it('never lets a secret reach a row or the worker’s answer, and keeps the limits of the store', async () => {
    const store = new RowsStore(sqlite(), { days: 30, rows: 12, step: 5 });
    const out: FromMeter[] = [];
    const handle = serveMeter({ look: async () => undefined, cost: () => 0 }, store, m => out.push(m));
    handle({ t: 'start', ferret: 'f', id: SECRET, file: 'c'.repeat(16), offset: 1, at: 1_000, now: 1_000 });
    handle({ t: 'end', ferret: 'f', id: SECRET, at: 1_100, now: 1_100 });
    handle({ t: 'tick', now: 20_000, shed: false });
    handle({ t: 'rows', req: 1, ferret: 'f', file: 'c'.repeat(16) });
    await new Promise(r => setTimeout(r, 20));
    expect(out).toEqual([
      {
        t: 'rows',
        req: 1,
        rows: [{ offset: 1, start: 1_000, end: 1_100, cpuMs: null, peakBytes: null, how: 'none', looks: 0 }],
      },
    ]);
    expect(JSON.stringify(out)).not.toContain(SECRET);

    const row = (i: number, ferret: string, start: number) => ({
      ferret,
      file: 'x',
      offset: i,
      start,
      end: null,
      cpuMs: 1,
      peakBytes: 1,
      how: 'own' as const,
      looks: 1,
    });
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
