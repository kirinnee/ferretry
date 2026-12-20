import type { BusApi, BusPeer, SendableApi } from '../../../contract/bus/index.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';

/**
 * THE ONE PEER A PLUGIN KEEPS FOR A HOSTED PROCESS, for the whole life of the daemon. A process comes and goes (it starts, is
 * restarted, is parked, stops); what a plugin holds does not. Every call and stream open goes to the process that is up AT THAT
 * MOMENT: while there is none the answer is `closed` (a call) or an ended stream, at once, never queued. A stream ends when its
 * process does, and the caller opens it again when `onState` says up. An event listener, which is not a request, is kept here
 * and attached to each process as it comes up, so it keeps hearing across a restart.
 */
export class ForwardingPeer<Remote extends SendableApi<Remote>> {
  readonly peer: BusPeer<Remote>;
  private readonly topics = new Map<
    string,
    { readonly listeners: Set<(body: never) => void>; stop: Cancel | undefined }
  >();
  private attached = false;

  /** `current` answers the peer of the process that is up now, or one that refuses everything while none is. */
  constructor(private readonly current: () => BusPeer<Remote>) {
    const forward = (): BusPeer<BusApi> => this.current() as unknown as BusPeer<BusApi>;
    const peer: BusPeer<BusApi> = {
      call: (id, method, body, ...rest) => forward().call(id, method, body, ...rest),
      cancel: id => forward().cancel(id),
      open: (topic, from, listener) => forward().open(topic, from, listener),
      onEvent: (topic, listener) => {
        let entry = this.topics.get(topic);
        if (entry === undefined) {
          entry = { listeners: new Set(), stop: undefined };
          this.topics.set(topic, entry);
          if (this.attached) this.hook(topic, entry);
        }
        entry.listeners.add(listener as (body: never) => void);
        return () => {
          const held = this.topics.get(topic);
          if (held === undefined) return;
          held.listeners.delete(listener as (body: never) => void);
          if (held.listeners.size > 0) return;
          held.stop?.();
          this.topics.delete(topic);
        };
      },
    };
    this.peer = peer as unknown as BusPeer<Remote>;
  }

  /** A process is up: every kept listener now hears it. */
  attach(): void {
    this.attached = true;
    for (const [topic, entry] of this.topics) {
      entry.stop?.();
      this.hook(topic, entry);
    }
  }

  /** The process is not up (anymore): its engine took its listeners with it; the kept ones wait for the next. */
  detach(): void {
    this.attached = false;
    for (const entry of this.topics.values()) {
      entry.stop?.();
      entry.stop = undefined;
    }
  }

  private hook(
    topic: string,
    entry: { readonly listeners: Set<(body: never) => void>; stop: Cancel | undefined },
  ): void {
    const upstream = this.current() as unknown as BusPeer<BusApi>;
    entry.stop = upstream.onEvent(topic, body => {
      for (const listener of [...entry.listeners]) {
        try {
          listener(body as never);
        } catch {
          // one listener's failure is its own
        }
      }
    });
  }
}
