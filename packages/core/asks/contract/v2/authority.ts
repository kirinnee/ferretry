import { AskForbiddenError } from './api.ts';
import type { RaiseParsed } from './input.ts';

/**
 * Who may speak for someone else (PLAN §4 / W0b fix M2). `by` on a call is a TRANSPORT's decision: only the plugins named
 * here (Asks' own routes and the Agenda plugin's, which carry the owner's or a device's act) are believed when they pass
 * one. Every other caller is pinned to its own id, whatever its payload says, so a plugin cannot answer, snooze or dismiss
 * as the owner by writing `by: 'host'`. A1 inherits this list from the contract, like v1's `TELLING_PLUGINS`.
 */
export const TRANSPORT_PLUGINS: ReadonlySet<string> = new Set(['asks', 'agenda']);

/** The actor a call acts as: the transport's `by`, else the caller's own id. */
export const actorOf = (caller: string, by: string | undefined): string =>
  by !== undefined && TRANSPORT_PLUGINS.has(caller) ? by : caller;

/** The owner's acts: the host's admin token, or a paired device. */
export const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

/** Only the owner answers, snoozes or takes the owner's own clear. */
export function requireOwner(by: string, what: string): void {
  if (!isOwner(by)) throw new AskForbiddenError(`${what} is the owner's; "${by}" may not`);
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
