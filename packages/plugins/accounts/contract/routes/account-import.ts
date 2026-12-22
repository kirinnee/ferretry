import { z } from 'zod';
import { AccountIdSchema, AccountKeySchema } from './account-ids.ts';
import { oneLine } from './login-entries.ts';

/**
 * IMPORTING LOGINS FROM ANOTHER PASSWORD MANAGER'S EXPORT FILE (https://ferretry-secrets.pages.dev/accounts/ "Import and
 * export"; docs/secrets.md › Import). The file is read on this machine, the owner ticks which logins to keep, and a
 * passkey bound to exactly that selection saves them. The preview NEVER carries a password, a note or a code seed.
 */

/** The export formats read today. 1PUX and Bitwarden JSON are later. */
export const IMPORT_FORMATS = ['1password', 'bitwarden', 'chrome', 'apple', 'keepass'] as const;
const ImportFormatSchema = z.enum(IMPORT_FORMATS);
export type ImportFormat = z.infer<typeof ImportFormatSchema>;

/** The words an owner reads for a format, and what that format's export does not hold. */
export const IMPORT_FORMAT_WORDS: Readonly<Record<ImportFormat, string>> = {
  '1password': '1Password CSV (logins only)',
  bitwarden: 'Bitwarden CSV',
  chrome: 'Chrome passwords CSV',
  apple: 'Apple Passwords CSV',
  keepass: 'KeePassXC CSV',
};

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_TOO_LARGE_WORDS = 'That file is larger than 2 MiB: split the export and import the parts.';
export const IMPORT_MAX_ROWS = 2_000;
/** How long a staged import waits in the daemon's memory. */
export const IMPORT_TTL_MS = 10 * 60 * 1_000;
/** Most staged imports held at once. */
export const IMPORT_STAGES_MAX = 4;

export const IMPORT_ERROR_CODES = {
  unknownFormat: 'unknown_import_format',
  tooLarge: 'import_too_large',
  tooManyRows: 'import_too_many_rows',
  empty: 'import_empty',
  unknownImport: 'unknown_import',
  badSelection: 'invalid_import_selection',
  stagesFull: 'import_stages_full',
  stalePreview: 'stale_import_preview',
} as const;

export const ImportIdSchema = z.string().regex(/^ims_[0-9a-f]{24}$/u, 'an import id is ims_ and 24 hex digits');
export type ImportId = z.infer<typeof ImportIdSchema>;

/** Why a row cannot be saved, in a fixed word (never a quote of the row). */
const ImportRowProblemSchema = z.enum([
  'password_unusable',
  'username_too_long',
  'username_unusable',
  'name_missing',
  'name_too_long',
  'name_unusable',
  'note_too_long',
  'seed_unusable',
  'site_unusable',
]);
export type ImportRowProblem = z.infer<typeof ImportRowProblemSchema>;

/** What a terminal or a one-line field can act on rather than show: control and format characters, line and paragraph separators, unpaired surrogates. */
const UNSAFE_TO_SHOW = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * A file's text as the owner may be shown it, never as the file wrote it: every control or format character, every line or
 * paragraph separator and unpaired surrogate (anywhere in the text), and every space at either edge (the part a store would trim), becomes a visible `\u{HEX}` escape, so a terminal or a one-line
 * field cannot be steered by a cell. Text without those is returned as it is; the result is at most `max` characters.
 */
export function visibleText(text: string, max: number): string {
  const chars = [...text];
  const isSpace = (char: string): boolean => /\s/u.test(char);
  const first = chars.findIndex(char => !isSpace(char));
  const last = chars.findLastIndex(char => !isSpace(char));
  let shown = '';
  for (const [at, char] of chars.entries()) {
    const edge = first === -1 || at < first || at > last;
    const piece =
      UNSAFE_TO_SHOW.test(char) || (edge && isSpace(char))
        ? `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`
        : char;
    if (shown.length + piece.length > max) break;
    shown += piece;
  }
  return shown;
}

/** One login in the file, as the owner sees it: names, hosts and flags. No password, no note text, no seed. */
const ImportPreviewRowSchema = z.strictObject({
  row: z.number().int().min(0).max(IMPORT_MAX_ROWS),
  name: oneLine(80),
  host: z.string().max(260).optional(),
  username: z.string().max(256).optional(),
  hasPassword: z.boolean(),
  hasNote: z.boolean(),
  hasSeed: z.boolean(),
  /** An account with this host and username already exists. */
  duplicateOf: AccountIdSchema.optional(),
  /** Immutable identity of the account shown, bound to the replacement's passkey. */
  duplicateKey: AccountKeySchema.optional(),
  problem: ImportRowProblemSchema.optional(),
});
export type ImportPreviewRow = z.infer<typeof ImportPreviewRowSchema>;

export const ImportPreviewSchema = z.strictObject({
  v: z.literal(1),
  id: ImportIdSchema,
  format: ImportFormatSchema,
  /** When the staged file is dropped from memory whether or not it was used. */
  expiresAt: z.string(),
  rows: z.array(ImportPreviewRowSchema).max(IMPORT_MAX_ROWS).readonly(),
});
export type ImportPreview = z.infer<typeof ImportPreviewSchema>;

export const ImportListSchema = z.strictObject({ v: z.literal(1), imports: z.array(ImportPreviewSchema).readonly() });

/** `POST /v1/accounts/imports`: the export file's text, as the owner's machine read it. Held in daemon memory only. */
export const StageImportRequestSchema = z.strictObject({ text: z.string().min(1) });

/** `POST /v1/accounts/imports/:id/commit`: which rows, whether to keep code seeds, and which duplicates replace a password. */
export const CommitImportRequestSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        row: z.number().int().min(0).max(IMPORT_MAX_ROWS),
        replacePassword: z.boolean().optional(),
        duplicateKey: AccountKeySchema.optional(),
      }),
    )
    .min(1)
    .max(IMPORT_MAX_ROWS),
  /** "Also import code seeds": saving a seed is an always-passkey act, and this proof covers it only when this is true. */
  seeds: z.boolean(),
});
export type CommitImportRequest = z.infer<typeof CommitImportRequestSchema>;

/** What a commit did. Ids and counts only. */
export const ImportResultSchema = z.strictObject({
  v: z.literal(1),
  id: ImportIdSchema,
  created: z.array(AccountIdSchema).readonly(),
  replaced: z.array(AccountIdSchema).readonly(),
  skippedDuplicates: z.number().int().min(0),
  seeds: z.number().int().min(0),
});
export type ImportResult = z.infer<typeof ImportResultSchema>;

/** The sentence a bound summary says before the passkey: how many code seeds this proof covers. */
export const importSummaryWords = (accounts: number, seeds: number): string =>
  `Save ${String(accounts)} login${accounts === 1 ? '' : 's'}${seeds > 0 ? `, includes ${String(seeds)} code seed${seeds === 1 ? '' : 's'}` : ''}`;
