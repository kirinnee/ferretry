/**
 * WHEN A SITE REFUSES A CODE (docs/input-requests.md, "A code the site rejects"). A code is typed ONCE: when the site
 * rejects it, the machine never types it again and asks for a fresh one on a NEW request, and after
 * {@link CODE_REJECTION_LIMIT} rejections inside {@link CODE_REJECTION_WINDOW_MS} for one PLACE it stops asking, because
 * repeated wrong codes can lock the account. This is only the count: pure, keyed by the place the DAEMON saw (a host, or
 * `program@host`; never a name the ferret chose), whether the code was made from a saved key or typed by the owner,
 * holding times and never a code. The times are kept after the stop until the window ends, so the stop holds.
 */

/** How many rejections for one place end the asking. */
export const CODE_REJECTION_LIMIT = 3;

/** How long a rejection counts toward {@link CODE_REJECTION_LIMIT}: ten minutes. */
export const CODE_REJECTION_WINDOW_MS = 10 * 60 * 1000;

/** What a rejection comes to: ask once more, or stop. */
export type CodeRejectionVerdict = 'ask-again' | 'stop';

export class CodeRejections {
  private readonly times = new Map<string, readonly number[]>();

  /** One more rejection at `now` for `place`: `stop` once {@link CODE_REJECTION_LIMIT} stand inside the window. */
  record(place: string, now: number): CodeRejectionVerdict {
    this.forget(now);
    const inWindow = [...(this.times.get(place) ?? []), now];
    this.times.set(place, inWindow);
    return inWindow.length >= CODE_REJECTION_LIMIT ? 'stop' : 'ask-again';
  }

  /** Whether `place` is stopped at `now`: the limit stands inside the window, so no code is asked for it. */
  stopped(place: string, now: number): boolean {
    return (
      (this.times.get(place) ?? []).filter(at => now - at < CODE_REJECTION_WINDOW_MS).length >= CODE_REJECTION_LIMIT
    );
  }

  /** Lets go of every rejection older than the window, for every place, so the map never grows without end. */
  private forget(now: number): void {
    for (const [place, times] of this.times) {
      const live = times.filter(at => now - at < CODE_REJECTION_WINDOW_MS);
      if (live.length === 0) this.times.delete(place);
      else if (live.length !== times.length) this.times.set(place, live);
    }
  }
}
