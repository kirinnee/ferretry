import type { Instant } from '@ferretry/std';
import type { LoginEnded, NoticesState } from '../../../contract/index.ts';

/** One login, as the notice pass reads it: the level (`ended`), the counter, and the dates the reminders count from. */
export interface LoginNoticeRow {
  readonly id: string;
  /** The person's own label, shown instead of the id when there is one. */
  readonly label?: string;
  /** Where its ferrets can go at all (`movePlace`): two logins with the same word can swap them. */
  readonly place?: string;
  /** Its ferrets may move by themselves: `set` where its file says so, `unset` where nobody said anything. Absent: they may not. */
  readonly moves?: 'set' | 'unset';
  readonly signInCounter?: number;
  readonly ended?: LoginEnded;
  /** The login is the one kept in the person's own terminal: signed in again there with `claude`, not from Settings. */
  readonly terminal?: true;
  /** How many live ferrets on this login are parked as `login_ended`. Absent (no Ferrets) reads as none. */
  readonly waiting?: number;
  /** Which ferrets those are. Absent when they could not be read (Ferrets off, or its read failed): not known is not none. */
  readonly waiters?: readonly string[];
  /**
   * When the current sign-in happened, for a Claude subscription login only. NO source sets it today (measure M-1 has not
   * said what the subscription's life is), so the subscription reminder is off and this stays absent.
   */
  readonly signedInAt?: Instant;
  /** When a 1-year token was made (a token login). Absent: no token reminder. */
  readonly tokenIssuedAt?: Instant;
}

/** The notice pass's one input. A read of Logins' own state; it never returns a credential. */
export interface LoginNoticeReader {
  rows(): Promise<readonly LoginNoticeRow[]>;
}

/** What the notices remember between passes, in Logins' own state. */
export interface NoticeMemoryStore {
  read(): Promise<NoticesState>;
  write(next: NoticesState): Promise<void>;
}
