import { createHash } from 'node:crypto';
import type { DaemonId, SecretImportId } from '../../../contract/index.ts';

/**
 * What a `copy-accounts` passkey proof is bound to (docs/grants.md): `cpa_` and 24 hex digits of the SHA-256 of ONE exact copy of
 * accounts to another machine. Every part is taken from the VERIFIED offer and the request this daemon then seals — never from
 * what the caller says — so the machine the owner sees, the machine the digest names and the key the bundle is sealed to are
 * one fact. Names and handles are sorted: the same set in another order is the same copy, and a different set is another proof.
 */
export interface CopyAccountsTarget {
  readonly importId: SecretImportId;
  /** The target machine's daemon id: its fingerprint, shown to the owner whole. */
  readonly targetDaemonId: DaemonId;
  /** The offer's one-time public key (base64url), the key the bundle is sealed to. */
  readonly publicKey: string;
  readonly names: readonly string[];
  readonly accounts: readonly string[];
  readonly seeds: boolean;
}

const sorted = (values: readonly string[]): string[] => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export function copyAccountsSubject(target: CopyAccountsTarget): `cpa_${string}` {
  const text = JSON.stringify([
    'ferretry.copy-accounts.v1',
    target.importId,
    target.targetDaemonId,
    target.publicKey,
    sorted(target.names),
    sorted(target.accounts),
    target.seeds,
  ]);
  return `cpa_${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;
}

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/**
 * The words the passkey prompt shows for the exact copy: where it goes (the target's whole daemon id, to compare with the
 * fingerprint the other machine shows), how many accounts and secrets, and whether 2FA seeds travel. Never a value, and no name
 * a caller supplied: the id is the one the offer's own signature proved.
 */
export function copyAccountsWords(target: CopyAccountsTarget): string {
  return `Copy ${plural(target.accounts.length, 'account', 'accounts')} and ${plural(target.names.length, 'secret', 'secrets')}, ${target.seeds ? 'with 2FA seeds' : 'without 2FA seeds'}, to ${target.targetDaemonId}`;
}
