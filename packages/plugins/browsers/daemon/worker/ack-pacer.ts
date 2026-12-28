/**
 * WHEN A SCREENCAST FRAME IS ACKNOWLEDGED to Chrome, which is what sets how many frames Chrome renders, encodes and hands over.
 *
 * Chrome sends the next frame only after the last was acknowledged, so a frame acknowledged at once on receipt (as this worker did) makes
 * Chrome produce as many as it can, whatever the viewers are sent: a moving page cost about 3.6 cores with one viewer at 5 pictures a second as
 * at 30, because everything but the delivery was paid for every frame. Holding the acknowledgement back until the cast's pace is due makes the
 * work follow the quickest viewer's wish.
 *
 * The time between two acknowledgements is the pace the cast wants MINUS how long Chrome takes to hand over the next frame once it is
 * allowed (measured on each round, smoothed), so frames ARRIVE about one pace apart, not one pace plus Chrome's own time. No pace (0, or none
 * said yet) acknowledges at once, as before. Frames of a cast that ended are never acknowledged afterwards.
 */
export interface AckPacerPorts {
  readonly now: () => number;
  readonly timers: {
    readonly set: (work: () => void, milliseconds: number) => unknown;
    readonly clear: (timer: never) => void;
  };
  /** Acknowledges one frame to Chrome. */
  readonly send: (sessionId: number) => void;
  /** The time between two pictures the cast wants, in ms; 0 or less for no pace. */
  readonly castMs: () => number;
}

/** The most a cast's pace may ask for between two pictures: one second. */
export const MAX_CAST_MS = 1_000;

/** The time between pictures a request names: a number from 0 to a second, and nothing else. */
export function castMsParam(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_CAST_MS)
    throw new Error(`castMs must be a number from 0 to ${String(MAX_CAST_MS)}`);
  return value;
}

/** How much of the newest measure of Chrome's own time counts: half, so one slow frame does not set the pace for the next ten. */
const LATENCY_WEIGHT = 0.5;

export class AckPacer {
  private readonly waiting: number[] = [];
  private lastAckAt: number | undefined;
  private latency = 0;
  private timer: unknown;
  private ended = false;

  constructor(private readonly ports: AckPacerPorts) {}

  /** A frame arrived and wants its acknowledgement. */
  arrived(sessionId: number): void {
    if (this.ended) return;
    // Only a frame that came after an acknowledgement with nothing waiting says how long Chrome takes to deliver one.
    if (this.lastAckAt !== undefined && this.waiting.length === 0) {
      // Never more than one pace: a page that stood still for a minute took a minute to send its next picture, which says nothing about Chrome's own
      // time and would leave the next ten pictures unheld.
      const taken = Math.min(Math.max(0, this.ports.now() - this.lastAckAt), Math.max(0, this.ports.castMs()));
      this.latency = this.latency === 0 ? taken : this.latency * (1 - LATENCY_WEIGHT) + taken * LATENCY_WEIGHT;
    }
    this.waiting.push(sessionId);
    this.drain();
  }

  /**
   * The cast ended (the last viewer left, the page stopped, or the cast starts again): every frame still waiting is acknowledged now, so Chrome is never
   * left holding a frame nobody answered and a picture that goes on from here cannot freeze. No timer is left.
   */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.timer !== undefined) this.ports.timers.clear(this.timer as never);
    this.timer = undefined;
    for (const sessionId of this.waiting.splice(0)) this.ports.send(sessionId);
  }

  /** The pace changed: what waits is looked at again under it. */
  changed(): void {
    if (this.ended || this.timer === undefined) return;
    this.ports.timers.clear(this.timer as never);
    this.timer = undefined;
    this.drain();
  }

  private drain(): void {
    if (this.timer !== undefined) return;
    while (this.waiting.length > 0 && !this.ended) {
      // A clock set back leaves the last acknowledgement ahead of now: it counts from now, so what waits goes after one gap, not after the whole step.
      if (this.lastAckAt !== undefined && this.ports.now() < this.lastAckAt) this.lastAckAt = this.ports.now();
      const gap = Math.max(0, this.ports.castMs() - this.latency);
      const wait = this.lastAckAt === undefined ? 0 : this.lastAckAt + gap - this.ports.now();
      if (wait > 0) {
        this.timer = this.ports.timers.set(() => {
          this.timer = undefined;
          this.drain();
        }, wait);
        return;
      }
      this.lastAckAt = this.ports.now();
      const sessionId = this.waiting.shift() as number;
      this.ports.send(sessionId);
    }
  }
}
