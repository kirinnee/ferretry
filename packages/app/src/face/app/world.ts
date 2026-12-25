/**
 * THE WORLD A FACE IS GIVEN (piece 7, 1b): the feed turned into level 1, and nothing else.
 *
 * Made up for this face and this page: ferret numbers 1, 2, 3 ... in the order a ferret was first seen, never reused until the
 * page is closed. The map from a number back to the real ferret STAYS HERE; the frame only ever hears numbers. A name is a
 * callsign of ours or `Ferret 3` (`publicName`); nothing else a person typed goes through. The result is checked by
 * `faceWorldProblem` before it is sent, and a world that fails it is not sent at all.
 */
import { FACE_LIMITS, type FaceFerret, type FaceWorld, faceWorldProblem, publicName } from '../../fy-render/bounds.ts';
import type { FaceFeedSnapshot } from './feed.ts';

/** What the window says: size, phone, dark, reduced motion. */
export interface FaceView {
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly dark: boolean;
  readonly still: boolean;
}

/** The family word of a harness, from the plugin's own: `claude`, `codex` or `other`. */
export function harnessFamily(word: string): string {
  const lower = word.toLowerCase();
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('codex')) return 'codex';
  return 'other';
}

export class WorldMaker {
  private readonly numbers = new Map<string, number>();
  private readonly keys = new Map<number, string>();
  private last = 0;

  /** `onList`: whether a name is one of ours; before the list is loaded it answers no, so everybody is `Ferret N`. */
  constructor(private readonly onList: (name: string) => boolean) {}

  /** The real ferret a face's number names, or `undefined` for a number that was never given. */
  keyOf(id: number): string | undefined {
    return this.keys.get(id);
  }

  numberOf(key: string): number | undefined {
    return this.numbers.get(key);
  }

  private numberFor(key: string): number {
    const known = this.numbers.get(key);
    if (known !== undefined) return known;
    this.last += 1;
    this.numbers.set(key, this.last);
    this.keys.set(this.last, key);
    return this.last;
  }

  /** The world, or `undefined` when what would go out fails the seam's own check (nothing is sent then). */
  make(feed: FaceFeedSnapshot, view: FaceView, open: string | undefined, now: number): FaceWorld | undefined {
    const rows = feed.ferrets.slice(0, FACE_LIMITS.ferrets);
    const present = new Set(rows.map(row => row.key));
    const ferrets: FaceFerret[] = rows.map(row => {
      const id = this.numberFor(row.key);
      const lead = row.lead !== undefined && row.lead !== row.key && present.has(row.lead) ? row.lead : undefined;
      return {
        id,
        name: publicName(id, row.name, this.onList),
        state: row.state,
        minutes: Math.max(0, Math.floor((now - row.since) / 60_000)),
        harness: harnessFamily(row.harness),
        ...(lead === undefined ? {} : { helperOf: this.numberFor(lead) }),
        asks: feed.asks.get(row.key) ?? 0,
      };
    });
    const openId = open === undefined || !present.has(open) ? undefined : this.numbers.get(open);
    const world: FaceWorld = {
      ferrets,
      needsYou: feed.needsYou,
      ...(openId === undefined ? {} : { open: openId }),
      ...view,
    };
    return faceWorldProblem(world) === undefined ? world : undefined;
  }
}
