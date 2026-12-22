import { describe, expect, it } from 'bun:test';
import { LIMITS, Meter, type MeterReads } from '../../../../daemon/lib/call-meter/meter.ts';
import type { P } from '../../../../daemon/lib/call-meter/rule.ts';

/** A made-up machine: the test moves the clock and edits the process table; a look reads what is there. */
function machine() {
  const m = {
    t: 1_000_000,
    procs: [{ pid: 1, start: 5, startMs: 0, ppid: 0, sid: 1, cpu: 0, kids: 0, pages: 1, word: 'other' }] as P[],
    cap: false,
    slow: false,
  };
  const reads: MeterReads = {
    clock: () => m.t,
    look: async () => {
      if (m.slow) m.t += LIMITS.slowLookMs + 1; // a look that took too long
      return m.cap ? undefined : { at: m.t, procs: m.procs };
    },
  };
  /** The command's leader, a session leader below the agent (pid 1). */
  const leader = (pid: number, cpu: number, pages: number, startMs = m.t): P => ({
    pid,
    start: pid,
    startMs,
    ppid: 1,
    sid: pid,
    cpu,
    kids: 0,
    pages,
    word: 'other',
  });
  return { m, reads, leader };
}
const FILE = 'a'.repeat(16);

describe('the call meter: what it writes for a call', () => {
  it('writes AT LEAST what the leader showed and says how much it saw; looks keep coming while it lives, shed or not', async () => {
    const { m, reads, leader } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    meter.setRoot('f', { pid: 1, start: 5 }); // the same pane: nothing changes
    await meter.start('f', 'c', FILE, 7, m.t, 'stamped');
    const start = m.t;
    m.procs.push(leader(50, 100, 10, m.t + 100)); // began 100 ms after the call
    for (let s = 1; s <= 24; s++) {
      m.t += 1_000;
      (m.procs.find(p => p.pid === 50) as { cpu: number }).cpu = 100 + s * 80;
      await meter.tick(s > 12); // shed from 12 s on
    }
    m.procs = m.procs.filter(p => p.pid !== 50); // the command ends
    await meter.end('f', 'c', m.t + 100, start + 90); // Claude said it began 10 ms before the leader
    m.t += 5_000;
    await meter.tick(true);
    const [row] = meter.drain();
    expect(row).toMatchObject({ ferret: 'f', offset: 7, how: 'seen', why: null, peakBytes: 40_960 });
    expect(row?.tree).toHaveLength(1); // one process: one stack, and all of the number is in it
    expect(row?.tree?.[0]).toMatchObject({ words: ['other'], cpuMs: row?.cpuMs, peakBytes: 40_960 });
    expect(row?.tree?.[0]?.seenMs).toBeGreaterThan(15_000);
    expect(row?.away).toBe(false);
    expect(row?.cpuMs).toBeGreaterThan(15_000);
    expect(row?.cpuMs).toBeLessThanOrEqual(100 * 10 + 24 * 80 * 10);
  });

  it('follows a command that outlives its call (Codex handed back, Claude moved it to the background), and writes none for a Claude call with no record', async () => {
    for (const mode of ['codex', 'stamped', 'noRecord'] as const) {
      const { m, reads, leader } = machine();
      const meter = new Meter(reads);
      meter.setRoot('f', { pid: 1, start: 5 });
      await meter.start('f', 'c', FILE, 1, m.t, mode === 'codex' ? 'codex' : 'stamped');
      const start = m.t;
      m.procs.push(leader(50, 0, 10, start + 100));
      for (let s = 1; s <= 60; s++) {
        m.t += 1_000;
        (m.procs.find(p => p.pid === 50) as { cpu: number }).cpu = s * 90;
        if (s === 10) await meter.end('f', 'c', m.t, mode === 'stamped' ? start + 90 : undefined); // the answer at 10 s: the command goes on
        await meter.tick(false);
      }
      m.procs = m.procs.filter(p => p.pid !== 50);
      for (let s = 0; s < 3; s++) {
        m.t += 2_000;
        await meter.tick(false);
      }
      const [row] = meter.drain();
      if (mode === 'noRecord') expect(row).toMatchObject({ how: 'none', why: null, cpuMs: null });
      else expect(row).toMatchObject({ how: 'seen', why: null });
      if (mode !== 'noRecord') expect(row?.seenMs).toBeGreaterThan(55_000);
    }
  });

  it('writes none for an unknown pane and a long call whose looks all failed, and stops looking after a slow look', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    await meter.start('f', 'a', FILE, 1, m.t, 'stamped'); // no pane known
    meter.setRoot('f', { pid: 1, start: 5 });
    m.cap = true; // over a cap: no look, never a cut tree
    await meter.start('f', 'c', FILE, 3, m.t, 'stamped');
    await meter.end('f', 'c', m.t + 5_000);
    m.t += 6_000;
    await meter.tick(false);
    expect(meter.drain().map(r => [r.offset, r.how, r.why, r.cpuMs])).toEqual([
      [1, 'none', null, null],
      [3, 'none', null, null],
    ]);
    m.cap = false;
    m.slow = true;
    await meter.start('f', 'd', FILE, 4, m.t, 'stamped'); // this look is slow: the next ten seconds have none
    m.slow = false;
    const asked = m.t;
    await meter.end('f', 'd', m.t + 100);
    expect(m.t).toBe(asked);
  });

  it('closes what was open as not measured when the pane is another process, and when the ferret ends', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    await meter.start('f', 'a', FILE, 1, m.t, 'stamped');
    meter.setRoot('f', { pid: 9, start: 6 }); // relaunched
    await meter.start('f', 'b', FILE, 2, m.t, 'stamped');
    await meter.start('f', 'b', FILE, 2, m.t, 'stamped'); // heard twice: one call
    meter.forget('f');
    expect(meter.drain().map(r => [r.offset, r.how, r.end])).toEqual([
      [1, 'none', null],
      [2, 'none', null],
    ]);
  });

  it('looks every 10 s at a command that has gone on for over 10 minutes, and still covers it', async () => {
    const { m, reads, leader } = machine();
    let looks = 0;
    const meter = new Meter({ ...reads, look: async root => (looks++, await reads.look(root)) });
    meter.setRoot('f', { pid: 1, start: 5 });
    await meter.start('f', 'c', FILE, 1, m.t, 'stamped');
    const start = m.t;
    m.procs.push(leader(50, 0, 10, start + 100));
    for (let s = 1; s <= 1_200; s++) {
      m.t += 1_000;
      (m.procs.find(p => p.pid === 50) as { cpu: number }).cpu = s * 90;
      if (s === 5) await meter.end('f', 'c', m.t, start + 90);
      await meter.tick(false);
    }
    const before = looks;
    for (let s = 0; s < 100; s++) {
      m.t += 1_000;
      await meter.tick(false);
    }
    expect(looks - before).toBeLessThanOrEqual(11); // one in ten seconds
    m.procs = m.procs.filter(p => p.pid !== 50);
    for (let s = 0; s < 30; s++) {
      m.t += 1_000;
      await meter.tick(false);
    }
    expect(meter.drain()[0]).toMatchObject({ how: 'seen', why: null });
  });

  it('throws away what a removed ferret had open and what of it waited to be written', async () => {
    const { m, reads } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    meter.setRoot('g', { pid: 1, start: 5 });
    await meter.start('f', 'a', FILE, 1, m.t, 'stamped');
    await meter.start('g', 'b', FILE, 2, m.t, 'stamped');
    meter.forget('f'); // its open call is written as not measured, and waits
    meter.discard('f');
    await meter.start('f', 'c', FILE, 3, m.t, 'stamped');
    meter.discard('f');
    expect(meter.drain()).toEqual([]);
    meter.forget('g');
    expect(meter.drain().map(r => r.ferret)).toEqual(['g']);
  });

  it('turns away calls past its limits and counts them, and lets go of what never ends', async () => {
    const { m, reads, leader } = machine();
    const meter = new Meter(reads);
    meter.setRoot('f', { pid: 1, start: 5 });
    for (let i = 0; i < 70; i++) await meter.start('f', `c${i}`, FILE, i, m.t, 'stamped');
    expect(meter.takeDropped()).toBe(6);
    expect(
      meter
        .drain()
        .filter(r => r.how === 'none')
        .map(r => r.offset),
    ).toEqual([0, 1, 2, 3, 4, 5]); // the OLDEST went, not the newest
    await meter.end('f', 'nobody', m.t); // a result of a call never heard: nothing happens
    m.procs.push(leader(50, 1, 1, m.t));
    await meter.tick(false); // the leader is seen; six hours later nothing of it, or of the calls, is kept
    m.t += LIMITS.followMs + 1_000;
    await meter.tick(false);
    await meter.tick(false);
    expect(meter.drain().every(r => r.how === 'none')).toBe(true);
    for (let i = 0; i < 205; i++) meter.setRoot(`x${i}`, { pid: 1, start: 5 });
    expect(meter.takeDropped()).toBeGreaterThan(0);
  });
});
