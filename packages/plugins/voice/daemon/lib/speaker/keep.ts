import type { SpeakerLock } from './lock.ts';

/**
 * THE SPEAKER PRINT ACROSS A REOPEN. A voice-mode session opens a new stream whenever the old one ends (a lost link, a class
 * change, a tunnel that went quiet), and each stream used to start its lock afresh, so the caller was "learning" again after
 * every reopen. The lock of a stream that ended is kept here, in memory only, for the SAME device and the SAME voice-mode
 * session, and the next stream of that session takes it back. A NEW session (the person turned voice mode off and on) finds
 * nothing and learns afresh, as does a different device, and nothing is ever written to disk or logged: the print lives in
 * this process for at most {@link PRINT_LEASE_MS} after its stream ended and is gone with the daemon.
 *
 * One print per device (a device holds one voice-mode session at a time), so this is bounded by the paired devices.
 */

/** How long the print of a stream that ended waits for its session's next stream. */
export const PRINT_LEASE_MS = 10 * 60_000;

/** What one stream is given: take the print of its session back at its start, hand it over at its end. */
export interface PrintKeep {
  /** The print kept for this session, taken out of the keep (the stream now holds it); `undefined` when there is none. */
  readonly take: (session: string | undefined) => SpeakerLock | undefined;
  /** The stream ended: keep its print for the session's next stream. */
  readonly put: (session: string | undefined, lock: SpeakerLock) => void;
}

interface Held {
  readonly session: string;
  readonly lock: SpeakerLock;
  readonly until: number;
}

export class PrintKeeper {
  private readonly held = new Map<string, Held>();

  /** The keep one device's streams use. */
  forDevice(device: string, nowMs: () => number): PrintKeep {
    return {
      take: session => {
        this.sweep(nowMs());
        const kept = this.held.get(device);
        if (kept === undefined || session === undefined || kept.session !== session) return undefined;
        this.held.delete(device);
        return kept.lock;
      },
      put: (session, lock) => {
        if (session === undefined) return;
        this.sweep(nowMs());
        this.held.set(device, { session, lock, until: nowMs() + PRINT_LEASE_MS });
      },
    };
  }

  private sweep(now: number): void {
    for (const [device, { until }] of this.held) if (until <= now) this.held.delete(device);
  }
}
