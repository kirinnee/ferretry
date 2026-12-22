import { describe, expect, it } from 'bun:test';
import { Meter, type MeterReads } from '../../../../daemon/lib/call-meter/meter.ts';
import type { P } from '../../../../daemon/lib/call-meter/rule.ts';

/** A made-up machine: the test moves the clock and edits the process table; a look reads what is there. */
function machine() {
  const m = {
    t: 1_000_000,
    procs: [{ pid: 1, start: 5, startMs: 0, ppid: 0, sid: 1, cpu: 0, kids: 0, pages: 1 }] as P[],
    asked: [] as (readonly number[] | undefined)[],
    cap: false,
  };
  const reads: MeterReads = {
    clock: () => m.t,
    look: async (root, only) => {
      m.asked.push(only);
      if (m.cap) return undefined;
      const under = new Set(only ?? [root.pid]);
      const procs = m.procs.filter(p => under.has(p.pid) || (under.has(p.ppid) && under.add(p.pid)));
      return { at: m.t, procs, ...(only === undefined ? {} : { partial: true }) };
    },
  };
  /** The command's leader, a session leader below the agent (pid 1), begun `ago` ms back. */
  const leader = (pid: number, cpu: number, pages: number, startMs = m.t): P => ({
    pid,
    start: pid,
    startMs,
    ppid: 1,
    sid: pid,
    cpu,
    kids: 0,
    pages,
  });
  return { m, reads, leader };
}
const FILE = 'a'.repeat(16);

describe('the call meter: what it writes for a call', () => {
  it('writes AT LEAST what the leader showed, says how much it saw, and reads only the leader once newcomers cannot show', async () => {
    const { m, reads, leader } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    await meter.start('f', 'c', FILE, 7, m.t, false);
    m.procs.push(leader(50, 100, 10, m.t + 100)); // began 100 ms after the call
    for (let s = 1; s <= 12; s++) {
      m.t += 1_000;
      (m.procs.find(p => p.pid === 50) as { cpu: number }).cpu = 100 + s * 80;
      await meter.tick(false);
    }
    m.procs = m.procs.filter(p => p.pid !== 50); // the command ends
    await meter.end('f', 'c', m.t + 100);
    m.t += 2_000;
    await meter.tick(false);
    const [row] = meter.drain();
    expect(row).toMatchObject({ ferret: 'f', offset: 7, how: 'seen', why: null, cpuMs: 9_800, peakBytes: 40_960 }); // the last look that saw it: a look at 12 s was not due yet, so the number is lower than what it used (at least)
    expect(row?.seenMs).toBeGreaterThan(10_000);
    expect(m.asked.some(only => only?.[0] === 50)).toBe(true); // a known leader: its tree alone
  });

  it('follows a call whose answer says the command goes on, to the end of its leader, and shares one that was not said to', async () => {
    for (const goesOn of [true, false]) {
      const { m, reads, leader } = machine();
      const meter = new Meter(reads);
      meter.setRoot('f', { pid: 1, start: 5 });
      await meter.start('f', 'c', FILE, 1, m.t, false);
      const start = m.t;
      m.procs.push(leader(50, 0, 10, start + 100));
      for (let s = 1; s <= 60; s++) {
        m.t += 1_000;
        (m.procs.find(p => p.pid === 50) as { cpu: number }).cpu = s * 90;
        if (s === 10) await meter.end('f', 'c', m.t, goesOn); // the answer at 10 s: a session, the command goes on
        await meter.tick(false);
      }
      m.procs = m.procs.filter(p => p.pid !== 50);
      for (let s = 0; s < 3; s++) {
        m.t += 2_000;
        await meter.tick(false);
      }
      const [row] = meter.drain();
      if (goesOn) expect(row).toMatchObject({ how: 'seen', why: null });
      else expect(row).toMatchObject({ how: 'shared', why: 'running', cpuMs: null });
      if (goesOn) expect(row?.seenMs).toBeGreaterThan(55_000);
    }
  });

  it('writes none for an unknown pane and for a call whose looks all failed (over a cap: no look, never a cut tree)', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    await meter.start('f', 'a', FILE, 1, m.t, false); // no pane known
    meter.setRoot('f', { pid: 1, start: 5 });
    m.cap = true;
    await meter.start('f', 'c', FILE, 3, m.t, false);
    await meter.end('f', 'c', m.t + 5_000);
    m.t += 6_000;
    await meter.tick(false);
    expect(meter.drain().map(r => [r.offset, r.how, r.why, r.cpuMs])).toEqual([
      [1, 'none', null, null],
      [3, 'none', 'short', null],
    ]);
  });

  it('closes what was open as not measured when the pane is another process, and when the ferret ends', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    await meter.start('f', 'a', FILE, 1, m.t, false);
    meter.setRoot('f', { pid: 9, start: 6 }); // relaunched
    await meter.start('f', 'b', FILE, 2, m.t, true);
    meter.forget('f');
    expect(meter.drain().map(r => [r.offset, r.how, r.end])).toEqual([
      [1, 'none', null],
      [2, 'none', null],
    ]);
  });

  it('turns away calls past its limits and counts them', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    for (let i = 0; i < 70; i++) await meter.start('f', `c${i}`, FILE, i, m.t, false);
    expect(meter.takeDropped()).toBe(6);
    expect(meter.drain().filter(r => r.how === 'none')).toHaveLength(6);
  });
});
