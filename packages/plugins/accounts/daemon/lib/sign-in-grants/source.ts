import type { AccountId, AccountKey, GrantMissReason, LoginFieldRole } from '../../../contract/routes/index.ts';
import type { SignInGrantLedger } from './ledger.ts';
import type { ScriptedOriginsView, SignInGrant } from './matcher.ts';

/**
 * WHAT A GRANT SOURCE ANSWERS (docs/input-requests.md, "Standing rule fills"): the one shape the Vault's fill path reads
 * a pre-approval through. A standing rule (`rules.ts`) is the only source left: task plans are gone (owner ruling
 * 17 Dec, "A grant covers what a plan pre-approved"), and the just-in-time grant is read at the sign-in's own door, not
 * here.
 */

/** What a grant's last check before typing reads, beside the grant itself: who asks, from where, typing what. */
export interface GrantFillAt {
  readonly sessionId: string;
  /** The session's stamped board project, as the fill's sighting read it. */
  readonly project: string | undefined;
  readonly roles: readonly LoginFieldRole[];
  readonly now: number;
}

/** A grant checked again right before its write: still good, or why not (`reason` absent: it could not be told). */
export type GrantVerdict = { readonly ok: true } | { readonly ok: false; readonly reason?: GrantMissReason };

/** What the input service asks of the grants: which apply to a session, an account's key, and the writes back. */
export interface SignInGrantSource {
  /**
   * Whether grant fills run at all. A grant fill closes the card itself, and an app that can't show that would refuse
   * the request list; there is no older peer in 5.0 (I209, I219 removed), so the source answers true. The method stays
   * so a source the Vault reads can still be switched off whole.
   */
  enabled(): boolean;
  /** The grants that are about a sign-in in this session: in force, spent or stopped, the soonest to expire first. */
  of(sessionId: string): readonly SignInGrant[];
  /** An account's immutable key now, or nothing when the store can't say. */
  keyOf(account: AccountId): Promise<AccountKey | undefined>;
  readonly ledger: SignInGrantLedger;
  /** A fill opened a new attempt: one use of the grant is spent, in `sessionId`. */
  used(grant: SignInGrant, at: number, sessionId: string): void;
  /** A miss that stops the grant: every later fill under it asks. */
  stopped(grant: SignInGrant, because: GrantMissReason): Promise<void>;
  /** Checks a grant again, with I/O, right before the second match (a standing rule's stored proof and pinned facts). */
  verify(grant: SignInGrant): Promise<GrantVerdict>;
  /**
   * The LAST check before typing, synchronous (it runs as `held()` / `proceed()`, with nothing awaited before the
   * write): whatever the source alone knows about the grant still holds.
   */
  holds(grant: SignInGrant, at: GrantFillAt): boolean;
  /** The session's STAMPED board project (a rule's project scope), or nothing. Never resolved from a folder. */
  projectOf(sessionId: string): Promise<string | undefined>;
  /** Where page scripts ran across the machine (a rule's check 15b). */
  scriptedOrigins(): ScriptedOriginsView;
  /** AN AGENT SCRIPT IS ABOUT TO RUN (Browsers, via the Vault): until the returned function is called, no standing rule fills anywhere. */
  running?(): () => void;
  /** A PAGE SCRIPT RAN on `host`, or somewhere unreadable (`undefined`): every standing rule pinned there is stopped. */
  scriptedOn?(host: string | undefined): void;
}
