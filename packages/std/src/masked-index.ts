/**
 * What a store needs of the vault to keep a MASKED full-text index (docs/work-search.md § Indexed search).
 *
 * THE INDEX HOLDS MASKED TEXT ONLY. A store's index job reads the text of a piece of work, has the vault mask the WHOLE text of each
 * field (a secret is replaced by its marker, never cut through), and writes only the masked text into the index: a secret never
 * enters it, so a search judges nothing at read time. A hit, its count and its excerpt all come from masked indexed text.
 *
 * The values the vault masks change (a secret is saved, a value is typed). {@link fingerprintOf} names the set the masking used; the
 * index records it, and an index built under another set is not trusted: it is built again in the background and a search says
 * `building` until it has been.
 */

/** The part of the vault's read scope an index needs: structurally the kernel's `RedactionScope`, so the vault's own scope fits. */
export interface IndexMaskScope {
  /** Every known value replaced by its marker (synchronous: the vault's takes at most 64 KiB and throws above it, so it fails closed). */
  text(text: string): string;
  /** {@link text} for a text of any size, sliced by work with the event loop handed back between slices. */
  textAsync?(text: string): Promise<string>;
  /** Names the set of values this scope masks: equal exactly when the set is. Absent on a redactor that cannot say. */
  fingerprint?(): string;
}

/** The vault's read-scoped redaction, as an index needs it: structurally the kernel's `Redaction`. */
export interface IndexMask {
  read<T>(fn: (scope: IndexMaskScope) => T | Promise<T>): Promise<T>;
}

/** The fingerprint of a redactor that cannot name its set of values: the index is then built once and trusted until it is rebuilt by hand. */
export const UNVERSIONED = 'unversioned';

/** The name of the set of values `scope` masks. */
export const fingerprintOf = (scope: IndexMaskScope): string => scope.fingerprint?.() ?? UNVERSIONED;

/** One text masked WHOLE (a long one sliced by work). A text that cannot be masked throws: the raw text is never the fallback. */
export const maskWhole = async (scope: IndexMaskScope, text: string): Promise<string> =>
  text.length === 0 ? '' : scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/**
 * The most text one batch of an index job masks and writes (the sum of the bytes of what its pieces of work index): one short
 * transaction, so a read queued behind the job waits for this much work and no more. The cost follows the text and its distinct
 * words, not the number of pieces of work.
 */
export const INDEX_BATCH_BYTES = 128 * 1024;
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

/** The characters one slice of an oversized text is read in: at most 3 bytes each in UTF-8, so a slice is far inside the worker's page. */
export const SLICE_CHARS = 32_000;

/**
 * One text read in slices, for a text that does not fit ONE worker page (the contract allows a tab set of 200,000 characters, which is
 * more than 256 KiB in a script of three-byte characters). `expression` is SQL for the text and `from` the rest of a statement that
 * selects the one row (`FROM tasks r WHERE r.id = ?`), `params` its values. The text is put together here and masked WHOLE by the caller,
 * so a secret is never masked in pieces. A row that changed between the slices is caught by the job's version guard when it writes.
 */
export const readSliced = async (
  read: (sql: string, params: readonly unknown[]) => Promise<readonly { readonly part: string | null }[]>,
  expression: string,
  from: string,
  params: readonly unknown[],
): Promise<string> => {
  const parts: string[] = [];
  for (let start = 1; ; start += SLICE_CHARS) {
    const part =
      (
        await read(`SELECT substr(${expression}, ?, ${String(SLICE_CHARS)}) AS part ${from} LIMIT 1`, [
          start,
          ...params,
        ])
      )[0]?.part ?? '';
    parts.push(part);
    if ([...part].length < SLICE_CHARS) return parts.join('');
  }
};
