import { createHash } from 'node:crypto';

/** The sealed part of one entry: all the identity reads. A value is never opened for it. */
export interface SealedBytes {
  readonly iv: string;
  readonly ciphertext: string;
}

/**
 * The durable identity of one store's sealed entries: SHA-256 over the entries' names, nonces and ciphertext, sorted by name.
 *
 * It is the same after a restart and moves when ANY writer adds, changes or deletes an entry (this daemon, or an older binary after a
 * rollback, whatever fields its document carries): it reads the entries themselves and trusts no counter or token stored beside them.
 * It holds ciphertext only, so it may be written to a file; nothing about it opens a value. A store computes it when its document is
 * loaded or written and keeps it, so a read of the identity costs nothing.
 */
export function sealedIdentity(entries: Readonly<Record<string, SealedBytes>>): string {
  const lines = Object.entries(entries)
    .map(([name, entry]) => JSON.stringify([name, entry.iv, entry.ciphertext]))
    .sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
