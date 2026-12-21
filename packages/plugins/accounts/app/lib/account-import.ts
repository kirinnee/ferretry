/**
 * THE IMPORT PANEL'S PURE PART (docs/secrets.md › Import): which rows start ticked, the one request a selection makes, the
 * words around it and what a refusal reads like. Nothing here holds a password, a note or a seed: the preview never had one.
 */
import {
  type CommitImportRequest,
  importSummaryWords,
  type ImportPreview,
  type ImportPreviewRow,
  type ImportRowProblem,
} from '../../contract/routes/index.ts';

/** What the owner has chosen in the preview. */
export interface ImportChoice {
  /** Rows ticked to save (rows with no duplicate). */
  readonly ticked: ReadonlySet<number>;
  /** Duplicate rows whose password the owner chose to replace. */
  readonly replace: ReadonlySet<number>;
  readonly seeds: boolean;
}

/** Every row that can be saved and is new starts ticked; a duplicate starts skipped and a problem row cannot be ticked. */
export const initialChoice = (preview: ImportPreview): ImportChoice => ({
  ticked: new Set(
    preview.rows.filter(row => row.problem === undefined && row.duplicateOf === undefined).map(r => r.row),
  ),
  replace: new Set(),
  seeds: false,
});

/** Whether the row can be ticked at all, and whether a duplicate can have its password replaced (it needs one). */
const rowTickable = (row: ImportPreviewRow): boolean => row.problem === undefined;
export const rowReplaceable = (row: ImportPreviewRow): boolean => rowTickable(row) && row.hasPassword;

/** The rows the request names, and how many code seeds the passkey covers. Seeds count only on a NEW account of the selection. */
export function requestOf(
  preview: ImportPreview,
  choice: ImportChoice,
): { readonly request: CommitImportRequest; readonly accounts: number; readonly seeds: number } {
  const items = preview.rows.flatMap(row =>
    choice.ticked.has(row.row) && row.duplicateOf === undefined
      ? [{ row: row.row }]
      : choice.replace.has(row.row) && row.duplicateOf !== undefined
        ? [{ row: row.row, replacePassword: true, duplicateKey: row.duplicateKey }]
        : [],
  );
  const known = new Set<string>();
  let accounts = 0;
  let seeds = 0;
  for (const row of preview.rows) {
    if (!items.some(item => item.row === row.row)) continue;
    if (row.duplicateOf !== undefined) {
      accounts += 1;
      continue;
    }
    const identity =
      row.host === undefined ? undefined : JSON.stringify([row.host, (row.username ?? '').toLowerCase()]);
    if (identity !== undefined && known.has(identity)) continue;
    if (identity !== undefined) known.add(identity);
    accounts += 1;
    if (choice.seeds && row.hasSeed) seeds += 1;
  }
  return { request: { items, seeds: choice.seeds }, accounts, seeds };
}

/** The line above the Save button: what the passkey will cover, in the bound summary's own words. */
export const summaryWords = (accounts: number, seeds: number): string => importSummaryWords(accounts, seeds);

export const PROBLEM_WORDS: Readonly<Record<ImportRowProblem, string>> = {
  password_unusable: 'Its password is too short to save here.',
  username_too_long: 'Its username is too long to save here.',
  username_unusable:
    'Its username has a line break or hidden character this store cannot keep. Fix it in the export and try again.',
  name_missing: 'It has no name.',
  name_too_long: 'Its name is too long to save here. Shorten it in the export and try again.',
  name_unusable:
    'Its name has a hidden or joining character (such as an emoji joiner) this store cannot keep. Fix it in the export and try again.',
  note_too_long:
    'Its private note is over 4,000 characters. Shorten it in the export and try again; it will never be cut.',
  seed_unusable: 'Its code seed cannot be imported. Fix or remove that field in the export and try again.',
  site_unusable: 'Its site cannot be imported. Fix or remove that field in the export and try again.',
};

export const IMPORT_INTRO =
  'Choose the export file from your password manager. It is read on this machine, you pick which logins to keep, and your passkey saves them. Passwords are never shown here.';
export const IMPORT_SEED_NOTE =
  'Saving a code seed is a lasting choice, so it is covered by your passkey only when you tick this.';

/** A refusal's own words when the daemon gave some, else a fixed sentence: never the file's text. */
export const importFailureWords = (cause: unknown): string =>
  cause instanceof Error && cause.message !== ''
    ? cause.message
    : 'The import could not be finished. Nothing was saved.';
