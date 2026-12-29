import type { ClearJob } from '../../../contract/index.ts';
import type { GrantMissReason } from './borrowed.ts';
import type { SignInGrant } from './borrowed-grants.ts';
import type { ObserveResult } from './ports.ts';

// Moved out of service.ts unchanged, so the 3,700-line class has room for the lines that route a sign-in run.

/** One grant that was tried on a card and did not fill it, and why. */
export interface GrantMiss {
  readonly grant: SignInGrant;
  readonly reason: GrantMissReason;
}

/** A grant's second match, at the write, failed: nothing is typed, and the card stays for the owner. */
export class GrantMissed extends Error {
  constructor(readonly reason: GrantMissReason) {
    super('a pre-approval did not cover this input; nothing was typed');
    this.name = 'GrantMissed';
  }
}

/** A grant could not be checked again before the write (its registry or the accounts unreadable): nothing is typed. */
export class GrantUnchecked extends Error {
  constructor() {
    super('a pre-approval could not be checked again; nothing was typed');
    this.name = 'GrantUnchecked';
  }
}

/** What a write under a grant does beyond a tap's: matches again on what was looked at, and clears a password later. */
export interface GrantWrite {
  /** Throws (nothing typed) when the grant, read again, no longer covers the facts just seen. */
  recheck(seen: Extract<ObserveResult, { readonly ok: true }>): Promise<void>;
  /** Whether the grant is still held, asked synchronously as the last thing before the write. */
  held(): boolean;
  /** A page password was typed, or may have been: what to check and empty before the hold (`holdMs`, on `names`) ends. */
  typed(job: ClearJob, holdMs: number, names: readonly string[]): void;
  /**
   * The write may have typed something and could not say (`did-not-move-on`), or a standing rule's terminal reader
   * changed before Enter (`program-changed`): the grant stops.
   */
  uncertain(because: 'did-not-move-on' | 'program-changed'): Promise<void>;
}
