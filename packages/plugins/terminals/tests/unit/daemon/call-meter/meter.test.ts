import { describe, expect, it } from 'bun:test';
import { LIMITS, Meter, type MeterReads } from '../../../../daemon/lib/call-meter/meter.ts';
import { keyOf, type Look, type Proc, type Root } from '../../../../daemon/lib/call-meter/proc.ts';

const ROOT: Root = { pid: 1, start: 1 };
const FILE = 'a'.repeat(16);

/** A made-up process table: `procs` is whatever is alive now; a look is the tree under the root, less the other roots'. */
function world() {
  const w = {
    procs: [] as Proc[],
    slow: 0,
    clock: 0,
    reads: undefined as unknown as MeterReads,
    set(pid: number, ppid: number, startMs: number, cpu = 0, pages = 0, kids = 0): void {
      w.procs = [...w.procs.filter(p => p.pid !== pid), { pid, start: pid, ppid, startMs, cpu, kids, pages }];
    },
    end(pid: number, intoParent = 0): void {
      const gone = w.procs.find(p => p.pid === pid);
      w.procs = w.procs
        .filter(p => p.pid !== pid)
        .map(p => (p.pid === gone?.ppid ? { ...p, kids: p.kids + intoParent } : p));
    },
  };
  w.reads = {
    cost: () => (w.clock += w.slow),
    look: async (root, others, now): Promise<Look | undefined> => {
      const head = w.procs.find(p => p.pid === root.pid && p.start === root.start);
      if (head === undefined) return undefined;
      const apart = new Set(others.map(keyOf));
      const procs = [head];
      for (const p of w.procs)
        if (procs.some(q => q.pid === p.ppid) && !procs.includes(p) && !apart.has(keyOf(p))) procs.push(p);
      return { at: now, procs };
    },
  };
  return w;
}

const run = (w: ReturnType<typeof world>) => {
  const m = new Meter(w.reads);
  m.setRoot('f', ROOT);
  w.set(1, 0, 0, 5_000);
  return m;
};

describe('the call meter', () => {
  it('keeps a finished child’s CPU, even for a call shorter than a look', async () => {
    const w = world();
    const m = run(w);
    await m.start('f', 'c1', FILE, 100, 1_000, 1_000);
    w.set(10, 1, 1_050, 40); // it ran and ended before the next look: its CPU moved into the root's finished children
    w.end(10, 40);
    await m.end('f', 'c1', 1_100, 1_100);
    expect(m.drain()).toEqual([
      {
        ferret: 'f',
        file: FILE,
        offset: 100,
        start: 1_000,
        end: 1_100,
        cpuMs: 400,
        peakBytes: null,
        how: 'own',
        looks: 2,
      },
    ]);
  });

  it('reads memory of a long command, and an agent’s own CPU is not the call’s', async () => {
    const w = world();
    const m = run(w);
    await m.start('f', 'c1', FILE, 0, 1_000, 1_000);
    w.set(1, 0, 0, 9_000); // the agent itself burns CPU meanwhile
    w.set(10, 1, 1_020, 100, 5_000);
    await m.tick(3_000, false);
    w.set(10, 1, 1_020, 300, 51_200);
    await m.tick(5_000, false);
    w.end(10, 350);
    await m.end('f', 'c1', 5_500, 5_500);
    const [row] = m.drain();
    expect(row).toMatchObject({ how: 'own', cpuMs: 3_500, peakBytes: 51_200 * 4096 });
  });

  it('tells two calls at once apart when their commands began far apart, and not when they began together', async () => {
    const w = world();
    const m = run(w);
    await m.start('f', 'a', FILE, 1, 1_000, 1_000);
    w.set(10, 1, 1_010, 10, 100);
    await m.tick(3_000, false);
    await m.start('f', 'b', FILE, 2, 4_000, 4_000);
    w.set(11, 1, 4_010, 10, 200);
    w.set(10, 1, 1_010, 60, 100);
    w.set(11, 1, 4_010, 30, 200);
    await m.tick(6_000, false);
    await m.end('f', 'b', 6_100, 6_100);
    w.set(10, 1, 1_010, 80, 100);
    w.end(11, 30);
    await m.tick(8_000, false);
    w.end(10, 80);
    await m.end('f', 'a', 8_100, 8_100);
    expect(m.drain().map(r => [r.offset, r.how, r.cpuMs])).toEqual([
      [2, 'own', 300],
      [1, 'own', 800],
    ]);

    const t = world();
    const n = run(t);
    await n.start('f', 'a', FILE, 1, 1_000, 1_000);
    await n.start('f', 'b', FILE, 2, 1_200, 1_200);
    t.set(10, 1, 1_010, 10);
    t.set(11, 1, 1_210, 10);
    await n.tick(3_000, false);
    await n.tick(5_000, false);
    await n.end('f', 'a', 5_100, 5_100);
    await n.end('f', 'b', 5_200, 5_200);
    expect(n.drain().map(r => [r.how, r.cpuMs, r.peakBytes])).toEqual([
      ['shared', null, null],
      ['shared', null, null],
    ]);
  });

  it('writes a command that outlives its call when it ends, and keeps what it last showed', async () => {
    const w = world();
    const m = run(w);
    await m.start('f', 'bg', FILE, 7, 1_000, 1_000);
    w.set(10, 1, 1_020, 20, 100);
    await m.tick(3_000, false);
    await m.end('f', 'bg', 3_100, 3_100); // its result came back at once; the command still runs
    expect(m.drain()).toEqual([]);
    w.set(10, 1, 1_020, 500, 800);
    await m.tick(9_000, false);
    w.end(10, 600);
    await m.tick(11_000, false);
    expect(m.drain()).toEqual([
      {
        ferret: 'f',
        file: FILE,
        offset: 7,
        start: 1_000,
        end: 11_000,
        cpuMs: 5_000,
        peakBytes: 800 * 4096,
        how: 'own',
        looks: 4,
      },
    ]);
  });

  it('gives null, never zero, when nothing could be measured', async () => {
    const w = world();
    const m = new Meter(w.reads); // no root yet
    await m.start('f', 'c', FILE, 1, 1_000, 1_000);
    await m.end('f', 'c', 1_100, 1_100);
    m.setRoot('f', { pid: 1, start: 99 }); // a pid that is another process now
    await m.start('f', 'd', FILE, 2, 2_000, 2_000);
    await m.end('f', 'd', 2_100, 2_100);
    expect(m.drain().map(r => [r.how, r.cpuMs, r.peakBytes, r.looks])).toEqual([
      ['none', null, null, 0],
      ['none', null, null, 0],
    ]);
  });

  it('counts a helper ferret’s tree in the helper, never in its lead', async () => {
    const w = world();
    const m = run(w);
    m.setRoot('helper', { pid: 20, start: 20 });
    w.set(20, 1, 500, 99_999); // started under the lead's root, but it is another ferret's own pane
    w.set(21, 20, 600, 99_999);
    await m.start('f', 'c', FILE, 1, 1_000, 1_000);
    w.set(10, 1, 1_010, 10);
    w.end(10, 10);
    await m.end('f', 'c', 1_100, 1_100);
    expect(m.drain()[0]?.cpuMs).toBe(100);
  });

  it('turns away what is past its limits, and pauses after a slow look', async () => {
    const w = world();
    const m = run(w);
    for (let i = 0; i < LIMITS.openCalls + 1; i++) await m.start('f', `c${i}`, FILE, i, 1_000, 1_000);
    expect(m.drain().map(r => r.how)).toEqual(['none']);
    expect(m.takeDropped()).toBe(1);
    for (let i = 0; i < LIMITS.ferrets + 1; i++) m.setRoot(`g${i}`, ROOT);
    await m.start('late', 'x', FILE, 1, 1_000, 1_000);
    expect(m.drain().map(r => r.how)).toEqual(['none']);
    const s = world();
    s.slow = LIMITS.slowLookMs + 1;
    const k = run(s);
    await k.start('f', 'a', FILE, 1, 1_000, 1_000);
    await k.end('f', 'a', 2_000, 2_000); // inside the pause: no look
    expect(k.drain()[0]).toMatchObject({ how: 'none', cpuMs: null });
  });

  it('writes a ferret’s open calls as not measured when it ends, and nothing when it is removed', async () => {
    const w = world();
    const m = run(w);
    await m.start('f', 'a', FILE, 1, 1_000, 1_000);
    m.forget('f');
    expect(m.drain().map(r => [r.how, r.end])).toEqual([['none', null]]);
    await m.start('f', 'b', FILE, 2, 1_000, 1_000);
    m.forget('f', false);
    expect(m.drain()).toEqual([]);
  });

  it('writes a row at most once per call, holding no more than its waiting limit', async () => {
    const w = world();
    const m = new Meter(w.reads);
    for (let i = 0; i < LIMITS.waitingRows + 5; i++) {
      m.setRoot(`f${i % 100}`, undefined);
      await m.start(`f${i % 100}`, `c${i}`, FILE, i, 1, 1);
    }
    for (let i = 0; i < LIMITS.waitingRows + 5; i++) await m.end(`f${i % 100}`, `c${i}`, 2, 2);
    expect(m.drain()).toHaveLength(LIMITS.waitingRows);
    expect(m.takeDropped()).toBeGreaterThan(0);
  });
});
