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

/** How much of the newest measure of Chrome's own time counts: half, so one slow frame does not set the pace for the next ten. */
const LATENCY_WEIGHT = 0.5;

import { appendFileSync } from 'node:fs';
export class AckPacer {
  private log(what: string): void {
    try {
      appendFileSync(
        '/tmp/ackpacer.log',
        `${what} t=${Math.round(this.ports.now())} castMs=${this.ports.castMs()} latency=${Math.round(this.latency)} waiting=${this.waiting.length}\n`,
      );
    } catch {}
  }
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
      const taken = Math.max(0, this.ports.now() - this.lastAckAt);
      this.latency = this.latency === 0 ? taken : this.latency * (1 - LATENCY_WEIGHT) + taken * LATENCY_WEIGHT;
    }
    this.log('arrive');
    this.waiting.push(sessionId);
    this.drain();
  }

  /** The cast ended: no acknowledgement is sent for what still waits, and no timer is left. */
  end(): void {
    this.ended = true;
    this.waiting.length = 0;
    if (this.timer !== undefined) this.ports.timers.clear(this.timer as never);
    this.timer = undefined;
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
      this.log('ack');
      this.ports.send(sessionId);
    }
  }
}
