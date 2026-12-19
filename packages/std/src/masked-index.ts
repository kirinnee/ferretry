/**
 * What a store needs of the vault to keep a MASKED full-text index (docs/work-search.md § Indexed search).
 *
 * THE INDEX HOLDS MASKED TEXT ONLY, masked under EVERY DURABLE saved value (the vault's secrets and the Accounts logins' passwords and
 * seeds). A store's index job reads the text of a piece of work, has the vault mask the WHOLE text of each field (a secret is replaced by its
 * marker, never cut through), and writes only the masked text into the index: a saved value never enters it, so a search judges nothing at read
 * time and a prefix search recovers none a character at a time. A hit, its count and its excerpt all come
 * from masked indexed text. A value TYPED into a ferret is never masked into the index (it is masked in the ANSWER, with the live scope).
 *
 * The saved set changes only when a sealed value is added, changed or deleted in either store. {@link savedVersionOf} names it by ONE
 * durable identity (a digest of both stores' sorted sealed entries: never of a value, never anything per process); the index records it, and an index built under another version is not
 * trusted: it is built again in the background and a search says `building` until it has been.
 */

/** The part of the vault's read scope an index needs: structurally the kernel's `RedactionScope`, so the vault's own scope fits. */
export interface IndexMaskScope {
  /** Every known value replaced by its marker (synchronous: the vault's takes at most 64 KiB and throws above it, so it fails closed). */
  text(text: string): string;
  /** {@link text} for a text of any size, sliced by work with the event loop handed back between slices. */
  textAsync?(text: string): Promise<string>;
}

/** The vault's SAVED-secrets redaction, as an index needs it: structurally the kernel's `SavedRedaction` (or its `Redaction`). */
export interface IndexMask {
  read<T>(fn: (scope: IndexMaskScope) => T | Promise<T>): Promise<T>;
  /** The durable name of the set of saved secrets this mask holds (see the kernel's `SavedRedaction`). Absent on a redactor that cannot say. */
  version?(): Promise<string>;
}

/** The version of a redactor that cannot name its set of values: the index is then built once and trusted until it is rebuilt by hand. */
export const UNVERSIONED = 'unversioned';

/** The durable identity of the set of saved values `mask` masks. A mask that cannot be read rejects: the caller fails closed. */
export const savedVersionOf = async (mask: IndexMask): Promise<string> => (await mask.version?.()) ?? UNVERSIONED;

/** One text masked WHOLE (a long one sliced by work). A text that cannot be masked throws: the raw text is never the fallback. */
export const maskWhole = async (scope: IndexMaskScope, text: string): Promise<string> =>
  text.length === 0 ? '' : scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/** Every C0 control character except tab and newline. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const CONTROLS = /[\u0000-\u0008\u000B-\u001F]/gu;

/**
 * One text as the index WRITES it: masked whole, then every C0 control character except tab and newline made a space. A control is never
 * part of a word, so nothing searchable is lost, and the excerpt's own match marker (SQLite's `snippet` marks the match with two controls)
 * can never be mistaken for a character of the text.
 */
export const maskForIndex = async (scope: IndexMaskScope, text: string): Promise<string> =>
  (await maskWhole(scope, text)).replace(CONTROLS, ' ');

/**
 * The most text one batch of an index job masks and writes (the sum of the bytes of what its pieces of work index): one short
 * transaction, so a read queued behind the job waits for this much work and no more. The cost follows the text and its distinct
 * words, not the number of pieces of work. It is small on purpose: at 128 KiB a batch of the agenda's ordinary asks (1.2 KB each) held
 * the worker for 15-95 ms, and a point read queued behind it felt that as a p99 of 74 ms at 100,000 asks; at 16 KiB the asks fill bench
 * holds a point read, a `since=` delta and a raise under 50 ms at 100,000 and at 600,000 asks.
 */
export const INDEX_BATCH_BYTES = 16 * 1024;
/** The most pieces of work one batch of an index job takes. */
export const INDEX_BATCH_ITEMS = 200;

/** The leading rows (in their order) that make ONE batch: while their text stays within {@link INDEX_BATCH_BYTES}, and at least the first. */
export const indexBatchOf = <T extends { readonly weight: number }>(rows: readonly T[]): readonly T[] => {
  let used = 0;
  const taken: T[] = [];
  for (const row of rows) {
    if (taken.length > 0 && (used + row.weight > INDEX_BATCH_BYTES || taken.length >= INDEX_BATCH_ITEMS)) break;
    used += row.weight;
    taken.push(row);
  }
  return taken;
};

/** The BYTES one slice of an oversized text is read in: its hex is twice that, far inside the worker's page. */
export const SLICE_BYTES = 48_000;

/**
 * One text read in slices, for a text that does not fit ONE worker page (the contract allows a tab set of 200,000 characters, which is
 * more than 256 KiB in a script of three-byte characters). `expression` is SQL for the text and `from` the rest of a statement that
 * selects the one row (`FROM tasks r WHERE r.id = ?`), `params` its values.
 *
 * THE TEXT IS SLICED AS BYTES: SQLite's `substr` of a TEXT stops at a NUL, so a NUL anywhere in a field would end the read there and
 * silently drop the rest. A BLOB is cut by byte and carries NUL like any other byte; each slice comes back as hex, the slices are joined
 * as bytes (a slice may end inside a character) and the whole is decoded ONCE, so a character is never cut. The text is masked WHOLE by
 * the caller, so a secret is never masked in pieces. A row that changed between the slices is caught by the job's version guard when it writes.
 */
export const readSliced = async (
  read: (sql: string, params: readonly unknown[]) => Promise<readonly { readonly part: string | null }[]>,
  expression: string,
  from: string,
  params: readonly unknown[],
): Promise<string> => {
  const parts: Buffer[] = [];
  for (let start = 1; ; start += SLICE_BYTES) {
    const part = Buffer.from(
      (
        await read(
          `SELECT hex(substr(CAST(${expression} AS BLOB), ?, ${String(SLICE_BYTES)})) AS part ${from} LIMIT 1`,
          [start, ...params],
        )
      )[0]?.part ?? '',
      'hex',
    );
    parts.push(part);
    if (part.length < SLICE_BYTES) return Buffer.concat(parts).toString('utf8');
  }
};
