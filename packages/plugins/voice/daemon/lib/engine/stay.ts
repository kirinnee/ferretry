import { type Duration, minutes } from '@ferretry/std';

/** An engine leaves memory this long after its last use. */
export const IDLE_UNLOAD = minutes(10);

/** After a call it does so sooner: together the four engines of a call hold 1.5 to 2 GB. */
export const AFTER_CALL_UNLOAD = minutes(1);

/** An engine that leaves memory by itself. */
export interface Resting {
  /** Loaded and not in use, it leaves after this long; one that is not loaded does nothing. */
  rest(after: Duration): void;
  /** Loaded and only kept for the next time, it leaves now and answers `true` once it is gone. Absent: it never makes room for another. */
  giveWay?(): Promise<boolean>;
}

/**
 * HOW LONG AN ENGINE STAYS IN MEMORY once nobody uses it: one rule for hearing, the reply voice, the speaker lock and the stop words. One minute
 * after the last call on any device, ten after anything else (a dictation, a test in Settings), so that a press soon after does not wait for a load.
 * A load that lands only after its call has ended is asked the same, so it leaves too.
 */
export class Stay {
  private calls = 0;
  private others = 0;
  /** The last use was a call, or a call that only began to open. */
  private wasCall = false;
  private readonly engines: { readonly engine: Resting; readonly hears: boolean }[] = [];

  /** `hears`: a dictation uses it as well. */
  add(engine: Resting, { hears }: { readonly hears: boolean } = { hears: false }): void {
    this.engines.push({ engine, hears });
  }

  /** How long an engine used just now may stay. */
  idle(): Duration {
    return this.wasCall && this.calls + this.others === 0 ? AFTER_CALL_UNLOAD : IDLE_UNLOAD;
  }

  /** HEARING FIRST: every engine that is only kept for the next time leaves now, for hearing that would not fit beside it. */
  async giveWay(): Promise<boolean> {
    const left = await Promise.all(this.engines.map(async ({ engine }) => (await engine.giveWay?.()) === true));
    return left.includes(true);
  }

  /** A call begins to open: its engines load before its stream is there, which may never come. */
  opening(): void {
    if (this.others === 0) this.wasCall = true;
  }

  /** A stream of this kind is open until the returned function is called (twice is the same as once). */
  open(purpose: 'chat' | 'dictate' | 'test'): () => void {
    const call = purpose === 'chat';
    if (call) this.calls += 1;
    else this.others += 1;
    this.wasCall = call;
    // What a call before it left with one minute stays for this one.
    if (call && this.calls === 1) for (const { engine } of this.engines) engine.rest(IDLE_UNLOAD);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      if (!call) {
        this.others -= 1;
        return;
      }
      this.calls -= 1;
      if (this.calls > 0) return;
      this.wasCall = this.others === 0;
      for (const { engine, hears } of this.engines) if (!hears || this.others === 0) engine.rest(AFTER_CALL_UNLOAD);
    };
  }
}
