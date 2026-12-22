import { describe, expect, it } from 'bun:test';
import { type Heard, judge, type Leader, type Look, type P, track } from '../../../../daemon/lib/call-meter/rule.ts';

/** A seeded generator, so a failing seed can be replayed. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface SP {
  pid: number;
  ppid: number;
  sid: number;
  rate: number;
  born: number;
  ticks: number;
  kids: number;
  pages: number;
  alive: boolean;
  owner: string;
}

/** A made-up machine: 10 ms steps, CPU in ticks, a child's whole CPU moving into its parent's `kids` when it is waited for. */
class World {
  t = 0;
  all: SP[] = [];
  live: SP[] = [];
  pid = 100;
  constructor(readonly rand: () => number) {
    this.add({ pid: 99, ppid: 1, sid: 99, rate: 0, owner: 'root' });
    this.add({ pid: 100, ppid: 99, sid: 99, rate: 0.03, owner: 'agent' }); // the agent shares the pane's session: no leader
  }
  add(o: Partial<SP> & { ppid: number; owner: string }): SP {
    const p: SP = {
      pid: ++this.pid,
      sid: 0,
      rate: 0.1,
      born: this.t,
      ticks: 0,
      kids: 0,
      pages: 100,
      alive: true,
      ...o,
    };
    p.sid ||= p.pid;
    this.all.push(p);
    this.live.push(p);
    return p;
  }
  get(pid: number): SP | undefined {
    return this.live.find(p => p.pid === pid);
  }
  step(): void {
    this.t += 10;
    for (const p of this.live) if (this.rand() < p.rate) p.ticks++;
  }
  exit(p: SP, wait = true): void {
    if (!p.alive) return;
    p.alive = false;
    this.live = this.live.filter(q => q !== p);
    const parent = this.get(p.ppid);
    if (wait && parent !== undefined) parent.kids += p.ticks + p.kids;
    for (const c of this.live) if (c.ppid === p.pid) c.ppid = 1; // orphans leave the tree
  }
  /** A group kill: everything under `p` dies together and nobody waits for it. */
  kill(p: SP): void {
    for (const c of this.live.filter(q => q.ppid === p.pid)) this.kill(c);
    this.exit(p, false);
  }
  look(): Look {
    const out = [this.get(99) as SP];
    for (const p of out) for (const c of this.live) if (c.ppid === p.pid && !out.includes(c)) out.push(c);
    return {
      at: this.t,
      procs: out.map(
        p =>
          ({
            pid: p.pid,
            start: p.born,
            startMs: p.born,
            ppid: p.ppid,
            sid: p.sid,
            cpu: p.ticks,
            kids: p.kids,
            pages: p.pages,
          }) satisfies P,
      ),
    };
  }
  truth(owner: string): number {
    return this.all.filter(p => p.owner === owner).reduce((s, p) => s + p.ticks * 10, 0);
  }
}

type Mode = 'normal' | 'long' | 'quick' | 'bg' | 'bgNoFlag' | 'kill' | 'orphan';
interface Plan {
  id: string;
  isShell: boolean;
  start: number;
  mode: Mode;
  work: number;
}

/** One run: a ferret doing calls, with everything an honest at-least meter must not be fooled by. */
function run(seed: number) {
  const rand = rng(seed);
  const w = new World(rand);
  const shed = seed % 3 === 0;
  w.add({ ppid: 100, owner: 'server', rate: 0.02, born: -5000, sid: 500 });
  const make = w.add({ ppid: 100, owner: 'make', rate: 0.01, born: -9000 }); // a living build, older than every call, a leader of its own
  const modes: Mode[] = ['normal', 'normal', 'quick', 'long', 'bg', 'bgNoFlag', 'kill', 'orphan'];
  const plans: Plan[] = [];
  let at = 1000;
  for (let i = 0, n = 5 + Math.floor(rand() * 6); i < n; i++) {
    const mode = modes[Math.floor(rand() * modes.length)] as Mode;
    const work =
      mode === 'quick'
        ? 30 + Math.floor(rand() * 300)
        : mode === 'long'
          ? 10_000 + Math.floor(rand() * 30_000)
          : 200 + Math.floor(rand() * 3500);
    plans.push({ id: `c${i}`, isShell: rand() < 0.8 || i === 0, start: at, mode, work });
    // calls sent together start within a fraction of a second; others overlap the one before or follow it
    at +=
      rand() < 0.25
        ? Math.floor(rand() * 600)
        : 300 +
          Math.floor(rand() * 4000) +
          (mode === 'bg' || mode === 'bgNoFlag' ? 0 : work) -
          (rand() < 0.2 ? 500 : 0);
  }
  const endOf = (p: Plan): number =>
    p.start +
    (p.mode === 'bg' || p.mode === 'bgNoFlag'
      ? 250
      : p.mode === 'kill'
        ? 2700 + (p.work % 1000)
        : p.mode === 'orphan'
          ? 3000
          : p.work);
  const finishOf = (p: Plan): number => (p.mode === 'bg' || p.mode === 'bgNoFlag' ? p.start + p.work + 4000 : endOf(p));

  const shells: { id: string; start: number; end?: number; background: boolean }[] = [];
  const leaders = new Map<string, Leader>();
  const looks: number[] = [];
  const open = new Set<string>();
  const events: { at: number; fn: () => void }[] = [];
  const on = (when: number, fn: () => void): void => void events.push({ at: when, fn });
  const take = (): void => {
    const look = w.look();
    track(leaders, look, 99);
    looks.push(look.at);
  };
  for (const pl of plans) {
    const lag = Math.floor(rand() * 800);
    const end = endOf(pl);
    if (pl.isShell) {
      on(pl.start + lag, () => {
        shells.push({ id: pl.id, start: pl.start, background: pl.mode === 'bg' });
        open.add(pl.id);
        take();
        on(w.t + 1000, take); // the first look 1 s after a start
      });
      on(Math.max(end + Math.floor(rand() * 800), pl.start + lag + 1), () => {
        (shells.find(h => h.id === pl.id) as { end?: number }).end = end;
        open.delete(pl.id);
        take();
      });
      on(pl.start + 20, () => {
        const sh = w.add({ ppid: 100, owner: pl.id, rate: 0.03 });
        if (pl.mode === 'orphan') w.add({ ppid: sh.pid, owner: pl.id, sid: sh.pid, rate: 0.3 });
        const heavy = rand() < 0.5 ? 0.05 : 1; // some commands are light, some heavy, so a number taken from the wrong one shows
        for (let i = 0; i < 1 + Math.floor(rand() * 2); i++)
          w.add({ ppid: sh.pid, owner: pl.id, sid: sh.pid, rate: heavy * (0.2 + rand() * 0.8) });
        sh.pages = 100 + Math.floor(rand() * 5000);
      });
      on(finishOf(pl), () => {
        const sh = w.live.find(p => p.owner === pl.id && p.ppid === 100);
        if (sh === undefined) return;
        if (pl.mode === 'kill') return w.kill(sh);
        const kids = w.live.filter(p => p.ppid === sh.pid);
        if (pl.mode === 'orphan') {
          const [slow, ...rest] = kids;
          for (const c of rest) w.exit(c);
          if (slow !== undefined) {
            slow.ppid = 1; // `burn &` then exit: adopted outside the tree
            on(w.t + 1500 + pl.work, () => w.exit(slow, false));
          }
        } else for (const c of kids) w.exit(c);
        w.exit(sh);
      });
    }
    if (rand() < 0.3) {
      // a subagent's command the feed never hears, beside this call; sometimes it reuses a dead leader's pid
      const when = pl.start + Math.floor(rand() * 2200) - 200;
      on(when, () => {
        const dead = w.all.find(p => !p.alive && p.sid === p.pid && p.owner !== 'make');
        const sub = w.add({
          ppid: 100,
          owner: 'sub',
          rate: 0.03,
          ...(dead !== undefined && rand() < 0.5 ? { pid: dead.pid, sid: dead.pid } : {}),
        });
        sub.sid = sub.pid;
        const kid = w.add({ ppid: sub.pid, owner: 'sub', sid: sub.pid, rate: 1 });
        on(w.t + 200 + Math.floor(rand() * 3000), () => {
          w.exit(kid);
          w.exit(sub);
        });
      });
    }
  }
  for (let t = 700; t < 60_000; t += 700) {
    on(t, () => {
      const cc = w.add({ ppid: make.pid, owner: 'cc', sid: make.pid, rate: 1 });
      on(w.t + 300, () => w.exit(cc));
    });
  }
  const horizon = Math.max(...plans.map(finishOf)) + 8000;
  events.sort((x, y) => x.at - y.at);
  let next = 0;
  let lastLook = 0;
  while (w.t < horizon) {
    w.step();
    while (events[next] !== undefined && (events[next] as { at: number }).at <= w.t)
      (events[next++] as { fn: () => void }).fn();
    const active = open.size > 0 || [...leaders.values()].some(l => l.goneAt === undefined);
    if (w.t - lastLook >= (shed ? 4000 : 2000) && active) {
      lastLook = w.t;
      take();
    }
    if (next < events.length) events.sort((x, y) => x.at - y.at);
  }
  return plans
    .filter(pl => pl.isShell)
    .map(pl => {
      const call = shells.find(h => h.id === pl.id) as Heard;
      return { pl, verdict: judge(call, shells, leaders.values(), looks), truth: w.truth(pl.id) };
    });
}

describe('the at-least rule: a number is never above the truth of that command', () => {
  it('holds over seeded runs of everything an honest meter must not be fooled by', () => {
    const wrong: string[] = [];
    const below: number[] = [];
    const counts: Record<string, number> = {};
    for (let seed = 1; seed <= 150; seed++)
      for (const { pl, verdict, truth } of run(seed)) {
        const label = 'wait' in verdict ? 'wait' : `${verdict.how}${'reason' in verdict ? `/${verdict.reason}` : ''}`;
        counts[label] = (counts[label] ?? 0) + 1;
        if (!('how' in verdict) || verdict.how !== 'seen') continue;
        if (verdict.cpuMs > truth + 20)
          wrong.push(`seed ${seed} ${pl.id} ${pl.mode}: said at least ${verdict.cpuMs}, true ${truth}`);
        if (pl.work > 10_000 && truth > 0) below.push((truth - verdict.cpuMs) / truth);
      }
    below.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        counts,
        longSeen: below.length,
        medianShortfall: below[Math.floor(below.length / 2)],
        worstShortfall: below.at(-1),
      }),
    );
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(counts.seen).toBeGreaterThan(0);
  });
});

const call = (id: string, start: number, end?: number, background = false): Heard => ({
  id,
  start,
  ...(end === undefined ? {} : { end }),
  background,
});
const leader = (over: Partial<Leader> = {}): Leader => ({
  key: '5:1',
  startMs: 1_000,
  seenAt: 9_000,
  ticks: 300,
  pages: 10,
  goneAt: 9_500,
  ...over,
});

describe('the at-least rule, case by case', () => {
  it('writes the most seen when the looks covered the run, and says how much it saw', () => {
    expect(judge(call('a', 1_000, 9_200), [call('a', 1_000, 9_200)], [leader()], [9_500])).toEqual({
      how: 'seen',
      cpuMs: 3_000,
      peakBytes: 40_960,
      seenMs: 8_000,
    });
  });
  it('says too short when the looks saw under 80% of the run, and none when the command began after the call ended', () => {
    expect(judge(call('a', 1_000, 9_200), [], [leader({ seenAt: 3_000 })], [9_500])).toMatchObject({
      how: 'none',
      reason: 'short',
    });
    expect(
      judge(call('a', 1_000, 1_500), [], [leader({ startMs: 1_900, seenAt: 1_920, goneAt: 1_950 })], [2_000]),
    ).toMatchObject({
      how: 'none',
      reason: '1',
    });
  });
  it('shares when two leaders began in the window, when calls were sent together, or when the command still runs unasked', () => {
    expect(
      judge(call('a', 1_000, 9_200), [], [leader(), leader({ key: '6:1', startMs: 1_500 })], [9_500]),
    ).toMatchObject({ how: 'shared', reason: '2' });
    expect(judge(call('a', 1_000, 9_200), [call('a', 1_000), call('b', 2_800)], [leader()], [9_500])).toMatchObject({
      how: 'shared',
      reason: '3',
    });
    expect(judge(call('a', 1_000, 9_200), [], [leader({ goneAt: undefined })], [9_500])).toMatchObject({
      how: 'shared',
      reason: '4',
    });
  });
  it('follows a background command the call asked for until it is gone', () => {
    const asked = call('a', 1_000, 1_200, true);
    expect(judge(asked, [], [leader({ goneAt: undefined })], [1_500])).toEqual({ wait: true });
    expect(judge(asked, [], [leader({ goneAt: 9_500 })], [1_500])).toMatchObject({ how: 'seen', cpuMs: 3_000 });
  });
  it('counts only the topmost session leader below the root, never the agent or its servers, and keeps a reused pid apart', () => {
    const p = (pid: number, ppid: number, sid: number, cpu: number, start = 1): P => ({
      pid,
      start,
      startMs: 500,
      ppid,
      sid,
      cpu,
      kids: 0,
      pages: 1,
    });
    const leaders = new Map<string, Leader>();
    const tree = [
      p(99, 1, 99, 0),
      p(100, 99, 99, 900),
      p(101, 100, 500, 800),
      p(102, 100, 102, 5),
      p(103, 102, 103, 7),
      p(104, 102, 102, 2),
    ];
    track(leaders, { at: 1_000, procs: tree }, 99);
    expect([...leaders.values()].map(l => [l.key, l.ticks])).toEqual([['102:1', 14]]);
    // a child that leaves the tree (or is killed) takes its CPU out of the sum: the most seen stays
    track(leaders, { at: 1_500, procs: [p(99, 1, 99, 0), p(100, 99, 99, 0), p(102, 100, 102, 1)] }, 99);
    expect(leaders.get('102:1')?.ticks).toBe(14);
    track(leaders, { at: 2_000, procs: [p(99, 1, 99, 0), p(100, 99, 99, 0), p(102, 100, 102, 1, 9)] }, 99);
    expect([...leaders.values()].map(l => [l.key, l.goneAt])).toEqual([
      ['102:1', 2_000],
      ['102:9', undefined],
    ]);
  });
});
