/** Judging a copy WHOLE: the same words and the same checks before it is named and before a put-back trusts it. */
import { COPY_LIST_NAME } from '../../contract/copies.ts';
import type { CopyDisk, DiskEntry } from './disk.ts';

export const DATABASE = /\.(sqlite3?|db)$/u;
export const SIDECAR = /-(wal|shm)$/u;

/** What is wrong with the copy in `folder`, in a few words, or `undefined` when it is whole. */
export async function judge(
  disk: CopyDisk,
  folder: string,
  expected: readonly { readonly path: string; readonly size: number }[],
): Promise<string | undefined> {
  const found = new Map<string, DiskEntry>();
  const listed = new Set(expected.map(file => file.path));
  for (const entry of await disk.walk(folder)) {
    if (entry.kind !== 'file') continue;
    // Opening a copied database to check it makes its -shm (an index SQLite rebuilds): not something the copy lacked.
    if (entry.path.endsWith('-shm') && !listed.has(entry.path)) continue;
    // ... and, for a database that was closed cleanly (so the copy has no -wal), an empty -wal that the same open made.
    if (entry.path.endsWith('-wal') && entry.size === 0 && !listed.has(entry.path)) continue;
    found.set(entry.path, entry);
  }
  found.delete(COPY_LIST_NAME);
  if (found.size !== expected.length) return `${expected.length} files expected, ${found.size} found`;
  for (const file of expected) {
    const got = found.get(file.path);
    if (got === undefined) return `${file.path} is missing`;
    if (got.size !== file.size) return `${file.path} has ${got.size} bytes, ${file.size} expected`;
  }
  for (const file of expected) {
    if (!DATABASE.test(file.path)) continue;
    const verdict = await disk.checkDatabase(`${folder}/${file.path}`);
    if (verdict !== 'ok') return `${file.path} does not open from the copy: ${verdict}`;
  }
  return undefined;
}
