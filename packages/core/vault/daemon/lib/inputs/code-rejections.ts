/**
 * WHEN A SITE REFUSES A CODE (docs/input-requests.md, "A code the site rejects"). A code is typed ONCE: when the site
 * rejects it, the machine never types it again and asks for a fresh one on a NEW request, and after
 * {@link CODE_REJECTION_LIMIT} rejections inside {@link CODE_REJECTION_WINDOW_MS} for one account it stops asking, because
 * repeated wrong codes can lock the account. This is only the count: pure, keyed by an account (or, for a code that was not
 * typed for a saved account, the place it was typed), holding times and never a code.
 */

/** How many rejections for one account end the asking. */
export const CODE_REJECTION_LIMIT = 3;

/** How long a rejection counts toward {@link CODE_REJECTION_LIMIT}: ten minutes. */
export const CODE_REJECTION_WINDOW_MS = 10 * 60 * 1000;

/** What a rejection comes to: ask once more, or stop. */
export type CodeRejectionVerdict = 'ask-again' | 'stop';

export class CodeRejections {
  private readonly times = new Map<string, readonly number[]>();

  /**
   * One more rejection at `now` for `account`. `stop` when it is the {@link CODE_REJECTION_LIMIT}th inside the window; the
   * count then starts again, so the owner's own try later is not refused for a rejection long gone.
   */
  record(account: string, now: number): CodeRejectionVerdict {
    this.forget(now);
    const inWindow = [...(this.times.get(account) ?? []), now];
    if (inWindow.length >= CODE_REJECTION_LIMIT) {
      this.times.delete(account);
      return 'stop';
    }
    this.times.set(account, inWindow);
    return 'ask-again';
  }

  /** Lets go of every rejection older than the window, for every account, so the map never grows without end. */
  private forget(now: number): void {
    for (const [account, times] of this.times) {
      const live = times.filter(at => now - at < CODE_REJECTION_WINDOW_MS);
      if (live.length === 0) this.times.delete(account);
      else if (live.length !== times.length) this.times.set(account, live);
    }
  }
}
