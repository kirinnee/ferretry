/**
 * The call meter's bookkeeping (docs/call-meter.md): per ferret the shell calls heard, the leaders (one per command) the
 * looks found, and the rows the rule ({@link judge}) allows. It sees a call's id, its place in a transcript file, its
 * instants (and how its command is found): never its text, a command line, a path or a process name.
 */
import type { CallMeterRow, CallMeterWhy } from '../../../contract/call-meter.ts';
import { judge, type Leader, type Look, type Mode, track, type Verdict } from './rule.ts';

export const LIMITS = {
  ferrets: 200,
  openCalls: 64,
  waitingRows: 2_000,
  followMs: 6 * 3_600_000,
  slowLookMs: 250,
  slowPauseMs: 10_000,
} as const;
/** A neighbour call (a later call is judged against it) and a gone leader are remembered this long. */
const KEEP_MS = 900_000;
const PRUNE_MS = 30_000;
const WHY = { '2': 'other', '3': 'together', '4': 'running', short: 'short', '8': null } as const;
const NOT_READ = { how: 'none', reason: '8' } as const;

export interface Root {
  readonly pid: number;
  readonly start: number;
}

export interface MeterReads {
  /** One look at the tree under `root`. Undefined when unreadable or over a cap: never a cut tree read as a whole. */
  look(root: Root): Promise<Look | undefined>;
  /** Epoch ms now, from the same clock that stamps a look. */
  clock(): number;
}

export interface MeterRow extends CallMeterRow {
  readonly ferret: string;
  readonly file: string;
}

interface Call {
  readonly id: string;
  readonly file: string;
  readonly offset: number;
  readonly start: number;
  readonly mode: Mode;
  end?: number;
  startedAt?: number;
  done: boolean;
}

interface FerretState {
  readonly name: string;
  readonly leaders: Map<string, Leader>;
  root: Root | undefined;
  looks: number[];
  calls: Call[];
  lastLook: number;
  lastStart: number;
  prunedAt: number;
}

/** Looks come every 1 s for a call's first 10 s, then every 2 s, and every 10 s once it is over 10 minutes old; shed: twice as far apart. */
const everyMs = (age: number, shed: boolean): number =>
  (age < 10_000 ? 1_000 : age < 600_000 ? 2_000 : 10_000) * (shed ? 2 : 1);

export class Meter {
  private readonly ferrets = new Map<string, FerretState>();
  private waiting: MeterRow[] = [];
  private notBefore = 0;
  /** Calls or rows turned away by a limit, since the last `takeDropped`. */
  private dropped = 0;
  constructor(private readonly reads: MeterReads) {}
  setRoot(ferret: string, root: Root | undefined): void {
    const f = this.state(ferret);
    if (f === undefined || (f.root?.pid === root?.pid && f.root?.start === root?.start)) return;
    this.forget(ferret); // a relaunch: what was open or followed ends as not measured
    const again = this.state(ferret);
    if (again !== undefined) again.root = root;
  }
  /** `mode`: how the call's command is found (see {@link Mode}). */
  async start(ferret: string, id: string, file: string, offset: number, at: number, mode: Mode) {
    const f = this.state(ferret);
    if (f?.calls.some(c => c.id === id) === true) return; // the same call heard twice
    const call: Call = { id, file, offset, start: at, mode, done: false };
    if (f === undefined || f.root === undefined) return this.finish(ferret, call, NOT_READ);
    const open = f.calls.filter(c => !c.done);
    const oldest = open.length >= LIMITS.openCalls ? open[0] : undefined;
    if (oldest !== undefined) {
      this.dropped++; // the oldest open call goes (counted): a call that never ended must not shut out the new ones
      this.finish(ferret, oldest, NOT_READ);
    }
    f.calls.push(call);
    f.lastStart = this.reads.clock();
    await this.look(f);
  }
  /** `startedAt`: when Claude wrote that the command really began, if it did. */
  async end(ferret: string, id: string, at: number, startedAt?: number): Promise<void> {
    const f = this.ferrets.get(ferret);
    const call = f?.calls.find(c => c.id === id);
    if (f === undefined || call === undefined || call.end !== undefined) return;
    call.end = at;
    if (startedAt !== undefined) call.startedAt = startedAt;
    await this.look(f);
    this.settle(f);
  }
  async tick(shed: boolean): Promise<void> {
    const now = this.reads.clock();
    for (const f of this.ferrets.values()) {
      if (f.calls.length === 0 && f.leaders.size === 0) continue; // nothing heard, nothing alive: nothing to do
      const open = f.calls.some(c => !c.done);
      const alive = [...f.leaders.values()].some(l => l.goneAt === undefined);
      const age = now - f.lastStart;
      if (f.root !== undefined && (alive || open) && now - f.lastLook >= everyMs(age, shed) - 100) await this.look(f);
      if (open) this.settle(f);
      if (now - f.prunedAt >= PRUNE_MS) this.prune(f, now);
    }
  }
  /** The ferret ended, was relaunched or removed: what it had open is written as not measured. */
  forget(ferret: string): void {
    for (const c of this.ferrets.get(ferret)?.calls ?? []) if (!c.done) this.finish(ferret, c, NOT_READ);
    this.ferrets.delete(ferret);
  }
  /** The ferret was removed: what it had open and what of it waits to be written are thrown away. */
  discard(ferret: string): void {
    this.ferrets.delete(ferret);
    this.waiting = this.waiting.filter(r => r.ferret !== ferret);
  }
  drain(): MeterRow[] {
    return this.waiting.splice(0);
  }
  takeDropped(): number {
    const n = this.dropped;
    this.dropped = 0;
    return n;
  }
  private state(ferret: string): FerretState | undefined {
    const known = this.ferrets.get(ferret);
    if (known !== undefined) return known;
    if (this.ferrets.size >= LIMITS.ferrets) {
      this.dropped++;
      return undefined;
    }
    const f: FerretState = {
      name: ferret,
      leaders: new Map(),
      root: undefined,
      looks: [],
      calls: [],
      lastLook: 0,
      lastStart: 0,
      prunedAt: 0,
    };
    this.ferrets.set(ferret, f);
    return f;
  }
  private async look(f: FerretState): Promise<void> {
    const began = this.reads.clock();
    if (f.root === undefined || began < this.notBefore) return;
    const look = await this.reads.look(f.root).catch(() => undefined);
    if (this.reads.clock() - began > LIMITS.slowLookMs) this.notBefore = this.reads.clock() + LIMITS.slowPauseMs;
    if (look === undefined) return;
    track(f.leaders, look, f.root.pid);
    f.looks.push(look.at);
    f.lastLook = look.at;
  }
  /** Writes the row of every call the rule can now answer; one it cannot answer in six hours is not measured. */
  private settle(f: FerretState): void {
    const now = this.reads.clock();
    for (const c of f.calls) {
      const v = c.done || c.end === undefined ? undefined : judge(c, f.calls, f.leaders.values(), f.looks);
      if (c.done) continue;
      if (v !== undefined && !('wait' in v)) this.finish(f.name, c, v);
      else if (now - (c.end ?? c.start) > LIMITS.followMs) this.finish(f.name, c, NOT_READ);
    }
  }
  private prune(f: FerretState, now: number): void {
    f.prunedAt = now;
    const from = Math.min(now - KEEP_MS, ...f.calls.filter(c => !c.done).map(c => c.end ?? c.start));
    f.looks = f.looks.filter(at => at >= from);
    f.calls = f.calls.filter(c => !c.done || c.start > now - KEEP_MS);
    for (const [k, l] of f.leaders) {
      if (l.goneAt === undefined && now - l.startMs > LIMITS.followMs)
        l.goneAt = now; // a command that never ends is let go
      else if (l.goneAt !== undefined && l.goneAt < from) f.leaders.delete(k);
    }
  }

  private finish(ferret: string, call: Call, v: Exclude<Verdict, { wait: true }>): void {
    call.done = true;
    const seen = v.how === 'seen';
    const row: MeterRow = {
      ferret,
      file: call.file,
      offset: call.offset,
      start: call.start,
      end: call.end ?? null,
      cpuMs: seen ? v.cpuMs : null,
      peakBytes: seen ? v.peakBytes : null,
      seenMs: seen ? v.seenMs : null,
      how: v.how,
      why: seen ? null : (WHY[v.reason] as CallMeterWhy | null),
      tree: seen ? v.tree : null,
      away: seen ? v.away : null,
    };
    if (this.waiting.length >= LIMITS.waitingRows) this.dropped++;
    else this.waiting.push(row);
  }
}
