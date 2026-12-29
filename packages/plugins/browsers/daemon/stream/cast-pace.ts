/**
 * HOW OFTEN ONE PAGE'S CAST IS ASKED FOR A PICTURE: the fastest of what its viewers want, changed at most once a second.
 *
 * Each viewer says the time between pictures it wishes (`PicturePace.castMs`: its own pace, the ordinary one when it asked for none, a slow
 * one while its way is behind). The page's cast keeps the SMALLEST, so one viewer that asks for 30 a second gets them while another, on a
 * slower way, is still sent no more than it asked for (the viewer's own pace holds it back, never the page's). A viewer that leaves takes its
 * wish along. The number is bounded from 5 to 30 pictures a second, and a change is applied at once only when the last one is a second old:
 * a way that flickers between slow and quick never makes the cast restart its pace more than once a second, the newest wish wins at the end.
 */
import type { FrameClock, FrameTimer } from './contracts.ts';

/** The fastest cast: 30 pictures a second. */
export const FASTEST_CAST_MS = 33;
/** The slowest cast: 5 pictures a second. */
export const SLOWEST_CAST_MS = 200;
/** What a viewer that asked for nothing wants: 15 a second. */
export const ORDINARY_CAST_MS = 66;
/** The least time between two changes of the cast's pace. */
export const CAST_PACE_CHANGE_MS = 1_000;

/** The pace a set of wishes comes to: the smallest, inside the bounds. A page nobody wants a picture of keeps the ordinary pace. */
export const castMsOf = (wishes: readonly (number | undefined)[]): number => {
  if (wishes.length === 0) return ORDINARY_CAST_MS;
  const least = Math.min(...wishes.map(wish => wish ?? ORDINARY_CAST_MS));
  return Math.min(SLOWEST_CAST_MS, Math.max(FASTEST_CAST_MS, Math.round(least)));
};

/** What one viewer wishes of the page's cast: the time between pictures (nothing until it said), and crisp pictures while the page moves. */
export interface CastWish {
  readonly castMs?: number | undefined;
  readonly crisp?: boolean | undefined;
}

/** Crisp in motion only when EVERY viewer wishes it: the pictures are the same for all, and nobody is sent the larger ones for somebody else. */
export const crispOf = (wishes: readonly CastWish[]): boolean =>
  wishes.length > 0 && wishes.every(wish => wish.crisp === true);

/** One page's pace in effect, and what is waiting to be put in effect when the second is over. */
export class CastPace {
  private applied: number;
  private appliedAt: number | undefined;
  private wanted: number;
  private appliedCrisp = false;
  private wantedCrisp = false;
  private timer: FrameTimer | undefined;
  private disposed = false;

  constructor(
    private readonly clock: FrameClock,
    private readonly apply: (castMs: number, crisp: boolean) => void,
    initialMs: number = ORDINARY_CAST_MS,
  ) {
    this.applied = initialMs;
    this.wanted = initialMs;
  }

  /** The pace now in effect. */
  current(): number {
    return this.applied;
  }

  /** Whether the pictures are crisp while the page moves, now in effect. */
  crisp(): boolean {
    return this.appliedCrisp;
  }

  /** The viewers' wishes are as these now: put in effect at once when the last change is a second old, otherwise when the second is over. */
  want(wishes: readonly CastWish[]): void {
    if (this.disposed) return;
    this.wanted = castMsOf(wishes.map(wish => wish.castMs));
    this.wantedCrisp = crispOf(wishes);
    if (this.timer !== undefined) return;
    if (!this.another()) return;
    const wait = this.appliedAt === undefined ? 0 : this.appliedAt + CAST_PACE_CHANGE_MS - this.clock.now();
    if (wait <= 0) {
      this.put();
      return;
    }
    this.timer = this.clock.schedule(() => {
      this.timer = undefined;
      if (!this.disposed && this.another()) this.put();
    }, wait);
  }

  dispose(): void {
    this.disposed = true;
    this.timer?.cancel();
    this.timer = undefined;
  }

  private another(): boolean {
    return this.wanted !== this.applied || this.wantedCrisp !== this.appliedCrisp;
  }

  private put(): void {
    this.applied = this.wanted;
    this.appliedCrisp = this.wantedCrisp;
    this.appliedAt = this.clock.now();
    this.apply(this.applied, this.appliedCrisp);
  }
}
