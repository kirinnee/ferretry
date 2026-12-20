import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

interface Event {
  readonly work: (retrying: boolean) => Promise<void>;
  retrying: boolean;
}

/** Owns asynchronous port/timer work until it commits. Overflow leaves recovery to report uncertainty, never to resend. */
export class EventRetry {
  private readonly events: Event[] = [];
  private running = false;
  private stopped = false;
  private warned = false;
  private overflow = false;
  private delay = 1_000;
  private cancel: Cancel | undefined;

  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly warn: () => void,
    private readonly recover: () => Promise<void>,
  ) {}

  enqueue(work: (retrying: boolean) => Promise<void>): void {
    if (this.stopped) return;
    if (this.events.length === 200) this.overflow = true;
    else this.events.push({ work, retrying: false });
    this.start();
  }

  dispose(): void {
    this.stopped = true;
    this.cancel?.();
    this.events.length = 0;
  }

  private start(): void {
    if (this.running || this.stopped || this.cancel !== undefined) return;
    this.running = true;
    // drain handles every rejection, including the recovery work after overflow.
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (!this.stopped && (this.events.length > 0 || this.overflow)) {
        const event = this.events[0];
        if (event === undefined) {
          this.overflow = false;
          try {
            await this.recover();
          } catch (error) {
            this.overflow = true;
            throw error;
          }
        } else {
          await event.work(event.retrying);
          this.events.shift();
        }
        this.delay = 1_000;
      }
    } catch {
      if (this.stopped) return;
      if (this.events[0] !== undefined) this.events[0].retrying = true;
      if (!this.warned) {
        this.warned = true;
        try {
          this.warn();
        } catch {
          /* A failed logger cannot drop the event either. */
        }
      }
      this.cancel = this.clock.after(milliseconds(this.delay), () => {
        this.cancel = undefined;
        this.start();
      });
      this.delay = Math.min(30_000, this.delay * 2);
    } finally {
      this.running = false;
    }
  }
}
