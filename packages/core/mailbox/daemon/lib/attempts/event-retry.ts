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
  private recovering = false;
  private delay = 1_000;
  private cancel: Cancel | undefined;

  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly warn: () => void,
    private readonly recover: () => Promise<void>,
    private readonly drained?: () => Promise<void>,
  ) {}

  /** Public work includes the head; the event doing its own work only waits for later arrivals. */
  hasPending(insideEvent: boolean): boolean {
    return this.events.length > (insideEvent ? 1 : 0) || this.overflow || this.recovering;
  }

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
    let active: Event | undefined;
    try {
      while (!this.stopped) {
        if (this.events.length === 0 && !this.overflow) {
          await this.drained?.();
          if (this.events.length === 0 && !this.overflow) break;
          continue;
        }
        const event = this.events[0];
        if (event === undefined) {
          this.overflow = false;
          this.recovering = true;
          try {
            await this.recover();
          } catch (error) {
            this.overflow = true;
            throw error;
          } finally {
            this.recovering = false;
          }
        } else {
          active = event;
          await event.work(event.retrying);
          this.events.shift();
          active = undefined;
        }
        this.delay = 1_000;
      }
    } catch {
      if (this.stopped) return;
      if (active !== undefined) active.retrying = true;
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
