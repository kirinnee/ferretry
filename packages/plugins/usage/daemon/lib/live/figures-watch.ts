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
  #dirty = false;
  #announcedAt = Number.NEGATIVE_INFINITY;
  #passing = false;

  constructor(private readonly deps: FiguresWatchDeps) {}

  /** A page read this ferret (and so its helpers). */
  touch(ferret: string): void {
    this.#roots.set(ferret, this.deps.nowMs());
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
      for (const id of [...this.#last.keys()]) if (!watched.has(id)) this.#last.delete(id);
      for (const id of ids) {
        const stamp = await this.deps.stamp(id as FerretId).catch(() => undefined);
        // A ferret that is working and not at rest is moving; one at rest is moving only when its stamp is not the one before
        // (the first look at a ferret is not a move: the page that asked for it already has its figures).
        const moved =
          stamp === undefined
            ? watched.get(id)?.state === 'working'
            : this.#last.has(id) && this.#last.get(id) !== stamp;
        this.#last.set(id, stamp);
        if (moved) this.#dirty = true;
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
