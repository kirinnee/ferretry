import type { Instant } from '@ferretry/std';
import type { LoginEnded } from '../../../contract/index.ts';

/** Where ferrets of an ended login went, and how many are still parked. Supplied by whoever knows (Warden, Ferrets). */
interface LoginNoticeFacts {
  /** How many ferrets moved off the login, and the logins they moved to (names only). */
  readonly moved?: { readonly count: number; readonly targets: readonly string[] };
  /** How many ferrets are still parked on it as `login_ended`. */
  readonly waiting?: number;
}

/** One login, as the notice pass reads it: the level (`ended`), the counter, and the dates the reminders count from. */
export interface LoginNoticeRow extends LoginNoticeFacts {
  readonly id: string;
  /** The person's own label, shown instead of the id when there is one. */
  readonly label?: string;
  readonly signInCounter?: number;
  readonly ended?: LoginEnded;
  /** When the current sign-in happened. The reader sets it ONLY for a Claude subscription login (the one kind whose sign-in has a time limit); absent: no subscription reminder. */
  readonly signedInAt?: Instant;
  /** When a 1-year token was made (a token login). Absent: no token reminder. */
  readonly tokenIssuedAt?: Instant;
}

/** The notice pass's one input. A read of Logins' own state; it never returns a credential. */
export interface LoginNoticeReader {
  rows(): Promise<readonly LoginNoticeRow[]>;
}
