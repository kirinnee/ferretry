import { AskForbiddenError } from './api.ts';
import type { RaiseParsed } from './input.ts';

/**
 * Who may speak for someone else (PLAN §4 / W0b fix M2). `by` on a call is a TRANSPORT's decision: only the plugins named
 * here (Asks' own routes and the Agenda plugin's, which carry the owner's or a device's act, and Tidy's close route, which passes the verified calling ferret) are believed when they pass
 * one. Every other caller is pinned to its own id, whatever its payload says, so a plugin cannot answer, snooze or dismiss
 * as the owner by writing `by: 'host'`. A1 inherits this list from the contract, like v1's `TELLING_PLUGINS`.
 */
export const TRANSPORT_PLUGINS: ReadonlySet<string> = new Set(['asks', 'agenda', 'tidy']);

/** The actor a call acts as: the transport's `by`, else the caller's own id. */
export const actorOf = (caller: string, by: string | undefined): string =>
  by !== undefined && TRANSPORT_PLUGINS.has(caller) ? by : caller;

/** The owner's acts: the host's admin token, or a paired device. */
export const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

/** Only the owner speaks for the owner: an owner action (the machine agenda's verbs) is never a lead's. */
export function requireOwner(by: string, what: string): void {
  if (!isOwner(by)) throw new AskForbiddenError(`${what} is the owner's; "${by}" may not`);
}

/** The raiser id the Warden raises under; an ask it raised stays the owner's to answer (N2). */
export const WARDEN_RAISER = 'warden';

/**
 * Who started whom, as Ferrets knows it: a port the implementation is handed (the bridge's deps, A1's constructor),
 * never a payload claim. `isLeadOf(lead, ferret)` is true when `lead` started `ferret`, directly or through a chain of
 * leads. A ferret is never its own lead, and a chain that cannot be read is "no" (this widens authority).
 */
export interface AskLineage {
  isLeadOf(lead: string, ferret: string): Promise<boolean>;
}

/** What an answer, snooze or dismissal is aimed at: the board the ask is on, and whether only the owner may act on it. */
export interface AskTarget {
  /** The ferret whose board holds the ask; `undefined` for an ask on the machine agenda (no ferret leads that). */
  readonly ferret: string | undefined;
  /** A Warden escalation: the owner's alone, whatever the lineage. */
  readonly ownerOnly: boolean;
}

/** Whether `by` is the owner, or a lead over the ferret whose ask this is (never over a Warden escalation). */
export async function isOwnerOrLead(by: string, target: AskTarget, lineage: AskLineage): Promise<boolean> {
  if (isOwner(by)) return true;
  if (target.ownerOnly || target.ferret === undefined) return false;
  return await lineage.isLeadOf(by, target.ferret);
}

/**
 * Answer, snooze or dismiss (N2): the OWNER, or a LEAD over its own sub-ferret's ask (the lineage rule of today's
 * `overSubFerret`). A Warden escalation is the owner's alone; a ferret never answers its own ask, nor an unrelated
 * ferret's, and a plugin never answers at all (it is no ferret, so no lineage reaches it).
 */
export async function requireOwnerOrLead(
  by: string,
  target: AskTarget,
  lineage: AskLineage,
  what: string,
): Promise<void> {
  if (!(await isOwnerOrLead(by, target, lineage)))
    throw new AskForbiddenError(`${what} is the owner's, or its lead's over a sub-ferret; "${by}" may not`);
}

/** An agent raise is the ferret's own: `from` must be the caller's ferret, so an agent writes only its own asks. */
export function checkRaiseAuthority(input: Pick<RaiseParsed, 'raisedBy' | 'from'>, by: string): void {
  if (input.raisedBy === 'agent' && input.from !== by)
    throw new AskForbiddenError(`an agent raise is the ferret's own: "${by}" may not raise as "${input.from ?? ''}"`);
}

/** `close`, whatever its reason, is the owner's or the raiser's. A raiser is one that raised it through this API. */
export function requireOwnerOrRaiser(by: string, raiser: string | undefined): void {
  if (isOwner(by) || (raiser !== undefined && raiser === by)) return;
  throw new AskForbiddenError(`closing is the owner's or the raiser's; "${by}" is neither`);
}

/**
 * The raiser id an engine-side prefix can carry: a plugin id (kebab), the only kind of caller that owns an `apply` hook
 * or reads `answers`. An owner, a device or a ferret raiser has no such door.
 */
export const RAISER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/u;
