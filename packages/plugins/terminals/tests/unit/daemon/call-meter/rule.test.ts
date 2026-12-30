import { describe, expect, it } from 'bun:test';
import { CALL_WORDS, type CallWord } from '../../../../contract/call-meter.ts';
import { parseStat } from '../../../../daemon/lib/call-meter/proc.ts';
import {
  type Heard,
  judge,
  type Leader,
  type Look,
  type Mode as HeardMode,
  type P,
  track,
} from '../../../../daemon/lib/call-meter/rule.ts';
import { treeOf } from '../../../../daemon/lib/call-meter/tree.ts';

/** A seeded generator, so a failing seed can be replayed. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** What a process of each word calls itself in `/proc`; `other` is a hostile name (brackets, spaces) that must never come out. */
const NAMES: Readonly<Record<CallWord, string>> = Object.fromEntries(
  CALL_WORDS.map(w => [w, w === 'other' ? 'secret) (tool' : w === 'nix' ? 'nix-build' : w]),
) as Record<CallWord, string>;
/** Start ticks are the born time plus this, so a process born "before the look began" still has a start tick that is not negative. */
const START_BASE = 100_000;

interface SP {
  /** What its name is in `/proc/<pid>/stat` (the meter reads it as a word and drops it). */
  name: string;
  pid: number;
  ppid: number;
  sid: number;
  rate: number;
  born: number;
  ticks: number;
  kids: number;
  pages: number;
  /** Pages shared with the processes it forked or was forked from (one region: it exists once). */
  shared: number;
  alive: boolean;
  owner: string;
  /** The program word its name has now. */
  word: CallWord;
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
      shared: 0,
      alive: true,
      word: 'bash',
      name: '',
      ...o,
    };
    p.sid ||= p.pid;
    if (p.name === '') p.name = NAMES[p.word];
    this.all.push(p);
    this.live.push(p);
    return p;
  }
  get(pid: number): SP | undefined {
    return this.live.find(p => p.pid === pid);
  }
  /** The most memory each owner's processes held at once: their own pages, and the shared region once. */
  mem = new Map<string, number>();
  /** The CPU (ticks) each owner's processes used while their name was each word: `owner:word`. */
  byWord = new Map<string, number>();
  step(): void {
    this.t += 10;
    const now = new Map<string, { priv: number; shared: number }>();
    for (const p of this.live) {
      if (this.rand() < p.rate) {
        p.ticks++;
        this.byWord.set(`${p.owner}:${p.word}`, (this.byWord.get(`${p.owner}:${p.word}`) ?? 0) + 1);
      }
      const m = now.get(p.owner) ?? { priv: 0, shared: 0 };
      now.set(p.owner, { priv: m.priv + p.pages, shared: Math.max(m.shared, p.shared) });
    }
    for (const [owner, m] of now) this.mem.set(owner, Math.max(this.mem.get(owner) ?? 0, m.priv + m.shared));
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
  /**
   * One look, through the real parser: each process is a `/proc/<pid>/stat` line read as text. `race`: a process with nothing under it
   * that ends AFTER its parent's line was read and before its own: its parent's line is the old one, and its own is not there.
   */
  look(race?: SP): Look {
    const out = [this.get(99) as SP];
    for (const p of out) for (const c of this.live) if (c.ppid === p.pid && !out.includes(c)) out.push(c);
    const lines = out.map(p => ({ p, text: statText(p), pages: p.pages + p.shared }));
    if (race !== undefined) this.exit(race);
    return {
      at: this.t,
      procs: lines
        .filter(line => line.p !== race)
        .map(({ p, text, pages }): P => {
          const stat = parseStat(text) as NonNullable<ReturnType<typeof parseStat>>;
          return {
            pid: p.pid,
            start: stat.start,
            startMs: p.born,
            ppid: stat.ppid,
            sid: stat.sid,
            cpu: stat.cpu,
            kids: stat.kids,
            pages,
            word: stat.word,
          };
        }),
    };
  }
  truth(owner: string): number {
    return this.all.filter(p => p.owner === owner).reduce((s, p) => s + p.ticks * 10, 0);
  }
}

/** `/proc/<pid>/stat` as the kernel writes it: the name in brackets, then the fields after the last bracket. */
const statText = (p: SP): string =>
  `${p.pid} (${p.name}) ${['S', p.ppid, p.sid, p.sid, 0, 0, 0, 0, 0, 0, 0, p.ticks, 0, p.kids, 0, 0, 0, 0, 0, p.born + START_BASE].join(' ')}`;

type Mode =
  | 'normal'
  | 'long'
  | 'quick'
  | 'bg'
  | 'bgNoFlag'
  | 'bgRefused'
  | 'bgShort'
  | 'kill'
  | 'orphan'
  | 'codexLong'
  | 'script';
const isBg = (m: Mode): boolean => m === 'bg' || m === 'bgNoFlag' || m === 'bgRefused' || m === 'bgShort';
interface Plan {
  /** Codex answers after its yield, or runs a script of commands: how the meter is told to look at the call. */
  heard: HeardMode;
  /** The command began this long after its call did (a permission, a check, another tool in the way). */
  late: number;
  id: string;
  isShell: boolean;
  start: number;
  mode: Mode;
  work: number;
  /** Claude's `call-started`: set when the command really began (5 to 30 ms before its process); none for a refused call, or one Claude wrote no record for. */
  startedAt?: number;
  /** A hook runs on this long after the command ended, inside the same call (0 to 8 s). */
  hook: number;
}

/** One run: a ferret doing calls, with everything an honest at-least meter must not be fooled by. */
function run(seed: number) {
  const rand = rng(seed);
  const w = new World(rand);
  const shed = seed % 3 === 0;
  w.add({ ppid: 100, owner: 'server', rate: 0.02, born: -5000, sid: 500 });
  const make = w.add({ ppid: 100, owner: 'make', rate: 0.01, born: -9000 }); // a living build, older than every call, a leader of its own
  const modes: Mode[] = [
    'normal',
    'normal',
    'quick',
    'long',
    'bg',
    'bgNoFlag',
    'bgRefused',
    'bgShort',
    'kill',
    'orphan',
    'codexLong',
    'script',
  ];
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
    const late = !isBg(mode) && mode !== 'codexLong' && rand() < 0.25 ? 4_000 + Math.floor(rand() * 6_000) : 0;
    const heard: HeardMode = mode === 'codexLong' ? 'codex' : mode === 'script' ? 'script' : 'stamped';
    plans.push({
      id: `c${i}`,
      isShell: rand() < 0.8 || i === 0,
      start: at,
      mode,
      work: mode === 'codexLong' ? 12_000 + work : late > 0 ? 100 + Math.floor(rand() * 500) : work,
      late,
      heard,
      hook:
        heard === 'stamped' &&
        mode !== 'quick' &&
        !isBg(mode) &&
        mode !== 'script' &&
        mode !== 'kill' &&
        mode !== 'orphan' &&
        rand() < 0.25
          ? Math.floor(rand() * 8000)
          : 0,
    });
    // calls sent together start within a fraction of a second; others overlap the one before or follow it
    at +=
      rand() < 0.25
        ? Math.floor(rand() * 600)
        : 300 + Math.floor(rand() * 4000) + (isBg(mode) ? 0 : work + late) - (rand() < 0.2 ? 500 : 0);
  }
  const endOf = (p: Plan): number =>
    p.start +
    p.late +
    (isBg(p.mode)
      ? 250
      : p.mode === 'kill'
        ? 2700 + (p.work % 1000)
        : p.mode === 'orphan'
          ? 3000
          : p.mode === 'codexLong'
            ? 10_000
            : p.work) +
    p.hook;
  // a codex call hands its long command back at 10 s: its command goes on to `work`
  const finishOf = (p: Plan): number =>
    p.mode === 'bgShort'
      ? p.start + 120
      : p.mode === 'codexLong'
        ? p.start + p.work
        : isBg(p.mode)
          ? p.start + p.work + 4000
          : endOf(p) - p.hook;

  const shells: { id: string; start: number; end?: number; startedAt?: number; mode: HeardMode }[] = [];
  const leaders = new Map<string, Leader>();
  const looks: number[] = [];
  const open = new Set<string>();
  const events: { at: number; fn: () => void }[] = [];
  const on = (when: number, fn: () => void): void => void events.push({ at: when, fn });
  const take = (): void => {
    if (rand() < 0.12) return; // a look that failed (over a cap, or the process ended under it)
    const look = w.look();
    track(leaders, look, 99);
    looks.push(look.at);
  };
  for (const pl of plans) {
    const lag = Math.floor(rand() * 800);
    const end = endOf(pl);
    if (pl.isShell) {
      on(pl.start + lag, () => {
        shells.push({ id: pl.id, start: pl.start, mode: pl.heard });
        open.add(pl.id);
        take();
        on(w.t + 1000, take); // the first look 1 s after a start
      });
      on(Math.max(end + Math.floor(rand() * 800), pl.start + lag + 1), () => {
        const heard = shells.find(h => h.id === pl.id) as { end?: number; startedAt?: number };
        heard.end = end;
        if (pl.startedAt !== undefined) heard.startedAt = pl.startedAt;
        open.delete(pl.id);
        take();
      });
      on(pl.start + 20 + pl.late, () => {
        if (pl.mode === 'bgRefused') return; // refused: nothing ever started
        const sh = w.add({ ppid: 100, owner: pl.id, rate: 0.03 });
        // Claude writes it just before the process begins, after hooks and queueing; one in eight calls has none.
        if (pl.heard === 'stamped' && rand() > 0.12) pl.startedAt = sh.born - 5 - Math.floor(rand() * 25);
        if (pl.mode === 'orphan') w.add({ ppid: sh.pid, owner: pl.id, sid: sh.pid, rate: 0.3 });
        const heavy = rand() < 0.5 ? 0.05 : 1; // some commands are light, some heavy, so a number taken from the wrong one shows
        const region = 500 + Math.floor(rand() * 4000); // a big parent and forked children sharing its pages
        sh.shared = region;
        for (let i = 0; i < 1 + Math.floor(rand() * 3); i++)
          w.add({
            ppid: sh.pid,
            owner: pl.id,
            sid: sh.pid,
            rate: heavy * (0.2 + rand() * 0.8),
            pages: 50,
            shared: region,
          });
        sh.pages = 100 + Math.floor(rand() * 500);
      });
      on(finishOf(pl) + (pl.mode === 'bgShort' ? 0 : 0), () => {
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
        if (pl.hook > 0) {
          // a hook the agent runs after the command, inside the same call: a leader of its own
          const hk = w.add({ ppid: 100, owner: 'hook', rate: 0.5 });
          hk.sid = hk.pid;
          on(w.t + pl.hook, () => w.exit(hk));
        }
      });
    }
    if (pl.heard === 'stamped' && !isBg(pl.mode) && rand() < 0.3) {
      // a subagent's build beside it that ends 0 to 5 s before or after the call's end
      on(pl.start + Math.floor(rand() * 1500), () => {
        const sub = w.add({ ppid: 100, owner: 'sub', rate: 0.03 });
        sub.sid = sub.pid;
        const kid = w.add({ ppid: sub.pid, owner: 'sub', sid: sub.pid, rate: 1 });
        on(Math.max(w.t + 300, endOf(pl) + Math.floor(rand() * 10_000) - 5_000), () => {
          w.exit(kid);
          w.exit(sub);
        });
      });
    }
    if (pl.late > 0 || pl.mode === 'bgRefused' || pl.mode === 'bgShort' || pl.mode === 'bg') {
      // a subagent's build begins 0.2 to 1.5 s after the call and is the only leader there; a late call's command is not it
      on(pl.start + 200 + Math.floor(rand() * 1300), () => {
        const sub = w.add({ ppid: 100, owner: 'sub', rate: 0.03 });
        sub.sid = sub.pid;
        const kid = w.add({ ppid: sub.pid, owner: 'sub', sid: sub.pid, rate: 1 });
        on(
          pl.late > 0
            ? w.t + pl.late - 2_500 + (rand() < 0.5 ? 2_500 + Math.floor(rand() * 900) - 450 : 0)
            : w.t + 400 + Math.floor(rand() * 5_000),
          () => {
            w.exit(kid);
            w.exit(sub);
          },
        );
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
      return {
        pl,
        verdict: judge(call, shells, leaders.values(), looks),
        truth: w.truth(pl.id),
        memory: w.mem.get(pl.id) ?? 0,
        // No look ever saw the call's own command (refused, or over before the first look): the only leader nearby is somebody else's.
        invisible: !w.all.some(
          p => p.owner === pl.id && p.ppid === 100 && leaders.has(`${p.pid}:${p.born + START_BASE}`),
        ),
      };
    });
}

describe('the at-least rule: a number is never above the truth of that command', () => {
  // THREE ROWS over the same seeds, in thirds (nothing left out, `SEEDS` still the total): the one row of 150 seeds took 2.7 s alone and 5.8 s on a full
  // machine, past the 5 s a row has; each third has its own 5 s.
  const seedCount = Number(process.env.SEEDS ?? 150);
  for (const third of [0, 1, 2]) {
    const from = 1 + Math.floor((seedCount * third) / 3);
    const to = Math.floor((seedCount * (third + 1)) / 3);
    it(`holds over seeded runs of everything an honest meter must not be fooled by (seeds ${from} to ${to})`, () => {
      const wrong: string[] = [];
      const gap: string[] = [];
      const below: number[] = [];
      const counts: Record<string, number> = {};
      for (let seed = from; seed <= to; seed++)
        for (const { pl, verdict, truth, memory, invisible } of run(seed)) {
          const label = 'wait' in verdict ? 'wait' : `${verdict.how}${'reason' in verdict ? `/${verdict.reason}` : ''}`;
          counts[label] = (counts[label] ?? 0) + 1;
          if (!('how' in verdict) || verdict.how !== 'seen') continue;
          // The declared gap (docs/call-meter.md): a command no look ever saw cannot be told from a neighbour's leader. It is counted, never hidden.
          const out = invisible ? gap : wrong;
          if (verdict.cpuMs > truth + 20)
            out.push(`seed ${seed} ${pl.id} ${pl.mode}: said at least ${verdict.cpuMs}, true ${truth}`);
          if (verdict.peakBytes !== null && verdict.peakBytes > memory * 4096)
            out.push(
              `seed ${seed} ${pl.id} ${pl.mode}: said at least ${verdict.peakBytes / 4096} pages, true ${memory}`,
            );
          if (pl.work > 10_000 && truth > 0) below.push((truth - verdict.cpuMs) / truth);
        }
      below.sort((a, b) => a - b);
      const kind = (w: string): string => (w.includes('pages') ? 'memory' : (w.split(' ')[3] ?? '?'));
      console.log(
        JSON.stringify({
          counts,
          wrong: wrong.length,
          gap: gap.length,
          wrongBy: Object.fromEntries(
            [...new Set(wrong.map(kind))].map(k => [k, wrong.filter(w => kind(w) === k).length]),
          ),
          longSeen: below.length,
          medianShortfall: below[Math.floor(below.length / 2)],
          worstShortfall: below.at(-1),
        }),
      );
      expect(wrong.slice(0, 10)).toEqual([]);
      expect(counts.seen).toBeGreaterThan(0);
    });
  }
});

const call = (id: string, start: number, end?: number, mode: HeardMode = 'stamped'): Heard => ({
  id,
  start,
  ...(end === undefined ? {} : { end }),
  mode,
});
const leader = (over: Partial<Leader> = {}): Leader => ({
  stacks: new Map(),
  attributed: 0,
  away: false,
  key: '5:1',
  startMs: 1_000,
  seenAt: 9_000,
  ticks: 300,
  pages: 10,
  goneAt: 9_500,
  ...over,
});

describe('the rule by `call-started`, case by case', () => {
  const judged = (c: Heard, ls: Leader[], looks = [9_500], others: Heard[] = []) => judge(c, [c, ...others], ls, looks);
  const claude = (over: Partial<Heard> = {}): Heard => ({ ...call('a', 1_000, 9_200), startedAt: 1_500, ...over });
  const mine = (over: Partial<Leader> = {}) => leader({ startMs: 1_520, ...over });
  it('takes the only leader that began just after the record, whatever else ran, until it is gone', () => {
    const builds = [leader({ key: '6:1', startMs: 1_300 }), leader({ key: '7:1', startMs: 4_000 })];
    expect(judged(claude(), [mine(), ...builds])).toEqual({
      how: 'seen',
      cpuMs: 3_000,
      peakBytes: 40_960,
      seenMs: 7_480,
      tree: [],
      away: false,
    });
    // moved to the background: the call ended, the command goes on, and is followed to its end
    expect(judged(claude(), [mine({ goneAt: undefined })])).toEqual({ wait: true });
    expect(judged(claude(), [mine({ seenAt: 59_000, goneAt: 59_500 })])).toMatchObject({ how: 'seen', seenMs: 57_480 });
  });
  it('says why there is no number: two began together, no record, or the command was never seen', () => {
    expect(judged(claude(), [mine(), leader({ key: '6:1', startMs: 1_600 })])).toMatchObject({
      how: 'shared',
      reason: '2',
    });
    expect(judged(claude({ startedAt: undefined }), [mine()])).toMatchObject({ how: 'none', reason: '8' });
    expect(judged(claude(), [])).toMatchObject({ how: 'none', reason: '8' }); // ran 8 s: not measured
    expect(judged(claude({ end: 2_500 }), [leader({ startMs: 5_000 })])).toMatchObject({
      how: 'none',
      reason: 'short',
    });
    expect(judged(claude(), [mine({ seenAt: 3_000 })])).toMatchObject({ how: 'none', reason: '8' }); // looks saw 20% of an 8 s run: not measured
  });
  it('gives a leader inside the record window of two calls to neither, and waits for a neighbour that has not said yet', () => {
    const neighbour = call('b', 1_100, 9_000);
    expect(judged(claude(), [mine()], [9_500], [{ ...neighbour, startedAt: 1_560 }])).toMatchObject({
      how: 'shared',
      reason: '3',
    });
    expect(judged(claude(), [mine()], [9_500], [{ ...neighbour, startedAt: 5_000 }])).toMatchObject({ how: 'seen' });
    expect(judged(claude(), [mine()], [9_500], [{ ...neighbour, end: undefined }])).toEqual({ wait: true });
  });
  it('shares two calls written seconds apart whose commands began 30 ms apart, the later too short to be seen', () => {
    const a = { ...call('a', 1_000, 9_000), startedAt: 5_970 };
    const b = { ...call('b', 5_000, 6_100), startedAt: 6_000 };
    const only = leader({ startMs: 5_990 }); // the earlier call's command: the later one's own was never seen
    expect(judge(a, [a, b], [only], [9_500])).toMatchObject({ how: 'shared', reason: '3' });
    expect(judge(b, [a, b], [only], [9_500])).toMatchObject({ how: 'shared', reason: '3' });
    expect(judge(a, [a, { ...b, startedAt: undefined, end: undefined }], [only], [9_500])).toEqual({ wait: true });
  });
  it('takes no memory from a process that is still its parent’s copy, and says so with null', () => {
    const p = (pid: number, ppid: number, startMs: number): P => ({
      pid,
      start: 1,
      startMs,
      ppid,
      sid: pid,
      cpu: 1,
      kids: 0,
      pages: 100_000,
      word: 'other',
    });
    const leaders = new Map<string, Leader>();
    track(leaders, { at: 1_050, procs: [p(99, 1, 0), p(102, 99, 1_000)] }, 99); // 50 ms old: between fork and exec
    expect(
      judged(
        claude(),
        [...leaders.values()].map(l => ({ ...l, startMs: 1_520, goneAt: 9_500, seenAt: 9_000 })),
      ),
    ).toMatchObject({ how: 'seen', peakBytes: null });
    track(leaders, { at: 1_300, procs: [p(99, 1, 0), p(102, 99, 1_000)] }, 99);
    expect(leaders.get('102:1')?.pages).toBe(100_000);
  });
  it('follows a Codex command to its end, and takes a script’s only command only when it is gone at the end and was there at the last clear look', () => {
    expect(
      judged(call('a', 1_000, 11_000, 'codex'), [leader({ goneAt: 60_000, seenAt: 59_000 })], [11_500]),
    ).toMatchObject({ how: 'seen', seenMs: 58_000 });
    expect(judged(call('a', 1_000, 11_000, 'codex'), [leader({ goneAt: undefined })], [11_500])).toEqual({
      wait: true,
    });
    const script = (over: Partial<Leader>, looks = [2_000, 10_000, 11_500]) =>
      judged(
        call('a', 1_000, 11_000, 'script'),
        [leader({ startMs: 6_000, seenAt: 11_000, goneAt: 11_500, ...over })],
        looks,
      );
    expect(script({})).toMatchObject({ how: 'seen' });
    expect(script({ goneAt: undefined })).toMatchObject({ how: 'shared', reason: '4' }); // a build that goes on
    expect(script({ seenAt: 6_500, goneAt: 7_000 })).toMatchObject({ how: 'shared', reason: '2' }); // gone before the last clear look
    expect(
      judged(
        call('a', 1_000, 11_000, 'script'),
        [leader({ startMs: 4_000 }), leader({ key: '6:1', startMs: 6_000 })],
        [11_500],
      ),
    ).toMatchObject({ how: 'shared', reason: '3' });
  });
  it('counts only the topmost session leader below the root, never the agent or its servers, the largest single process for memory, and keeps a reused pid apart', () => {
    const p = (pid: number, ppid: number, sid: number, cpu: number, start = 1, pages = 1): P => ({
      pid,
      start,
      startMs: 500,
      ppid,
      sid,
      cpu,
      kids: 0,
      pages,
      word: 'other',
    });
    const leaders = new Map<string, Leader>();
    const tree = [
      p(99, 1, 99, 0),
      p(100, 99, 99, 900),
      p(101, 100, 500, 800),
      p(102, 100, 102, 5, 1, 30),
      p(103, 102, 103, 7, 1, 30),
      p(104, 102, 102, 2, 1, 10),
    ];
    track(leaders, { at: 1_000, procs: tree }, 99);
    expect([...leaders.values()].map(l => [l.key, l.ticks, l.pages])).toEqual([['102:1', 14, 30]]);
    track(leaders, { at: 1_500, procs: [p(99, 1, 99, 0), p(100, 99, 99, 0), p(102, 100, 102, 1)] }, 99);
    expect(leaders.get('102:1')?.ticks).toBe(14);
    track(leaders, { at: 2_000, procs: [p(99, 1, 99, 0), p(100, 99, 99, 0), p(102, 100, 102, 1, 9)] }, 99);
    expect([...leaders.values()].map(l => [l.key, l.goneAt])).toEqual([
      ['102:1', 2_000],
      ['102:9', undefined],
    ]);
  });
});

/**
 * One command's tree on a made-up machine: programs that start children (some too short for any look), run other programs
 * (exec), end with their children waited for, and, in a lossy run, are killed with nobody waiting, or leave their children
 * behind. Looks come every 1 to 40 steps, some fail.
 */
function treeRun(seed: number, lossy: boolean, exec: boolean) {
  const rand = rng(seed * 7 + (lossy ? 1 : 0) + (exec ? 3 : 0));
  const w = new World(rand);
  const words: CallWord[] = ['bash', 'bun', 'git', 'nix', 'direnv', 'rg', 'other'];
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)] as T;
  // Old enough at every look (the 100 ms rule has its own cases): a process's name is then the program that really used the CPU.
  const head = w.add({ ppid: 100, owner: 'cmd', rate: 0.03, word: 'direnv', born: -1_000 });
  const looked = new Set<SP>();
  const had = new Map<SP, Set<CallWord>>([[head, new Set<CallWord>(['direnv'])]]);
  const depth = (p: SP): number => {
    if (p.ppid === head.pid) return 1;
    const parent = w.get(p.ppid);
    return parent === undefined || parent === head ? 9 : 1 + depth(parent); // an orphan counts as deep: nothing is put under it
  };
  const due = new Map<SP, number>();
  const leaders = new Map<string, Leader>();
  const kidsOf = (p: SP): SP[] => w.live.filter(q => q.ppid === p.pid);
  const finish = (p: SP): void => {
    if (lossy && rand() < 0.15) {
      w.kill(p); // nobody waits for it or what is under it
      return;
    }
    const orphans = lossy && rand() < 0.1; // its children are left behind, outside the tree
    if (!orphans) for (const c of kidsOf(p)) finish(c);
    w.exit(p);
  };
  const every = 1 + Math.floor(rand() * 40);
  const checks: {
    sum: number;
    truth: number;
    ticks: number;
    shown: number;
    at: number;
    selfOver: boolean;
    raced: boolean;
    /** A word whose stacks hold more than the processes with that name used. */
    wordOver: string | undefined;
    words: readonly string[];
    leaked: boolean;
  }[] = [];
  for (let i = 0; i < 1_500; i++) {
    w.step();
    if (i % every === 0 && rand() > 0.1) {
      // sometimes a process with nothing under it ends between its parent's read and its own
      const leaves = w.live.filter(
        p => p.owner === 'cmd' && p !== head && w.get(p.ppid) !== undefined && !kidsOf(p).length,
      );
      const race = rand() < 0.2 && leaves.length > 0 ? pick(leaves) : undefined;
      const look = w.look(race);
      track(leaders, look, 99);
      for (const p of w.live) if (p.owner === 'cmd') looked.add(p);
      const rec = leaders.get(`${head.pid}:${head.born + START_BASE}`);
      if (rec !== undefined)
        checks.push({
          sum: [...rec.stacks.values()].reduce((n, s) => n + s.ticks, 0),
          truth: w.all.filter(p => p.owner === 'cmd').reduce((n, p) => n + p.ticks, 0),
          ticks: rec.ticks,
          shown: treeOf(rec.stacks).reduce((n, s) => n + s.cpuMs, 0),
          selfOver: [...rec.stacks.values()].some(s => s.selfMs > s.aliveMs),
          raced: race !== undefined,
          wordOver: words.find(word => {
            if (word === 'other') return false; // the stacks past the 64th fall into `other`, whatever they were
            const held = [...rec.stacks.values()].filter(s => s.words.at(-1) === word).reduce((n, s) => n + s.ticks, 0);
            return held > (w.byWord.get(`cmd:${word}`) ?? 0);
          }),
          words: [...rec.stacks.values()].flatMap(stack => stack.words),
          leaked: JSON.stringify(treeOf(rec.stacks)).includes('secret'),
          at: look.at,
        });
    }
    const mine = w.live.filter(p => p.owner === 'cmd');
    const shallow = mine.filter(p => p === head || depth(p) < 6);
    if (rand() < 0.2) {
      const reused = w.all.find(p => !p.alive && p.owner === 'cmd' && !w.get(p.pid));
      const child = w.add({
        ppid: pick(shallow).pid,
        owner: 'cmd',
        sid: head.pid,
        rate: rand(),
        born: w.t - 200,
        word: pick(words),
        ...(reused !== undefined && rand() < 0.3 ? { pid: reused.pid } : {}),
      });
      had.set(child, new Set<CallWord>([child.word]));
      due.set(child, i + 1 + Math.floor(rand() * (rand() < 0.5 ? 3 : 200)));
    }
    if (exec && rand() < 0.05) {
      // runs another program: never one it already was (going back to a name between two looks cannot be seen)
      // and only one a look has seen: a fork that runs another program within the same instant has used nothing worth saying
      const p = pick(mine.filter(q => looked.has(q)));
      const next = p === undefined ? [] : words.filter(word => !had.get(p)?.has(word));
      if (p !== undefined && next.length > 0) {
        p.word = pick(next);
        p.name = NAMES[p.word];
        had.get(p)?.add(p.word);
      }
    }
    for (const [p, at] of due)
      if (at <= i) {
        due.delete(p);
        if (p.alive) finish(p);
      }
  }
  return checks;
}

describe('the tree of a command: no stack is above the truth, no tick is counted twice, and the stacks stay inside the number', () => {
  /** The first thing a look gets wrong, as a short text, or undefined. One plain comparison each: the loop runs thousands of looks. */
  const wrong = (c: ReturnType<typeof treeRun>[number], lossy: boolean, exec: boolean): string | undefined => {
    // A look in which a process ended between its parent's read and its own cannot see all of it: never above the truth; the next
    // look is whole again, and with every child waited for (and no program run over another) the stacks hold EXACTLY the truth.
    if (lossy || c.raced || exec ? c.sum > c.truth : c.sum !== c.truth)
      return `stacks ${c.sum} against truth ${c.truth}`;
    if (c.ticks > c.truth) return `the command's number ${c.ticks} is above the truth ${c.truth}`;
    if (!c.words.every(word => (CALL_WORDS as readonly string[]).includes(word)))
      return 'a word outside the closed list left the meter';
    if (c.leaked) return 'a name the machine gave a process left the meter';
    if (c.wordOver !== undefined) return `word ${c.wordOver} is above what the processes with that name used`;
    if (c.ticks < c.sum) return 'the stacks hold more than the command';
    if (c.shown > c.ticks * 10) return 'a row shows more than the command';
    if (c.selfOver) return 'a program was alone for longer than it was alive';
    return undefined;
  };
  const seeds = Number(process.env.SEEDS ?? 20); // a server run uses SEEDS=150 or more (docs/call-meter.md)

  it('holds over seeded machines (every tick counted exactly once when every child is waited for)', () => {
    let looks = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= seeds; seed++)
      for (const lossy of [false, true])
        for (const exec of [false, true])
          for (const c of treeRun(seed, lossy, exec)) {
            looks++;
            const why = wrong(c, lossy, exec);
            if (why !== undefined) failures.push(`seed ${seed} lossy ${lossy} exec ${exec}: ${why}`);
          }
    expect(failures.slice(0, 5)).toEqual([]); // one comparison, the first five seeds that went wrong, named
    expect(looks).toBeGreaterThan(seeds * 4);
  });
});
