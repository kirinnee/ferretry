/**
 * WHO IS LOOKING, AND WHEN WHAT THEY LOOK AT MOVES.
 *
 * A read of a usage page is the sign of interest: Time, Context, Calls and Pack name one ferret (Pack and Context its members
 * too); Insights with its running ferrets and Usage name all that run. The daemon remembers that for 90 s and, only while it
 * does, looks at the files of the ferrets named (their fold stamp: a look at the end of the file, no text, nothing built). When
 * something moved it says so ONCE for the whole machine, at most every 2.5 s: an event that carries no ferret id, so there is
 * nothing in it for a reader to be shown outside its lineage. No page open anywhere: no look, no event, no cost.
 *
 * The page's own timer read (5 s while a ferret on it runs, a minute where nothing does) keeps its interest alive.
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

interface FiguresWatchDeps {
  readonly nowMs: () => number;
  readonly ferrets: () => Promise<readonly FerretSummary[]>;
  /** Where one ferret's transcript is (its file's name and size): `undefined` when it cannot be read. No fold is needed. */
  readonly mark: (ferret: FerretId) => Promise<string | undefined>;
  /** Says "something moved" to everyone who listens. */
  readonly announce: () => void;
  /** This ferret moved: what is held of it (its figure) is older than the news. Optional; nothing is read by it. */
  readonly moved?: (ferret: FerretId) => void;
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
  #steady = 0;
  #lastWall: number | undefined;

  constructor(private readonly deps: FiguresWatchDeps) {}

  /**
   * The time every distance here is counted in. It never goes back and never stands still when the machine's clock is set back:
   * a step back counts as no time at all and the next step counts again (a clock set back an hour must not silence the watch for an
   * hour). A step forward counts in full, which at worst lets an interest lapse early; the page's next read renews it.
   */
  #now(): number {
    const wall = this.deps.nowMs();
    if (this.#lastWall !== undefined) this.#steady += Math.max(0, wall - this.#lastWall);
    this.#lastWall = wall;
    return this.#steady;
  }

  /** A page read this ferret (and so its helpers). */
  touch(ferret: string): void {
    const now = this.#now();
    // A ferret already in the list KEEPS ITS PLACE (setting an existing key does not move it): two big packs that are read in turn
    // would otherwise shuffle the list, and the cap would let different ferrets in each time, each a "first look" and so a move.
    if (!this.#roots.has(ferret) && this.#roots.size >= MAX_ROOTS) {
      // Full: the interest that was read longest ago goes.
      let oldest: string | undefined;
      for (const [id, at] of this.#roots)
        if (oldest === undefined || at < (this.#roots.get(oldest) ?? now)) oldest = id;
      if (oldest !== undefined) this.#roots.delete(oldest);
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
    this.#allAt = this.#now();
  }

  /** Anyone looking right now? */
  get watching(): boolean {
    const now = this.#now();
    return now - this.#allAt < INTEREST_MS || [...this.#roots.values()].some(at => now - at < INTEREST_MS);
  }

  /**
   * One pass: looks at the ferrets somebody is looking at, and announces when one moved and the gap since the last event has
   * passed. Does nothing, and costs nothing, when nobody is looking. Never overlaps itself.
   */
  async tick(): Promise<void> {
    const now = this.#now();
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
      const byId = new Map(all.map(ferret => [ferret.id as string, ferret]));
      // The ferrets of the pages that are OPEN come first, so the page's own ferret never falls out of the cap behind the merely
      // running ones.
      for (const root of this.#roots.keys()) {
        const summary = byId.get(root);
        if (summary === undefined) continue;
        watched.set(summary.id, summary);
        for (const member of packOf(summary, all)) watched.set(member.id, member);
      }
      if (now - this.#allAt < INTEREST_MS)
        for (const ferret of all)
          if (ferret.state === 'working' && !watched.has(ferret.id)) watched.set(ferret.id, ferret);
      const ids = [...watched.keys()].slice(0, WATCH_LIMIT);
      const kept = new Set(ids);
      // A ferret that was looked at and no longer is (it left 'working', or the page moved on) was moving a moment ago: it is said
      // to have moved now, and looked at once more after it settled, because the last line of a turn may come after the state.
      // Only a ferret that is not watched at all any more settles. One cut by the cap is not a move: it keeps its last look, and when
      // it is let in again it is compared with that, not taken for new.
      for (const id of this.#last.keys())
        if (!watched.has(id) && !this.#settling.has(id)) this.#settling.set(id, SETTLE_PASSES);
      for (const id of this.#settling.keys()) if (kept.has(id)) this.#settling.delete(id);
      const looked = [...ids, ...this.#settling.keys()];
      for (const id of looked) {
        const mark = await this.deps.mark(id as FerretId).catch(() => undefined);
        const state = byId.get(id)?.state ?? 'gone';
        const seen = this.#last.has(id);
        const before = this.#last.get(id);
        const left = this.#settling.has(id);
        // Moved: (a) it is settling after it was watched; (b) it is the FIRST look at it (a line may have landed between the page's
        // read and this look, and a page that comes back after 90 s must be told what it missed: one extra read, a 304 for Context and
        // Pack); (c) its file's name or size, or its state, is not what the last look saw. A ferret that cannot be read is a move only
        // when it BECOMES unreadable (or at the first look), never again while it stays so.
        const moved = left || !seen || this.#states.get(id) !== state || before !== mark;
        if (!left) {
          this.#last.set(id, mark);
          this.#states.set(id, state);
        }
        if (moved) {
          this.#dirty = true;
          this.deps.moved?.(id as FerretId);
        }
      }
      for (const [id, passes] of this.#settling) {
        if (passes <= 1) {
          this.#settling.delete(id);
          this.#last.delete(id);
          this.#states.delete(id);
        } else this.#settling.set(id, passes - 1);
      }
      if (this.#dirty && this.#now() - this.#announcedAt >= ANNOUNCE_GAP_MS) {
        this.#dirty = false;
        this.#announcedAt = this.#now();
        this.deps.announce();
      }
    } finally {
      this.#passing = false;
    }
  }
}
