import { createHash } from 'node:crypto';
import type { DaemonId, SecretImportId } from '../../../contract/index.ts';

/**
 * What a `copy-accounts` passkey proof is bound to (docs/grants.md): `cpa_` and the whole SHA-256 of ONE exact copy of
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
  // Whole, never shortened: the target picks the offer's key, so a short digest could be searched for two copies that share it.
  return `cpa_${createHash('sha256').update(text).digest('hex')}`;
}

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/**
 * The words the passkey prompt shows for the exact copy: where it goes (the target's whole daemon id, to compare with the
 * fingerprint the other machine shows), how many accounts and secrets, and whether 2FA codes travel. Never a value, and no name
 * a caller supplied: the id is the one the offer's own signature proved.
 */
export function copyAccountsWords(target: CopyAccountsTarget): string {
  return `Copy ${plural(target.accounts.length, 'account', 'accounts')} and ${plural(target.names.length, 'secret', 'secrets')}, ${target.seeds ? 'with 2FA codes' : 'without 2FA codes'}, to ${target.targetDaemonId}`;
}

/**
 * What an `import-accounts` proof is bound to when the accounts arrive by a COPY from another machine: `imp_` and the whole
 * SHA-256 of the import id, the accounts it names and whether seeds are saved. It has its own label, so it can never equal
 * the subject of an export-file import; the ids and the seeds flag are read from the bundle's authenticated header, so a carrier
 * that edits either asks for another proof.
 */
export function cloneImportSubject(input: {
  readonly importId: SecretImportId;
  readonly accounts: readonly string[];
  readonly seeds: boolean;
}): `imp_${string}` {
  const text = JSON.stringify([
    'ferretry.import-accounts.clone.v1',
    input.importId,
    sorted(input.accounts),
    input.seeds,
  ]);
  // Whole, never shortened: the source picks the list.
  return `imp_${createHash('sha256').update(text).digest('hex')}`;
}

/** The words the target's passkey prompt shows: how many accounts, from which machine, with or without seeds. Never a value. */
export function cloneImportWords(input: {
  readonly accounts: readonly string[];
  readonly seeds: boolean;
  readonly sourceDaemonId: DaemonId;
}): string {
  return `Save ${plural(input.accounts.length, 'account', 'accounts')} copied from ${input.sourceDaemonId}, ${input.seeds ? 'with 2FA codes' : 'without 2FA codes'}`;
}
