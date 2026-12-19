/**
 * A login ended (expired, revoked, rejected): what Ferrets does about the ferrets running on it.
 *
 * Logins decides a login is dead (its own file read, never a transcript word) and tells Ferrets through
 * `FerretsApi.markLoginEnded / markLoginRestored`, keyed by login id plus the sign-in number (`signIn`). Dead is a LEVEL:
 * Logins re-asserts it on every health pass, so every effect here is idempotent on that key and nothing depends on an
 * event being replayed.
 *
 * This module only sets or clears the session STATUS `login_ended` (the status writer). It never moves a ferret to
 * another login (the Warden's), never revives one and never opens a notice (Logins' own).
 */

/** Statuses a ferret holds while its agent is alive and a login can end under it: only these become `login_ended`. */
const LIVE_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'thinking',
  'tool_running',
  'awaiting_user',
  'awaiting_question',
  'interrupted',
  'rate_limited',
  'waiting',
]);

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/**
 * A live ferret's state document with its status set to `login_ended`, or `undefined` when nothing would change (not live,
 * already `login_ended`, or a document that is not an object). Only `status` changes; every other field keeps its value.
 */
export function endedDocument(current: unknown): Readonly<Record<string, unknown>> | undefined {
  const document = asRecord(current);
  if (document === undefined) return undefined;
  if (typeof document.status !== 'string' || !LIVE_STATUSES.has(document.status)) return undefined;
  return { ...document, status: 'login_ended' };
}

/**
 * A `login_ended` document put back to `running` (its login is alive again), or `undefined` when its status is anything
 * else: a status something else decided is never undone by a restore. The turn watch settles `running` to the real turn
 * state on its next look.
 */
export function restoredDocument(current: unknown): Readonly<Record<string, unknown>> | undefined {
  const document = asRecord(current);
  if (document === undefined || document.status !== 'login_ended') return undefined;
  return { ...document, status: 'running' };
}

/** What the ledger holds about one ended login. */
export interface EndedLogin {
  readonly signIn: number;
  readonly reason: string;
}

/**
 * Which logins are ended right now, by sign-in number. In memory only: Logins re-asserts the level every pass, so a
 * restart loses nothing it cannot say again.
 */
export class LoginEndedLedger {
  private readonly ended = new Map<string, EndedLogin>();
  /** The newest sign-in number a restore carried, per login: a late `ended` of an older sign-in never undoes a newer restore. */
  private readonly restoredAt = new Map<string, number>();

  /**
   * Records sign-in `signIn` of `loginId` as ended. The counter goes UP on every sign-in (`LoginView.signInCounter`) and an
   * ended login carries the counter it ended AT: sign-in 1 dies (`mark(1)`), is signed in again (`restore(2)`), and that
   * sign-in dies (`mark(2)`). So only a sign-in OLDER than the newest restore is refused (a late, replayed `ended`), and
   * the same number as the newest restore is the NEXT death. False when it is refused or already held.
   */
  mark(loginId: string, signIn: number, reason: string): boolean {
    const restored = this.restoredAt.get(loginId);
    const held = this.ended.get(loginId);
    if (restored !== undefined && signIn < restored) return false;
    if (held !== undefined && held.signIn >= signIn) return false;
    this.ended.set(loginId, { signIn, reason });
    return true;
  }

  /**
   * Clears `loginId` when `signIn` is STRICTLY newer than the ended sign-in (a restore is a new sign-in, so its counter is
   * above the one that ended); false when it was not ended or `signIn` is not newer, so a replayed restore of the
   * sign-in BEFORE a death never undoes it.
   */
  restore(loginId: string, signIn: number): boolean {
    const held = this.ended.get(loginId);
    if (held === undefined || signIn <= held.signIn) return false;
    this.ended.delete(loginId);
    this.restoredAt.set(loginId, Math.max(signIn, this.restoredAt.get(loginId) ?? signIn));
    return true;
  }

  isEnded(loginId: string | undefined): boolean {
    return loginId !== undefined && this.ended.has(loginId);
  }
}

/** What marking needs from the rest of Ferrets. */
export interface LoginEndedDeps {
  /** The ferrets that are not stopped, each with the login it effectively runs on (its runtime's login when it names none). */
  liveFerrets(): Promise<readonly { readonly id: string; readonly login: string | undefined }[]>;
  /** Sets (`ended`) or clears (`restored`) the status on one ferret under its session lock; answers whether the document changed. */
  write(ferret: string, mark: 'ended' | 'restored'): Promise<boolean>;
  /** The login a ferret runs on (its record's own), or `undefined` when it names none. */
  loginOf(ferret: string): string | undefined;
  /** Passes a hint to the kind that holds the login (`LoginKind.hintEnded`): never throws, never awaited. */
  hint(login: string): void;
}

/** The two `FerretsApi` entries, bound to a ledger and the ferrets it acts on. */
export interface LoginEnded {
  markLoginEnded(loginId: string, signIn: number, reason: string): Promise<void>;
  markLoginRestored(loginId: string, signIn: number): Promise<void>;
  /** Whether the ferret's login is ended now: what a dying pane's exit is read against ({@link endOfExit}). */
  isEnded(loginId: string | undefined): boolean;
  /**
   * A harness said this ferret's sign-in ended (a `login-ended` dialog): asks Logins to read that login's file soon. A
   * HINT only: it sets no status, and a ferret on no named login hints nothing.
   */
  hintEnded(ferret: string): void;
}

/**
 * `markLoginEnded`: every live ferret on `loginId` becomes `login_ended`. A repeat of the same `loginId + signIn` still
 * walks the ferrets (a ferret that started on the login since is caught: the level is re-asserted), and writes nothing
 * for one already marked, so it is idempotent. An older sign-in than the one held is ignored.
 *
 * `markLoginRestored`: ferrets still `login_ended` on `loginId` go back to `running`. Both never throw for one ferret's
 * failed write: the next pass repeats it.
 */
export function createLoginEnded(deps: LoginEndedDeps, ledger: LoginEndedLedger = new LoginEndedLedger()): LoginEnded {
  const sweep = async (loginId: string, mark: 'ended' | 'restored'): Promise<void> => {
    for (const ferret of await deps.liveFerrets()) {
      if (ferret.login !== loginId) continue;
      await deps.write(ferret.id, mark).catch(() => false);
    }
  };
  return {
    async markLoginEnded(loginId, signIn, reason) {
      ledger.mark(loginId, signIn, reason);
      // Re-asserted on every call while the ledger says ended: a ferret that started on the login since is caught too.
      if (ledger.isEnded(loginId)) await sweep(loginId, 'ended');
    },
    async markLoginRestored(loginId, signIn) {
      if (!ledger.restore(loginId, signIn)) return;
      await sweep(loginId, 'restored');
    },
    isEnded: loginId => ledger.isEnded(loginId),
    hintEnded: ferret => {
      const login = deps.loginOf(ferret);
      if (login !== undefined) deps.hint(login);
    },
  };
}
