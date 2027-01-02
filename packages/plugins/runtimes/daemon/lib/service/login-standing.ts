import type { LoginView } from '@ferretry/plugin-logins/contract';

/** What Logins says happened to a login (`logins.changed`). */
export interface LoginNews {
  readonly loginId: LoginView['id'];
  readonly change: string;
}

/**
 * TELLS A REAL CHANGE OF A LOGIN FROM A NEW NUMBER. Logins says `logins.changed` with `status` for both, so that every open page reads again, and
 * a working login brings a new number every few minutes. The fleet is planned from what a login IS (its sign-in, its switch, its runtimes), never
 * from how much of it is used, so a number must not plan it again.
 *
 * What a login was is known from the last news about it. The first `status` of each login since the daemon started counts as real, and so does
 * one whose login cannot be read: a change is never lost, at worst the fleet is looked at once more.
 */
export class LoginStanding {
  readonly #held = new Map<string, string>();

  constructor(private readonly get: (id: LoginView['id']) => Promise<LoginView | undefined>) {}

  /** Whether this news may change the fleet. Never rejects. */
  async moved({ loginId, change }: LoginNews): Promise<boolean> {
    let now: string;
    try {
      now = standingOf(await this.get(loginId));
    } catch {
      this.#held.delete(loginId);
      return true;
    }
    const before = this.#held.get(loginId);
    this.#held.set(loginId, now);
    return change !== 'status' || before !== now;
  }
}

/** A login without its numbers and without what moves by itself: when it was checked, the sentence that says so, its next renewal. */
function standingOf(login: LoginView | undefined): string {
  if (login === undefined) return '';
  const { usage: _usage, checkNow: _checkNow, renewal: _renewal, status, ...rest } = login;
  return JSON.stringify({ ...rest, status: [status.word, status.reason, status.planType] });
}
