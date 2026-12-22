/**
 * The call meter's reasoning (docs/call-meter.md), pure over a made-up or real process reader and caller-given times.
 * It sees only a call's id, its place in a transcript file and two instants: never the call's text, a command line, a
 * path or a process name. A call's CPU is the ferret's WORK at its end less at its start; when calls overlap, each
 * call's own processes are told apart by when they began, and when that is not clear the calls SHARE the reading and
 * none is guessed. Zero is only ever a measured zero.
 */
import type { CallMeterRow } from '../../../contract/call-meter.ts';
import {
  cpuOf,
  keyOf,
  type Look,
  type Proc,
  pagesOf,
  PAGE_BYTES,
  type Root,
  subtreeOf,
  TICK_MS,
  workOf,
} from './proc.ts';

export const LIMITS = {
  ferrets: 200,
  openCalls: 64,
  waitingRows: 2_000,
  /** A process began within this of a call's start: it is that call's. */
  claimMs: 1_500,
  /** The newest look before a call's start is its baseline only if it is this close; else the first look after. */
  freshMs: 3_000,
  followMs: 6 * 3_600_000,
  lookEveryMs: 2_000,
  shedLookEveryMs: 10_000,
  slowLookMs: 250,
  slowPauseMs: 10_000,
} as const;

export interface MeterReads {
  /** One look at the tree under `root`, not descending into any of `others` (another ferret's own tree). Total: undefined when unreadable. */
  look(root: Root, others: readonly Root[], now: number): Promise<Look | undefined>;
  /** A monotonic clock in ms, for the cost of a look. */
  cost(): number;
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
  readonly rootKey: string | undefined;
  looks: number;
  /** The ferret's work at the baseline look, in ticks. */
  base: number | undefined;
  /** The call's own top process, once it is the only one that fits. */
  owner: Root | undefined;
  seen: number;
  ownerTicks: number;
  pages: number | undefined;
  overlap: boolean;
  end: number | undefined;
}

interface FerretState {
  readonly name: string;
  root: Root | undefined;
  open: Map<string, Call>;
  /** Calls that ended while their process still ran: followed until it ends. */
  follow: Call[];
  ring: { at: number; work: number }[];
  lastLook: number;
}

export class Meter {
  private readonly ferrets = new Map<string, FerretState>();
  private waiting: MeterRow[] = [];
  private notBefore = 0;
  /** Calls or rows turned away by a limit, since the last `takeDropped`. */
  private dropped = 0;

  constructor(private readonly reads: MeterReads) {}

  setRoot(ferret: string, root: Root | undefined): void {
    const f = this.state(ferret);
    if (f === undefined) return;
    if ((f.root === undefined ? undefined : keyOf(f.root)) === (root === undefined ? undefined : keyOf(root))) return;
    f.root = root;
    f.ring = [];
  }

  async start(ferret: string, id: string, file: string, offset: number, at: number, now: number): Promise<void> {
    const f = this.state(ferret);
    if (f?.open.has(id) === true) return; // the same call heard twice (a feed that started again)
    if (f === undefined || f.open.size >= LIMITS.openCalls) {
      this.dropped++;
      this.push({ ferret, file, offset, start: at, end: null, cpuMs: null, peakBytes: null, how: 'none', looks: 0 });
      return;
    }
    const call: Call = {
      id,
      file,
      offset,
      start: at,
      rootKey: f.root === undefined ? undefined : keyOf(f.root),
      looks: 0,
      base: undefined,
      owner: undefined,
      seen: 0,
      ownerTicks: 0,
      pages: undefined,
      overlap: false,
      end: undefined,
    };
    if (f.open.size > 0 || f.follow.length > 0) call.overlap = true;
    for (const other of f.open.values()) other.overlap = true;
    f.open.set(id, call);
    const look = await this.lookAt(ferret, f, now);
    if (look === undefined) return;
    const before = f.ring.filter(r => r.at <= at && at - r.at <= LIMITS.freshMs).at(-1);
    call.base = (before ?? f.ring.at(-1))?.work;
    this.observe(f, look);
  }

  async end(ferret: string, id: string, at: number, now: number): Promise<void> {
    const f = this.ferrets.get(ferret);
    const call = f?.open.get(id);
    if (f === undefined || call === undefined) return;
    call.end = at;
    const look = await this.lookAt(ferret, f, now);
    if (look !== undefined) this.observe(f, look);
    f.open.delete(id);
    const sameRoot = call.rootKey !== undefined && f.root !== undefined && call.rootKey === keyOf(f.root);
    if (look === undefined || !sameRoot) return void this.finish(f, call, undefined, 'none');
    if (call.owner !== undefined && subtreeOf(look, call.owner).length > 0) {
      f.follow.push(call); // its command outlives its call: its row waits for the command
      return;
    }
    if (call.overlap) {
      const clear = call.owner !== undefined && call.seen >= 2;
      return void this.finish(f, call, clear ? call.ownerTicks : undefined, clear ? 'own' : 'shared');
    }
    const used = call.base === undefined ? undefined : workOf(look) - call.base;
    this.finish(f, call, used !== undefined && used >= 0 ? used : undefined, 'own');
  }

  /** The periodic look at every ferret with a call open or followed; `shed` stretches it (the machine is busy). */
  async tick(now: number, shed: boolean): Promise<void> {
    const every = shed ? LIMITS.shedLookEveryMs : LIMITS.lookEveryMs;
    for (const [ferret, f] of this.ferrets) {
      for (const call of [...f.open.values()])
        if (now - call.start > LIMITS.followMs) {
          f.open.delete(call.id);
          this.finish(f, call, undefined, 'none');
        }
      for (const call of [...f.follow]) if (now - (call.end ?? now) > LIMITS.followMs) this.settle(f, call, null);
      if (f.open.size + f.follow.length === 0 || now - f.lastLook < every - 100) continue;
      const look = await this.lookAt(ferret, f, now);
      if (look !== undefined) this.observe(f, look, now);
    }
  }

  /** A ferret ended: the calls it still had open are written as not measured. Removed (`keep` false): nothing of it is written. */
  forget(ferret: string, keep = true): void {
    const f = this.ferrets.get(ferret);
    if (f === undefined) return;
    if (keep) for (const call of [...f.open.values(), ...f.follow]) this.finish(f, call, undefined, 'none');
    else this.waiting = this.waiting.filter(r => r.ferret !== ferret);
    this.ferrets.delete(ferret);
  }

  /** The finished rows, handed over once. */
  drain(): MeterRow[] {
    const out = this.waiting;
    this.waiting = [];
    return out;
  }

  takeDropped(): number {
    const n = this.dropped;
    this.dropped = 0;
    return n;
  }

  private state(ferret: string): FerretState | undefined {
    let f = this.ferrets.get(ferret);
    if (f === undefined) {
      if (this.ferrets.size >= LIMITS.ferrets) return undefined;
      f = { name: ferret, root: undefined, open: new Map(), follow: [], ring: [], lastLook: 0 };
      this.ferrets.set(ferret, f);
    }
    return f;
  }

  private async lookAt(ferret: string, f: FerretState, now: number): Promise<Look | undefined> {
    if (f.root === undefined || now < this.notBefore) return undefined;
    const others = [...this.ferrets].flatMap(([name, other]) =>
      name !== ferret && other.root !== undefined ? [other.root] : [],
    );
    const began = this.reads.cost();
    const look = await this.reads.look(f.root, others, now).catch(() => undefined);
    if (this.reads.cost() - began > LIMITS.slowLookMs) this.notBefore = now + LIMITS.slowPauseMs;
    if (look === undefined) return undefined;
    f.lastLook = now;
    f.ring.push({ at: now, work: workOf(look) });
    if (f.ring.length > 6) f.ring.shift();
    return look;
  }

  /** Folds one look into every open and followed call: who owns which top process, and the memory seen. */
  private observe(f: FerretState, look: Look, now = look.at): void {
    for (const call of [...f.follow]) {
      const sub = call.owner === undefined ? [] : subtreeOf(look, call.owner);
      if (sub.length === 0) this.settle(f, call, now);
      else {
        call.looks++;
        this.fold(call, sub);
      }
    }
    if (f.follow.length > 0) for (const call of f.open.values()) call.overlap = true;
    const claimed = new Set(
      [...f.open.values(), ...f.follow].flatMap(c => (c.owner === undefined ? [] : [keyOf(c.owner)])),
    );
    const fits = new Map<Call, Proc[]>();
    const unowned = [...f.open.values()].filter(c => c.owner === undefined);
    for (const call of unowned)
      fits.set(
        call,
        topsFor(look, call.start).filter(p => !claimed.has(keyOf(p))),
      );
    for (const call of unowned) {
      const mine = fits.get(call) ?? [];
      const only = mine.length === 1 ? mine[0] : undefined;
      if (only !== undefined && unowned.filter(c => fits.get(c)?.includes(only)).length === 1) call.owner = only;
    }
    for (const call of f.open.values()) {
      call.looks++;
      if (call.owner !== undefined) {
        const sub = subtreeOf(look, call.owner);
        if (sub.length > 0) this.fold(call, sub);
      } else if (!call.overlap) {
        const fresh = look.procs.slice(1).filter(p => p.startMs >= call.start - LIMITS.claimMs);
        if (fresh.length > 0) call.pages = Math.max(call.pages ?? 0, pagesOf(fresh));
      }
    }
  }

  private fold(call: Call, sub: readonly Proc[]): void {
    call.seen++;
    call.ownerTicks = Math.max(call.ownerTicks, cpuOf(sub));
    call.pages = Math.max(call.pages ?? 0, pagesOf(sub));
  }

  /** A followed command ended (or ran out its six hours: end unknown): its row is written with what was last seen. */
  private settle(f: FerretState, call: Call, endedAt: number | null): void {
    f.follow = f.follow.filter(c => c !== call);
    this.finish(f, call, call.seen > 0 ? call.ownerTicks : undefined, 'own', endedAt);
  }

  private finish(
    f: FerretState,
    call: Call,
    ticks: number | undefined,
    how: MeterRow['how'],
    endedAt: number | null = call.end ?? null,
  ): void {
    const measured = how === 'own' && ticks !== undefined;
    this.push({
      ferret: f.name,
      file: call.file,
      offset: call.offset,
      start: call.start,
      end: endedAt,
      cpuMs: measured ? Math.round(ticks * TICK_MS) : null,
      peakBytes: measured && call.pages !== undefined ? call.pages * PAGE_BYTES : null,
      how: measured || how !== 'own' ? how : 'none',
      looks: call.looks,
    });
  }

  private push(row: MeterRow): void {
    if (this.waiting.length >= LIMITS.waitingRows) this.dropped++;
    else this.waiting.push(row);
  }
}

/** The processes (not the root) that began within a call's claim window and whose parent did not: the tops of what the call started. */
function topsFor(look: Look, start: number): Proc[] {
  const near = (p: Proc): boolean => Math.abs(p.startMs - start) <= LIMITS.claimMs;
  const inside = new Set(
    look.procs
      .slice(1)
      .filter(near)
      .map(p => p.pid),
  );
  return look.procs.slice(1).filter(p => near(p) && !inside.has(p.ppid));
}
