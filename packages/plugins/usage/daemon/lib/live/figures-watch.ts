/**
 * WHO IS LOOKING, AND WHEN WHAT THEY LOOK AT MOVES.
 *
 * A read of a usage page is the sign of interest: Time, Context, Calls and Pack name one ferret (Pack and Context its members
 * too); Insights with its running ferrets and Usage name all that run. The daemon remembers that for 90 s and, only while it
 * does, looks at the files of the ferrets named (their fold stamp: a look at the end of the file, no text, nothing built). When
 * something moved it says so ONCE for the whole machine, at most every 2.5 s: an event that carries no ferret id, so there is
 * nothing in it for a reader to be shown outside its lineage. No page open anywhere: no look, no event, no cost.
 *
 * The page's own slow read (every 60 s while it hears events) keeps its interest alive.
 */
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { packOf } from '../context/analyzer.ts';

/** How long a read keeps its ferrets watched. */
export const INTEREST_MS = 90_000;
/** The most often one event is sent for the whole machine. */
export const ANNOUNCE_GAP_MS = 2_500;
/** The most ferrets looked at in one pass: a machine with more is looked at in its first this many. */
export const WATCH_LIMIT = 80;
/** A ferret no longer watched is looked at this many more passes, and counted as moved: its last line may come after its state. */
export const SETTLE_PASSES = 2;
/** The most ferrets a page's interest is kept for: a read of a made-up or refused id never gets here, and a flood is bounded anyway. */
export const MAX_ROOTS = 200;

export interface FiguresWatchDeps {
  readonly nowMs: () => number;
  readonly ferrets: () => Promise<readonly FerretSummary[]>;
  /** The fold stamp of one ferret: `undefined` while it is not at rest (or has no fold yet). */
  readonly stamp: (ferret: FerretId) => Promise<string | undefined>;
  /** Says "something moved" to everyone who listens. */
  readonly announce: () => void;
}

export class FiguresWatch {
  readonly #roots = new Map<string, number>();
  #allAt = Number.NEGATIVE_INFINITY;
  readonly #last = new Map<string, string | undefined>();
  readonly #states = new Map<string, string>();
  /** Ferrets that stopped being looked at (a turn ended, the page moved on), looked at this many more passes and said to have moved. */
  readonly #settling = new Map<string, number>();
  #dirty = false;
  #announcedAt = Number.NEGATIVE_INFINITY;
  #passing = false;

  constructor(private readonly deps: FiguresWatchDeps) {}

  /** A page read this ferret (and so its helpers). */
  touch(ferret: string): void {
    const now = this.deps.nowMs();
    this.#roots.delete(ferret);
    // The oldest interest goes first when the list is full (a map keeps the order things were put in).
    if (this.#roots.size >= MAX_ROOTS)
      for (const oldest of this.#roots.keys()) {
        this.#roots.delete(oldest);
        break;
      }
    this.#roots.set(ferret, now);
  }

  /** How many ferrets are held as read by a page (the list is capped). */
  get roots(): readonly string[] {
    return [...this.#roots.keys()];
  }

  /** Something the pages show moved without a ferret's file moving (a session newly in the index). Said only while someone looks. */
  noteMoved(): void {
    if (this.watching) this.#dirty = true;
  }

  /** A page read what every running ferret adds to (Insights with its running ferrets, Usage). */
  touchAll(): void {
    this.#allAt = this.deps.nowMs();
  }

  /** Anyone looking right now? */
  get watching(): boolean {
    const now = this.deps.nowMs();
    return now - this.#allAt < INTEREST_MS || [...this.#roots.values()].some(at => now - at < INTEREST_MS);
  }

  /**
   * One pass: looks at the ferrets somebody is looking at, and announces when one moved and the gap since the last event has
   * passed. Does nothing, and costs nothing, when nobody is looking. Never overlaps itself.
   */
  async tick(): Promise<void> {
    const now = this.deps.nowMs();
    for (const [ferret, at] of this.#roots) if (now - at >= INTEREST_MS) this.#roots.delete(ferret);
    if (!this.watching) {
      this.#last.clear();
      this.#states.clear();
      this.#settling.clear();
      this.#dirty = false;
      return;
    }
    if (this.#passing) return;
    this.#passing = true;
    try {
      const all = await this.deps.ferrets();
      const watched = new Map<string, FerretSummary>();
      if (now - this.#allAt < INTEREST_MS)
        for (const ferret of all) if (ferret.state === 'working') watched.set(ferret.id, ferret);
      const byId = new Map(all.map(ferret => [ferret.id as string, ferret]));
      for (const root of this.#roots.keys()) {
        const summary = byId.get(root);
        if (summary === undefined) continue;
        watched.set(summary.id, summary);
        for (const member of packOf(summary, all)) watched.set(member.id, member);
      }
      const ids = [...watched.keys()].slice(0, WATCH_LIMIT);
      const kept = new Set(ids);
      // A ferret that was looked at and no longer is (it left 'working', or the page moved on) was moving a moment ago: it is said
      // to have moved now, and looked at once more after it settled, because the last line of a turn may come after the state.
      for (const id of this.#last.keys())
        if (!kept.has(id) && !this.#settling.has(id)) this.#settling.set(id, SETTLE_PASSES);
      for (const id of this.#settling.keys()) if (kept.has(id)) this.#settling.delete(id);
      const looked = [...ids, ...this.#settling.keys()];
      for (const id of looked) {
        const stamp = await this.deps.stamp(id as FerretId).catch(() => undefined);
        const state = byId.get(id)?.state ?? 'gone';
        const seen = this.#last.has(id);
        const before = this.#last.get(id);
        const left = this.#settling.has(id);
        // Moved: it was seen before and then (a) its state changed, or (b) it is working and not at rest, or (c) it is at rest on a
        // different fold than before, or (d) it was at rest and no longer is (the file grew past the fold: lines nobody read yet),
        // or (e) it is settling after it was watched. A ferret first seen is not a move (the page that asked has its figures); one
        // that is idle and has been past its fold since the last pass is not a NEW move.
        const moved =
          left ||
          (seen &&
            (this.#states.get(id) !== state ||
              (stamp === undefined ? state === 'working' || before !== undefined : stamp !== before)));
        if (!left) {
          this.#last.set(id, stamp);
          this.#states.set(id, state);
        }
        if (moved) this.#dirty = true;
      }
      for (const [id, passes] of this.#settling) {
        if (passes <= 1) {
          this.#settling.delete(id);
          this.#last.delete(id);
          this.#states.delete(id);
        } else this.#settling.set(id, passes - 1);
      }
      if (this.#dirty && this.deps.nowMs() - this.#announcedAt >= ANNOUNCE_GAP_MS) {
        this.#dirty = false;
        this.#announcedAt = this.deps.nowMs();
        this.deps.announce();
      }
    } finally {
      this.#passing = false;
    }
  }
}
