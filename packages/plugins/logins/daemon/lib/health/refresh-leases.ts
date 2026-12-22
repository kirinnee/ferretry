/**
 * The login-refresh lease. A Codex refresh is a harness child that rewrites the login's one `auth.json` (and its refresh
 * token is single-use), so nothing may START on the login while that child runs, and the refresh never begins while a
 * start is under way on it.
 *
 * Both sides are Logins' own code, so the lease lives here: the health job takes it ({@link RefreshLeases.tryHoldRefresh})
 * and the Codex launch hook (`kinds.ts` `credential`, the one path every Codex start passes) holds it for the start and
 * waits at most {@link LAUNCH_WAIT_MS} for a refresh already running ({@link RefreshLeases.holdLaunch}) and REFUSES the start
 * when that wait runs out.
 * Process-local on purpose: one daemon owns a login's store.
 */
import { milliseconds } from '@ferretry/std';
import type { Clock } from '@ferretry/kernel/contract';

/**
 * How long a start waits for a refresh that is already running on its login. Strictly longer than the whole refresh bound:
 * a renew-now floor save gets 5 s, then the entire refresh (catalog, status flight, store work and child) gets 30 s via the
 * health Clock. The lease still waits for a started child's confirmed exit before releasing. READ, not measured.
 */
export const LAUNCH_WAIT_MS = 40_000;

/** A start waited for a running refresh and it was still running: the start is refused, never run beside it. */
export class LaunchWaitTimeout extends Error {
  constructor(login: string) {
    super(
      `the login ${login} is being renewed right now and did not finish in time, so the ferret was not started; try again in a minute`,
    );
    this.name = 'LaunchWaitTimeout';
  }
}

export class RefreshLeases {
  readonly #refreshing = new Map<string, Promise<void>>();
  readonly #launches = new Map<string, number>();
  readonly #launchVersion = new Map<string, number>();

  /** Monotonic launch admission count: detects even a launch that completed during a roster read. */
  launchVersion(login: string): number {
    return this.#launchVersion.get(login) ?? 0;
  }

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
   * returned function ends it (idempotent). A wait that times out THROWS {@link LaunchWaitTimeout} and holds nothing: a start
   * beside a live renewal would spend the same single-use refresh token twice.
   */
  async holdLaunch(login: string, timeoutMs: number = LAUNCH_WAIT_MS): Promise<() => void> {
    this.#launchVersion.set(login, this.launchVersion(login) + 1);
    const running = this.#refreshing.get(login);
    if (running !== undefined) {
      let cancel: () => void = () => undefined;
      const timeout = new Promise<'late'>(resolve => {
        cancel = this.clock.after(milliseconds(timeoutMs), () => resolve('late'));
      });
      try {
        const first = await Promise.race([running.then(() => 'done' as const), timeout]);
        if (first === 'late' && this.#refreshing.get(login) === running) throw new LaunchWaitTimeout(login);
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
