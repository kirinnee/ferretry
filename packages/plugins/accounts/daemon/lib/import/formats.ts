import {
  type ImportFormat,
  type ImportRowProblem,
  IMPORT_FORMAT_WORDS,
  IMPORT_FORMATS,
  loginHintSite,
  parseTotpInput,
} from '../../../contract/routes/index.ts';
import { parseCsv } from './csv.ts';

/**
 * READING AN EXPORT FILE (docs/secrets.md › Import): the format is told from the header row alone, each format maps its own
 * columns to one {@link ImportRow}, and an unknown header is refused in words naming the formats read. One reader per format,
 * no shared "guess". Pure: nothing here touches a store, and no refusal quotes a cell.
 */

/** One login of the file, secrets and all: held by the staged import only, and turned into a preview before it leaves. */
export interface ImportRow {
  readonly name: string;
  /** The page's host (never a path), when the file's url names one. */
  readonly host?: string;
  readonly username?: string;
  readonly password?: string;
  readonly note?: string;
  /** The code seed's own text (an `otpauth://` link or a bare key), still to be parsed when the owner ticks seeds. */
  readonly totp?: string;
  readonly problem?: ImportRowProblem;
}

export interface ImportFile {
  readonly format: ImportFormat;
  readonly rows: readonly ImportRow[];
}

/** A file that cannot be read, with the sentence the owner is told. */
export class ImportFileRefused extends Error {
  constructor(
    readonly code: 'unknown_import_format' | 'import_empty' | 'import_too_many_rows' | 'malformed_import',
    message: string,
  ) {
    super(message);
    this.name = 'ImportFileRefused';
  }
}

/** How each format names its columns (lower-case header names). `type` filters 1Password's non-login items. */
interface Columns {
  readonly name: readonly string[];
  readonly url: readonly string[];
  readonly username: readonly string[];
  readonly password: readonly string[];
  readonly note: readonly string[];
  readonly totp: readonly string[];
}

const COLUMNS: Readonly<Record<ImportFormat, Columns>> = {
  '1password': {
    name: ['title'],
    url: ['url', 'website'],
    username: ['username'],
    password: ['password'],
    note: ['notes'],
    totp: ['otpauth'],
  },
  bitwarden: {
    name: ['name'],
    url: ['login_uri'],
    username: ['login_username'],
    password: ['login_password'],
    note: ['notes'],
    totp: ['login_totp'],
  },
  chrome: { name: ['name'], url: ['url'], username: ['username'], password: ['password'], note: ['note'], totp: [] },
  apple: {
    name: ['title'],
    url: ['url'],
    username: ['username'],
    password: ['password'],
    note: ['notes'],
    totp: ['otpauth'],
  },
  keepass: {
    name: ['title'],
    url: ['url'],
    username: ['username'],
    password: ['password'],
    note: ['notes'],
    totp: ['totp'],
  },
};

/** The format a header row is, or nothing. Each rule is the columns only that export has. */
export function formatOfHeader(header: readonly string[]): ImportFormat | undefined {
  const has = (...names: string[]): boolean => names.every(name => header.includes(name));
  if (has('login_uri', 'login_username', 'login_password')) return 'bitwarden';
  if (has('group', 'title', 'username', 'password')) return 'keepass';
  if (has('title', 'username', 'password') && (has('website') || has('favorite') || has('archived') || has('tags')))
    return '1password';
  if (has('title', 'url', 'username', 'password')) return 'apple';
  if (has('name', 'url', 'username', 'password')) return 'chrome';
  return undefined;
}

export const UNKNOWN_FORMAT_WORDS = `This file is not one Ferretry reads. It reads CSV exports from ${IMPORT_FORMATS.map(format => IMPORT_FORMAT_WORDS[format]).join(', ')}. Export your logins as CSV and try again.`;

const present = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
};

/** A name or username as one clean line: breaks and control characters become a space (the store keeps one-line text). */
const oneLine = (value: string | undefined): string | undefined => present(value?.replaceAll(/[\p{Cc}\s]+/gu, ' '));

/** Reads an export file's text: the format by its header, then one {@link ImportRow} per login row. */
export function readImportFile(text: string, maxRows: number): ImportFile {
  let table: ReturnType<typeof parseCsv>;
  try {
    table = parseCsv(text);
  } catch {
    throw new ImportFileRefused(
      'malformed_import',
      'The CSV has invalid or unclosed quoting. Export it again and try again.',
    );
  }
  const header = (table[0] ?? []).map(cell => cell.trim().toLowerCase());
  if (new Set(header).size !== header.length || header.some(cell => cell === ''))
    throw new ImportFileRefused(
      'malformed_import',
      'The CSV has duplicate or empty column names. Export it again and try again.',
    );
  if (table.slice(1).some(cells => cells.length !== header.length))
    throw new ImportFileRefused(
      'malformed_import',
      'A CSV row has the wrong number of columns. Export it again and try again.',
    );
  const format = formatOfHeader(header);
  if (format === undefined) throw new ImportFileRefused('unknown_import_format', UNKNOWN_FORMAT_WORDS);
  const columns = COLUMNS[format];
  const at = (names: readonly string[]): number => header.findIndex(cell => names.includes(cell));
  const index = {
    name: at(columns.name),
    url: at(columns.url),
    username: at(columns.username),
    password: at(columns.password),
    note: at(columns.note),
    totp: at(columns.totp),
    type: format === 'bitwarden' ? at(['type']) : format === '1password' ? at(['type']) : -1,
  };
  const body = table.slice(1);
  if (body.length > maxRows)
    throw new ImportFileRefused(
      'import_too_many_rows',
      `This file has ${String(body.length)} rows; Ferretry reads at most ${String(maxRows)} at a time. Split it and import the parts.`,
    );
  const rows: ImportRow[] = [];
  for (const cells of body) {
    const cell = (column: number): string | undefined => (column < 0 ? undefined : present(cells[column]));
    // Only logins: Bitwarden's cards, identities and notes and 1Password's legacy item types are not accounts here.
    const type = cell(index.type)?.toLowerCase();
    if (type !== undefined && type !== 'login') continue;
    const url = cell(index.url);
    const host = url === undefined ? undefined : loginHintSite(url);
    // The raw cell, exactly as supplied: nothing is trimmed here, so a spelling the store cannot keep is judged (and flagged) rather than changed.
    const username = index.username < 0 || cells[index.username] === '' ? undefined : cells[index.username];
    const name = oneLine(cell(index.name)) ?? host ?? oneLine(username);
    const password = cells[index.password] === '' ? undefined : cells[index.password];
    const note = index.note < 0 || cells[index.note] === '' ? undefined : cells[index.note];
    const totp = cell(index.totp);
    rows.push({
      name: name ?? '',
      ...(host === undefined ? {} : { host }),
      ...(username === undefined ? {} : { username }),
      ...(password === undefined || index.password < 0 ? {} : { password }),
      ...(note === undefined ? {} : { note }),
      ...(totp === undefined ? {} : { totp }),
      ...(url !== undefined && host === undefined ? { problem: 'site_unusable' as const } : {}),
    });
  }
  if (rows.length === 0)
    throw new ImportFileRefused('import_empty', `This ${IMPORT_FORMAT_WORDS[format]} file holds no logins to import.`);
  return { format, rows };
}

/** Whether a row's code seed is one Ferretry can make codes from. */
export const seedUsable = (row: ImportRow): boolean => row.totp !== undefined && parseTotpInput(row.totp).ok;
