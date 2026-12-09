import { z } from 'zod';

/**
 * THE VERIFIED MEMO: which model and library files this machine has already PROVED are the pinned bytes, so a restart does
 * not hash 700 MB again. A row says "the file named N, with exactly this identity, hashed to this pinned digest at this
 * time". It is a hint to skip a hash and nothing else, so it is trusted only as far as the identity it names:
 *
 * - IDENTITY is the state port's etag of the file: (inode, size, mtime, device, ctime), nanoseconds where the filesystem has them,
 *   and only one that is `settled` (old enough that no later write shares it). Writing, replacing or touching a file moves at
 *   least its ctime, which no program can set back, so a row never vouches for a changed file.
 * - A row vouches only for the SHA-256 it was proved against: a pin that moved is a miss.
 * - A row is TOO OLD after {@link MAX_ROW_AGE_MS}: the file is hashed again (a same-user program that can write the memo
 *   file can also write a row; this bounds how long such a row is believed, declared in docs/voice/host.md).
 * - The memo is BOUNDED: one row per file name, at most {@link MAX_ROWS}; the oldest rows go first.
 * - A document that cannot be read as a memo is an EMPTY one: the worst a damaged memo does is make files hash again.
 *
 * Pure: no IO, no clock of its own (the caller says what time it is).
 */

/** The most rows kept: the speech engine, the reply voice and Google's engine have a few dozen files between them. */
export const MAX_ROWS = 64;

/** How long a row is believed: a week. */
export const MAX_ROW_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_NAME_CHARS = 256;

const MemoRowSchema = z.strictObject({
  /** The file's name under the models folder (`speech/encoder`): never an absolute path. */
  name: z.string().min(1).max(MAX_NAME_CHARS),
  /** The file's settled identity (device, inode, size, mtime, ctime), as the state port reports it. */
  identity: z.string().min(1).max(128),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  /** Epoch milliseconds when it was proved. */
  provedAt: z.number().int().nonnegative(),
});
export type MemoRow = z.infer<typeof MemoRowSchema>;

/** What `state/voice/verified.json` holds. */
const MemoDocumentSchema = z.looseObject({ rows: z.array(z.unknown()).max(MAX_ROWS * 4) });
export type MemoDocument = { readonly rows: readonly MemoRow[] };

/** Rows read from a document, keeping only the ones that check; anything else (a torn or foreign document) is dropped. */
export function parseMemo(document: unknown): MemoRow[] {
  const parsed = MemoDocumentSchema.safeParse(document);
  if (!parsed.success) return [];
  const rows: MemoRow[] = [];
  const seen = new Set<string>();
  for (const candidate of parsed.data.rows) {
    const row = MemoRowSchema.safeParse(candidate);
    if (!row.success || seen.has(row.data.name)) continue;
    seen.add(row.data.name);
    rows.push(row.data);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

export class VerifiedMemo {
  private readonly rows = new Map<string, MemoRow>();
  private changed = false;

  constructor(
    rows: readonly MemoRow[] = [],
    private readonly now: () => number = Date.now,
  ) {
    for (const row of rows) this.rows.set(row.name, row);
  }

  /** Whether the file `name`, as it is now (`identity`), was proved to be the pin `sha256` and the proof is still believed. */
  has(name: string, identity: string, sha256: string): boolean {
    const row = this.rows.get(name);
    if (row === undefined) return false;
    if (row.identity !== identity || row.sha256 !== sha256) return false;
    const age = this.now() - row.provedAt;
    return age >= 0 && age <= MAX_ROW_AGE_MS;
  }

  /** Records a proof (one row per name; the oldest rows go when there are too many). */
  record(name: string, identity: string, sha256: string): void {
    this.rows.delete(name);
    this.rows.set(name, { name, identity, sha256, provedAt: this.now() });
    while (this.rows.size > MAX_ROWS) {
      const oldest = this.rows.keys().next().value as string;
      this.rows.delete(oldest);
    }
    this.changed = true;
  }

  forget(name: string): void {
    if (this.rows.delete(name)) this.changed = true;
  }

  /** Whether something changed since the last {@link snapshot}. */
  get dirty(): boolean {
    return this.changed;
  }

  /** The document to write, and the memo reads as saved from here on. */
  snapshot(): MemoDocument {
    this.changed = false;
    return { rows: [...this.rows.values()] };
  }
}
