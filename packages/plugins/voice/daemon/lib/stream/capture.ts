import { ECHO_TAIL_MS, TURN_MAX_MS, UNIT_MS } from '../../../contract/index.ts';

/** The echo tail in units: how long after the last heard unit the reply may still come back through the microphone. */
export const ECHO_TAIL_UNITS = Math.ceil(ECHO_TAIL_MS / UNIT_MS);

/** How far back a heard mark is kept, in units: a whole turn and its lead-in, so the onset of any open turn still has its mark. */
const HEARD_KEPT_UNITS = Math.ceil((TURN_MAX_MS + 10_000) / UNIT_MS);

/**
 * WHEN THE PHONE CAPTURED ITS SOUND, on the stream clock (review 3358 fix2). The phone's microphone makes one 40 ms uplink unit
 * after another, without gaps, and sends every one in order (muted units are silence, still sent): unit `k` holds the sound the
 * phone captured from `k × 40 ms` to `(k + 1) × 40 ms` after its first. That numbering is the phone's own capture clock, and it
 * is what places speech in time, never when a unit happened to arrive or when the machine got round to looking at it.
 *
 * Tying that clock to the stream clock needs one fact: no unit can arrive before its sound was captured. So the earliest any unit
 * arrived, less its place in the capture, bounds where the capture began; a unit held up on the way (a stalled uplink, a busy
 * socket) only arrives later and never moves it. Where it errs, it places speech EARLIER than it was (by the least one-way delay),
 * which only ever makes speech look less like it was said over a reply: an answer is kept, never dropped, for it.
 *
 * That bound is only as good as the fastest unit, so a link that is ALWAYS slow still places speech late (review 3361, 2). A device
 * that declared the audio timeline therefore marks each unit captured while its reply was heard (`heard`), and the machine reads
 * that mark instead: both facts are on the phone's own clock, so no delay on the way can move one against the other.
 */
export class CaptureClock {
  /** The stream-clock time the phone's capture began, as bounded by the units so far; `undefined` before the first. */
  private began: number | undefined;
  private arrived = 0;
  /** The units the device marked heard, as runs `[from, to)`, oldest first; only the last {@link HEARD_KEPT_UNITS} are kept. */
  private heardRuns: [number, number][] = [];

  /** One uplink unit arrived now (in order), `heard` its mark: returns its index on the capture clock. */
  arrive(nowMs: number, heard = false): number {
    const unit = this.arrived;
    this.arrived += 1;
    const bound = nowMs - (unit + 1) * UNIT_MS;
    this.began = this.began === undefined ? bound : Math.min(this.began, bound);
    if (heard) {
      const last = this.heardRuns.at(-1);
      if (last?.[1] === unit) last[1] = unit + 1;
      else this.heardRuns.push([unit, unit + 1]);
    }
    while ((this.heardRuns[0]?.[1] ?? Infinity) < this.arrived - HEARD_KEPT_UNITS) this.heardRuns.shift();
    return unit;
  }

  /** The stream-clock time the sound at `unit` (fractional: a sample inside it) was captured; `undefined` before any unit. */
  at(unit: number): number | undefined {
    return this.began === undefined ? undefined : this.began + unit * UNIT_MS;
  }

  /**
   * The stream-clock time the newest unit's sound ENDS: how much of the person's time the machine has heard. A phone that
   * captured less than real time (a busy page drops audio) falls behind the stream clock, and this stays with its sound: a
   * wait measured from a place on this clock is measured on it too, so it can only run longer than the stream clock, never shorter.
   */
  through(): number | undefined {
    return this.began === undefined ? undefined : this.began + this.arrived * UNIT_MS;
  }

  /**
   * Whether `unit` (fractional) is a heard unit or within the echo tail after a run of them: where the reply's own words can come
   * back, read from the device's own marks, so sound the phone lost while the reply played cannot move it.
   */
  heardNear(unit: number): boolean {
    const whole = Math.floor(unit);
    return this.heardRuns.some(([from, to]) => whole >= from && whole < to + ECHO_TAIL_UNITS);
  }

  /**
   * How long after the end of the newest heard run `unit` lies, in ms from the marks (0 or less: inside a run, by how far from its
   * end); `undefined` when no run began before it.
   */
  sinceHeardEndMs(unit: number): number | undefined {
    const whole = Math.floor(unit);
    const run = this.heardRuns.findLast(([from]) => from <= whole);
    if (run === undefined) return undefined;
    return whole < run[1] ? -(run[1] - whole) * UNIT_MS : (whole - run[1] + 1) * UNIT_MS;
  }

  /** Whether the device marked the unit that holds `unit` (fractional) as captured while its reply was heard. */
  heard(unit: number): boolean {
    const whole = Math.floor(unit);
    return this.heardRuns.some(([from, to]) => whole >= from && whole < to);
  }
}

/**
 * Whether the speech that began at `began` (a unit on the capture clock) was said over the reply. A device on the audio timeline
 * says so itself, unit by unit; for one that is not, the machine projects its reply's sound (`ReplyOut.playingAt`) against the
 * capture clock as above. Where nothing places the onset, it is not known to be over the reply, and an answer is kept.
 */
export function saidOverReply(
  began: number | undefined,
  capture: CaptureClock,
  timeline: boolean,
  playingAt: (ms: number) => boolean,
): boolean {
  if (began === undefined) return false;
  if (timeline) return capture.heard(began);
  const onsetMs = capture.at(began);
  return onsetMs !== undefined && playingAt(onsetMs);
}
