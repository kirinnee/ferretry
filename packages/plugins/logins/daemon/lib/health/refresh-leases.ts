/**
 * The login-refresh lease. A Codex refresh is a harness child that rewrites the login's one `auth.json` (and its refresh
 * token is single-use), so nothing may START on the login while that child runs, and the refresh never begins while a
 * start is under way on it.
 *
 * Both sides are Logins' own code, so the lease lives here: the health job takes it ({@link RefreshLeases.tryHoldRefresh})
 * and the Codex launch hook (`kinds.ts` `credential`, the one path every Codex start passes) holds it for the start and
 * waits at most {@link LAUNCH_WAIT_MS} for a refresh already running ({@link RefreshLeases.holdLaunch}).
 * Process-local on purpose: one daemon owns a login's store.
 */
import { milliseconds } from '@ferretry/std';
import type { Clock } from '@ferretry/kernel/contract';

/** How long a start waits for a refresh that is already running on its login. */
export const LAUNCH_WAIT_MS = 30_000;

export class RefreshLeases {
  readonly #refreshing = new Map<string, Promise<void>>();
  readonly #launches = new Map<string, number>();

  constructor(private readonly clock: Pick<Clock, 'after'>) {}

  /** The refresh lease, or `undefined` when a start holds the login or a refresh already runs on it. Release is idempotent. */
  tryHoldRefresh(login: string): (() => void) | undefined {
    if (this.#refreshing.has(login) || (this.#launches.get(login) ?? 0) > 0) return undefined;
    let free: () => void = () => undefined;
    this.#refreshing.set(
      login,
      new Promise<void>(resolve => {
        free = resolve;
      }),
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#refreshing.delete(login);
      free();
    };
  }

  /** Whether a start holds the login now (a refresh is skipped while it does). */
  launching(login: string): boolean {
    return (this.#launches.get(login) ?? 0) > 0;
  }

  /** Whether a refresh holds the login now. */
  refreshing(login: string): boolean {
    return this.#refreshing.has(login);
  }

  /**
   * A start on `login`: waits (at most `timeoutMs`) for a refresh running on it, then marks the start in progress. The
   * returned function ends it (idempotent). A wait that times out still proceeds: the harness renews its own file on
   * first use, exactly as it would have.
   */
  async holdLaunch(login: string, timeoutMs: number = LAUNCH_WAIT_MS): Promise<() => void> {
    const running = this.#refreshing.get(login);
    if (running !== undefined) {
      let cancel: () => void = () => undefined;
      const timeout = new Promise<void>(resolve => {
        cancel = this.clock.after(milliseconds(timeoutMs), resolve);
      });
      try {
        await Promise.race([running, timeout]);
      } finally {
        cancel();
      }
    }
    this.#launches.set(login, (this.#launches.get(login) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.#launches.get(login) ?? 1) - 1;
      if (left <= 0) this.#launches.delete(login);
      else this.#launches.set(login, left);
    };
  }
}
