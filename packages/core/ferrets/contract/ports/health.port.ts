import type { FerretId } from '@ferretry/kernel/contract';

/** The health mark the Warden puts on a ferret it judges stuck. */
export interface HealthApi {
  /**
   * Additive (Warden's alone, c58-55): marks a RUNNING ferret's health `stalled` (`stalled` true) or takes the mark off again
   * (`stalled` false: only if its health is still `stalled`; it then returns to `healthy`). Status and every other field are
   * untouched, and a more telling mark (`crashed`, `rate_limited`) is never overwritten. A ferret that is not running, or
   * unknown, or whose health already says what was asked, is a no-op that answers `false`; otherwise `true`. Any other
   * consumer is refused with a 403 `forbidden`.
   */
  markStalled?(ferret: FerretId, stalled: boolean): Promise<boolean>;
  /**
   * Logins' alone (a login ended): tells Ferrets that sign-in number `signIn` of `loginId` ended for `reason` (a word of
   * Logins' own closed set), so every live ferret on that login can be marked `login_ended`. Keyed by login id plus the
   * sign-in number, so a repeat is a no-op. Core cannot import Logins, hence the plain strings.
   *
   * NOT YET ACTED ON: the daemon answers it and does nothing until the core PR that writes the mark lands.
   */
  markLoginEnded?(loginId: string, signIn: number, reason: string): Promise<void>;
  /** The mirror: sign-in number `signIn` of `loginId` is alive again, so ferrets parked as `login_ended` may resume. A repeat is a no-op. NOT YET ACTED ON. */
  markLoginRestored?(loginId: string, signIn: number): Promise<void>;
}
