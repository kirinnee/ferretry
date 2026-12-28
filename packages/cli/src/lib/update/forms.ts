/**
 * The FORMS of the stored data, as `fy update` looks at them from outside: never what the data says, only how it is stored.
 * A failed update goes back to the old programs only when the new build changed none of them; the old build would otherwise
 * refuse a database it does not know or mark a file damaged.
 *
 * A look is a map from a path (relative to `state/`) to one entry:
 *  - a database: its `user_version` and a hash of its `sqlite_master` (the schema as text),
 *  - a `.json` or `.jsonl` file: its `format` (the first key; none is `null`).
 *
 * Pure and total. Reading the disk is `adapters/update/forms-look.ts`.
 */
import { z } from 'zod';

const FormEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('database'), userVersion: z.number().int(), schema: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('document'),
    ending: z.enum(['json', 'jsonl']),
    format: z.number().int().nullable(),
  }),
]);
export type FormEntry = z.infer<typeof FormEntrySchema>;

const FormsLookSchema = z.strictObject({ entries: z.record(z.string(), FormEntrySchema) });
export type FormsLook = z.infer<typeof FormsLookSchema>;

/** A look that could be made, or why it could not (a database that would not open, a folder that would not be read). */
export type LookResult = { readonly ok: true; readonly look: FormsLook } | { readonly ok: false; readonly why: string };

/**
 * What lies in `state/updates/update/forms.json` while an update runs: the look BEFORE the programs are swapped (the old
 * daemon may still run; a form does not change under it), and the look AT THE STOP, after the old daemon ended and before the
 * new one starts. A look that could not be made is kept as such: it is evidence that a look was meant, never a pass.
 */
export const FormsFileSchema = z.strictObject({
  format: z.literal(1),
  before: z.union([FormsLookSchema, z.strictObject({ unreadable: z.string() })]),
  atStop: z.union([FormsLookSchema, z.strictObject({ unreadable: z.string() })]).optional(),
});
export type FormsFile = z.infer<typeof FormsFileSchema>;

/**
 * `unchecked`: nothing was found different, it could only not be looked at (so the words say "could not check", not "changed").
 * `added`: only something NEW appeared (a new database, a first file of a kind) and nothing old was changed (so the words say "added",
 * not "changed"). It is words only: the verdict is `same: false` either way and decides nothing else.
 */
export type FormsVerdict =
  | { readonly same: true }
  | { readonly same: false; readonly reason: string; readonly unchecked?: true; readonly added?: true };

const parent = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/**
 * Whether the home is stored the way it was.
 *
 * Counted on a real home: `kernel/identity.json` and `kernel/fence-departed/*.json` never have a format, and every start makes
 * new files of kinds that are already there. So:
 *  - no format in BOTH looks: the same;
 *  - a format that appears, goes away or changes number: changed;
 *  - a new file in a folder that already held files of the same ending and format: the same;
 *  - a new file that is the first of its kind in its folder, a new folder with stored files, a new database: changed;
 *  - a database that is gone, or whose `user_version` or schema differs: changed.
 * A new KIND of value inside an old form is not seen: that is the limit of looking from outside.
 */
export function compareForms(before: FormsLook, after: FormsLook): FormsVerdict {
  for (const [path, was] of Object.entries(before.entries)) {
    const now = after.entries[path];
    if (now === undefined) {
      if (was.kind === 'database') return { same: false, reason: `the database ${path} is gone` };
      if (was.format !== null)
        return { same: false, reason: `${path} was stored in format ${String(was.format)} and is gone` };
      continue;
    }
    if (was.kind !== now.kind) return { same: false, reason: `${path} is stored another way` };
    if (was.kind === 'database' && now.kind === 'database') {
      if (was.userVersion !== now.userVersion || was.schema !== now.schema)
        return { same: false, reason: `the database ${path} has another schema` };
    } else if (was.kind === 'document' && now.kind === 'document' && was.format !== now.format) {
      return {
        same: false,
        reason:
          was.format === null
            ? `${path} now says its format`
            : now.format === null
              ? `${path} no longer says its format`
              : `${path} changed from format ${String(was.format)} to ${String(now.format)}`,
      };
    }
  }
  for (const [path, now] of Object.entries(after.entries)) {
    if (before.entries[path] !== undefined) continue;
    if (now.kind === 'database') return { same: false, reason: `a new database, ${path}`, added: true };
    const folder = parent(path);
    const known = Object.entries(before.entries).some(
      ([other, entry]) =>
        entry.kind === 'document' &&
        entry.ending === now.ending &&
        entry.format === now.format &&
        parent(other) === folder,
    );
    if (!known)
      return {
        same: false,
        reason: `a new kind of stored file, ${path}${now.format === null ? '' : ` in format ${String(now.format)}`}`,
        added: true,
      };
  }
  return { same: true };
}

/** The whole comparison of two looks that may not have been made: a look that could not be made never counts as the same. */
export function compareLooks(
  before: FormsLook | { readonly unreadable: string } | undefined,
  after: LookResult,
): FormsVerdict {
  if (before === undefined)
    return { same: false, reason: 'no look at the data was taken before the update', unchecked: true };
  if ('unreadable' in before)
    return {
      same: false,
      reason: `the data could not be looked at before the update (${before.unreadable})`,
      unchecked: true,
    };
  if (!after.ok) return { same: false, reason: `the data could not be looked at (${after.why})`, unchecked: true };
  return compareForms(before, after.look);
}
