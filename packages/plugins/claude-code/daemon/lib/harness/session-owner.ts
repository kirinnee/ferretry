/**
 * Who a Claude Code conversation belongs to, and the copy that belongs to another account. Pure: no disk, no clock.
 *
 * Claude Code writes `{type: 'session-owner', accountUuid, organizationUuid, sessionId}` records into a conversation (one
 * per launch), and a conversation whose owner is not the account signed in stops at "This session belongs to another
 * account". A moved ferret is resumed on a COPY whose owner records name the target login, so that screen never opens;
 * the source file is never edited. Only ids are read or written here: never a token or any other secret.
 */
import { namesScratch } from './scratch-folder.ts';

export type Json = Record<string, unknown>;

/** The ids Claude Code compares: the signed-in account and its organization (from the target login's own account file). */
export interface OwnerAccount {
  readonly accountUuid: string;
  readonly organizationUuid: string;
}

/**
 * How a conversation stands against the account a launch signs in as:
 *   - `none`: it carries no owner record, so there is nothing to align;
 *   - `same`: every owner record names that account;
 *   - `other`: some owner record names another account (or names none);
 *   - `unknown`: it has owner records but the launch's account could not be read, which is never guessed.
 */
export type OwnerState = 'none' | 'same' | 'other' | 'unknown';

const isOwner = (record: Json): boolean => record.type === 'session-owner';

export function ownerState(records: readonly Json[], account: OwnerAccount | undefined): OwnerState {
  const owners = records.filter(isOwner);
  if (owners.length === 0) return 'none';
  if (account === undefined) return 'unknown';
  return owners.every(
    record => record.accountUuid === account.accountUuid && record.organizationUuid === account.organizationUuid,
  )
    ? 'same'
    : 'other';
}

/**
 * One record of the copy: an owner record names `account`; any record that carries the old conversation id carries the
 * new one; every other byte of the record is kept. A copy each time: the argument is untouched.
 */
export function ownedAs(record: Json, account: OwnerAccount, oldId: string, newId: string): Json {
  // A copied environment line still names the OLD conversation's scratch folder: it is marked as copied, so nobody reads it as the new one's.
  const renamed =
    record.sessionId === oldId
      ? { ...record, sessionId: newId, ...(namesScratch(record) ? { forkedFrom: { sessionId: oldId } } : {}) }
      : { ...record };
  return isOwner(record)
    ? { ...renamed, accountUuid: account.accountUuid, organizationUuid: account.organizationUuid }
    : renamed;
}
