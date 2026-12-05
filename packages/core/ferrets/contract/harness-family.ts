/**
 * The harness family table, with no schema library in it: a session worker dispatches on a family too, and a worker that
 * imports zod costs 15–19 MB a thread instead of ≈4 MB (docs/design/session-workers.md §3.4). `records.ts` builds its
 * schemas over this table and re-exports every name here, so a caller reads one contract either way.
 */

/**
 * The ONE table of the harness families today's records name, keyed by the harness plugin's key. A session document, a
 * transcript tag and a lease say `claude` or `codex` (the family), never `claude-code`; this table is the only place
 * that pairs the two spellings, and every closed consumer derives from it. A third harness adds its row here and the
 * compiler lists every {@link byRecordedHarness} call that still needs its case: nothing is quietly read as another family.
 */
export const FAMILY_OF_KEY = { 'claude-code': 'claude', codex: 'codex' } as const;

/** The harness family a record names, derived from {@link FAMILY_OF_KEY}. */
export type RecordedFamily = (typeof FAMILY_OF_KEY)[keyof typeof FAMILY_OF_KEY];
export const RECORDED_FAMILIES = Object.values(FAMILY_OF_KEY) as [RecordedFamily, ...RecordedFamily[]];

/**
 * The harness a session document names: the family for the two harnesses this build ships (`claude`, `codex`), and the
 * harness's OWN key for any other the registry declares. It is never a family guessed for a key that has none: a consumer
 * that reads only the two families asks {@link isRecordedHarness} and refuses the rest, rather than reading Claude.
 */
export type OpenRecordedHarness = RecordedFamily | (string & {});

/** Whether a session's harness is one of the two families a closed consumer can read. */
export const isRecordedHarness = (harness: string): harness is RecordedFamily =>
  (RECORDED_FAMILIES as readonly string[]).includes(harness);

/** The plugin key of a harness the family table has a row for (`claude-code`, `codex`), derived from {@link FAMILY_OF_KEY}. */
export type RecordedHarnessKey = keyof typeof FAMILY_OF_KEY;
/** Every plugin key the family table has a row for. */
export const RECORDED_HARNESS_KEYS = Object.keys(FAMILY_OF_KEY) as [RecordedHarnessKey, ...RecordedHarnessKey[]];

/** Whether `key` is the plugin key of a harness the family table has a row for (`claude-code`, `codex`); the family word `claude` is not a key. */
export const isRecordedHarnessKey = (key: string): key is RecordedHarnessKey => Object.hasOwn(FAMILY_OF_KEY, key);

/**
 * The table's key for a word a document names: the key itself, or the family word a record spells it with (`claude` is the
 * plugin `claude-code`). Any other word has no key. For a boundary that reads a document written with either spelling.
 */
export const recordedKeyOfWord = (word: string): RecordedHarnessKey | undefined =>
  isRecordedHarnessKey(word)
    ? word
    : isRecordedHarness(word)
      ? RECORDED_HARNESS_KEYS.find(key => FAMILY_OF_KEY[key] === word)
      : undefined;

/**
 * The family of a harness PLUGIN KEY: the table's row for exactly that key, or `undefined` for a key it has none for. The family
 * word `claude` is not a key, so a third harness registered under it has no family (never Claude's).
 */
export const recordedFamilyOfKey = (key: string): RecordedFamily | undefined =>
  isRecordedHarnessKey(key) ? FAMILY_OF_KEY[key as keyof typeof FAMILY_OF_KEY] : undefined;

/** The harness a session document stamps for a ferret's harness key: the family for the two known, the key itself otherwise. */
export const recordedHarnessOf = (key: string): OpenRecordedHarness =>
  Object.hasOwn(FAMILY_OF_KEY, key) ? FAMILY_OF_KEY[key as keyof typeof FAMILY_OF_KEY] : key;

/** The plugin key a recorded harness names (`claude` is the plugin `claude-code`); a key a document stamped for a third harness is its own key. */
export const harnessKeyOfRecorded = (recorded: string): string =>
  (Object.keys(FAMILY_OF_KEY) as (keyof typeof FAMILY_OF_KEY)[]).find(key => FAMILY_OF_KEY[key] === recorded) ??
  recorded;

/** Thrown where a harness this table has no family for reaches code that would otherwise have read it as one of the two. */
export class UnsupportedHarnessFamilyError extends Error {
  constructor(readonly harness: string) {
    super(`the ${harness} harness is not one of the harnesses this part of Ferretry can read yet`);
    this.name = 'UnsupportedHarnessFamilyError';
  }
}

/** The behaviour of each harness family, both written out. */
export interface ByRecordedHarness<T> {
  readonly claude: () => T;
  readonly codex: () => T;
}

/**
 * Runs the case for `harness` (a family or a plugin key). A harness with no family THROWS
 * {@link UnsupportedHarnessFamilyError}: this replaces every two-way ternary and every "not Claude" guard on a harness, which
 * would have treated a third harness as one of the two.
 */
export function byRecordedHarness<T>(harness: string, cases: ByRecordedHarness<T>): T {
  const family = recordedHarnessOf(harness);
  if (!isRecordedHarness(family)) throw new UnsupportedHarnessFamilyError(harness);
  return cases[family]();
}

/**
 * Runs the case for a harness PLUGIN KEY, matched EXACTLY against the table: a key it has no row for THROWS
 * {@link UnsupportedHarnessFamilyError}, and so does the family word `claude`, which is not a key (a third harness may
 * register under it and must never get Claude's case). Where a plugin holds a key, not a family token, this is the dispatch.
 */
export function byRecordedHarnessKey<T>(key: string, cases: ByRecordedHarness<T>): T {
  if (!isRecordedHarnessKey(key)) throw new UnsupportedHarnessFamilyError(key);
  return cases[FAMILY_OF_KEY[key]]();
}
