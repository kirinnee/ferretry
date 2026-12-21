import { createHash, randomBytes } from 'node:crypto';
import {
  type AccountId,
  type AccountKey,
  type AccountRecord,
  type CommitImportRequest,
  IMPORT_ERROR_CODES,
  IMPORT_MAX_ROWS,
  IMPORT_MAX_BYTES,
  IMPORT_TOO_LARGE_WORDS,
  IMPORT_STAGES_MAX,
  IMPORT_TTL_MS,
  type ImportId,
  type ImportPreview,
  ImportPreviewSchema,
  type ImportPreviewRow,
  type ImportResult,
  LOGIN_LABEL_MAX_LENGTH,
  LOGIN_USERNAME_MAX_LENGTH,
  LoginPasswordSchema,
  importSummaryWords,
  parseTotpInput,
  type PutAccountRequest,
  suggestedLoginId,
  visibleText,
} from '../../../contract/routes/index.ts';
import type { AccountDirectory, AccountDraft, KeyedAccountListing } from '../accounts.ts';
import { type ImportFile, ImportFileRefused, type ImportRow, readImportFile, seedUsable } from './formats.ts';

/**
 * STAGED IMPORTS (docs/secrets.md › Import). The export file is held HERE, in daemon memory only, as bytes that are zeroed
 * the moment the import is committed, cancelled or timed out ({@link IMPORT_TTL_MS}); it is never written to disk and no
 * answer, log or audit record quotes a row. The preview is derived from it on demand and carries names, hosts, usernames
 * and flags, never a password, a note's text or a seed.
 *
 * The commit is one directory turn, all or nothing, and takes the owner's passkey proof bound to THIS import and EXACTLY
 * this selection ({@link importSubject}): which rows, which duplicates replace a password, and which rows' code seeds. A
 * selection that differs by one row, or by turning seeds on, is another subject, so a proof never covers more than it showed.
 */

/** The commit came with no proof bound to this selection: the route answers the step-up demand carrying `subject`. */
export class ImportProofMissing extends Error {
  constructor(
    readonly subject: `imp_${string}`,
    readonly summary: string,
  ) {
    super('saving these logins needs a passkey confirmation bound to this selection');
    this.name = 'ImportProofMissing';
  }
}

/** A refusal with its HTTP status and code; the route maps it to an `ApiError`. */
export class ImportRefused extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ImportRefused';
  }
}

interface Held {
  readonly id: ImportId;
  /** The file's own bytes. Zeroed on every way out. */
  readonly bytes: Buffer;
  readonly expiresAtMs: number;
}

export interface ImportPorts {
  readonly directory: Pick<
    AccountDirectory,
    'keyedList' | 'transact' | 'applyAccount' | 'seal' | 'freshSignInId' | 'freshTwoFactorId'
  >;
  readonly clock: { now(): number };
  /** A fresh import id; random by default. */
  readonly importId?: () => ImportId;
  /** Schedule expiry even when no further import request arrives; returns a cancellation. */
  readonly schedule: (expire: () => void, delayMs: number) => () => void;
}

/** The normalised selection a proof is bound to: rows ascending, each with its replace flag, and the rows whose seeds go. */
interface Selection {
  readonly items: readonly { readonly row: number; readonly replace: boolean; readonly duplicateKey?: AccountKey }[];
  readonly seedRows: readonly number[];
}

/** `imp_` and 24 hex digits of the SHA-256 of this import's id and exact selection. */
export function importSubject(id: ImportId, selection: Selection): `imp_${string}` {
  const text = JSON.stringify([
    'ferretry.import-accounts.v1',
    id,
    selection.items.map(item => [item.row, item.replace, item.duplicateKey ?? null]),
    selection.seedRows,
  ]);
  return `imp_${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;
}

const oneLineOf = (text: string, max: number): string =>
  text
    .replaceAll(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, max);

/** One account as duplicate checks read it: its handle, its username and every host it signs in at. */
interface Known {
  readonly handle: AccountId;
  readonly key: AccountKey;
  readonly username: string;
  readonly hosts: ReadonlySet<string>;
}

/** The accounts as the owner's listing says them (the preview). */
function knownFromListing(listing: KeyedAccountListing): readonly Known[] {
  return listing.accounts.map(account => ({
    handle: account.id,
    key: listing.keys.get(account.id) as AccountKey,
    username: (account.username ?? '').toLowerCase(),
    hosts: new Set(
      listing.signIns.flatMap(signIn =>
        signIn.account === account.id && signIn.place.kind === 'site' ? signIn.place.domains : [],
      ),
    ),
  }));
}

/** The accounts as the draft of a turn holds them (the commit), so a duplicate is judged inside the one change. */
function knownFromDraft(draft: Pick<AccountDraft, 'accounts' | 'signIns'>): readonly Known[] {
  return Object.entries(draft.accounts).map(([handle, account]) => ({
    handle: handle as AccountId,
    key: account.key,
    username: (account.username ?? '').toLowerCase(),
    hosts: new Set(
      Object.values(draft.signIns).flatMap(signIn =>
        signIn.account === account.key && signIn.place.kind === 'site' ? signIn.place.domains : [],
      ),
    ),
  }));
}

/**
 * The account that already signs in at the row's host with its username (case aside), or nothing. When several match, the
 * one with the lowest immutable key: the preview (label order) and the commit (storage order) list accounts differently,
 * and both must name the same one.
 */
function duplicateOf(known: readonly Known[], row: ImportRow): Known | undefined {
  if (row.host === undefined) return undefined;
  const wanted = (row.username ?? '').toLowerCase();
  return known
    .filter(each => each.username === wanted && each.hosts.has(row.host as string))
    .reduce<Known | undefined>(
      (first, each) => (first === undefined || each.key < first.key ? each : first),
      undefined,
    );
}

/** What the store's one-line text cannot hold: control and format characters. */
const UNREPRESENTABLE = /[\p{Cc}\p{Cf}]/u;

/** What a username cannot hold as written: also a line or paragraph separator and an unpaired surrogate (not well-formed text). */
const UNUSABLE_USERNAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A spelling the store would change or cannot keep: flagged, never saved altered. */
const usernameUnusable = (username: string | undefined): boolean =>
  username !== undefined &&
  (UNUSABLE_USERNAME.test(username) || !username.isWellFormed() || username.trim() !== username);

function problemOf(row: ImportRow): ImportPreviewRow['problem'] {
  // First, so another unusable field of the same row never hides it: the owner would fix that field and meet this one only on retry.
  if (usernameUnusable(row.username)) return 'username_unusable';
  if (row.problem !== undefined) return row.problem;
  if (row.name === '') return 'name_missing';
  if (row.name.length > LOGIN_LABEL_MAX_LENGTH) return 'name_too_long';
  // The store keeps one plain line: a joining or other hidden format character (a joined emoji) cannot be saved or shown.
  if (UNREPRESENTABLE.test(row.name) || !row.name.isWellFormed()) return 'name_unusable';
  if ((row.note?.length ?? 0) > 4_000) return 'note_too_long';
  if (row.totp !== undefined && !seedUsable(row)) return 'seed_unusable';
  if (row.password !== undefined && !LoginPasswordSchema.safeParse(row.password).success) return 'password_unusable';
  if ((row.username?.length ?? 0) > LOGIN_USERNAME_MAX_LENGTH) return 'username_too_long';
  return undefined;
}

/** A handle for a new account, free in `taken`. */
function freeHandle(row: ImportRow, taken: Readonly<Record<string, unknown>>): AccountId {
  const base = suggestedLoginId(row.name).slice(0, 56).replace(/_+$/u, '') || 'LOGIN';
  for (let n = 1; ; n += 1) {
    const handle = n === 1 ? base : `${base}_${String(n)}`;
    if (!Object.hasOwn(taken, handle)) return handle as AccountId;
  }
}

const stagesFull = (): ImportRefused =>
  new ImportRefused(
    409,
    IMPORT_ERROR_CODES.stagesFull,
    'Finish or cancel an import you already started before adding another.',
  );

export class AccountImports {
  readonly #held = new Map<ImportId, Held>();
  readonly #expiry = new Map<ImportId, () => void>();

  constructor(private readonly ports: ImportPorts) {}

  /** Reads the file and holds it. A file that is not a known export, is empty or is too long is refused, holding nothing. */
  async stage(text: string): Promise<ImportPreview> {
    this.#sweep();
    if (Buffer.byteLength(text, 'utf8') > IMPORT_MAX_BYTES)
      throw new ImportRefused(413, IMPORT_ERROR_CODES.tooLarge, IMPORT_TOO_LARGE_WORDS);
    if (this.#held.size >= IMPORT_STAGES_MAX) throw stagesFull();
    const file = this.#read(text);
    const held: Held = {
      id: this.ports.importId?.() ?? (`ims_${randomBytes(12).toString('hex')}` as ImportId),
      // UTF-16, so an unpaired surrogate reads back exactly as supplied: UTF-8 would turn it into U+FFFD and change a username silently.
      bytes: Buffer.from(text, 'utf16le'),
      expiresAtMs: this.ports.clock.now() + IMPORT_TTL_MS,
    };
    let preview: ImportPreview;
    try {
      preview = await this.#preview(held, file);
      // Retained only if the answer the owner's list will carry can be sent: one unsendable row must never break the list of the other waiting imports.
      if (!ImportPreviewSchema.safeParse(preview).success)
        throw new ImportRefused(
          400,
          'malformed_import',
          'This file has a login the preview cannot show. Fix or remove it in the export and try again.',
        );
    } catch (error) {
      held.bytes.fill(0);
      throw error;
    }
    // The count is judged again here, after the awaited preview: two overlapping stages must not both take the last slot.
    this.#sweep();
    if (this.#held.size >= IMPORT_STAGES_MAX) {
      held.bytes.fill(0);
      throw stagesFull();
    }
    this.#held.set(held.id, held);
    try {
      this.#expiry.set(
        held.id,
        this.ports.schedule(() => this.#drop(held), IMPORT_TTL_MS),
      );
    } catch (error) {
      this.#drop(held);
      throw error;
    }
    return preview;
  }

  async list(): Promise<readonly ImportPreview[]> {
    this.#sweep();
    return await Promise.all([...this.#held.values()].map(async held => await this.#preview(held, this.#file(held))));
  }

  async view(id: ImportId): Promise<ImportPreview> {
    const held = this.#own(id);
    return await this.#preview(held, this.#file(held));
  }

  /** Drops the file, zeroed. `false`: there was none (timed out or already used). */
  cancel(id: ImportId): boolean {
    this.#sweep();
    const held = this.#held.get(id);
    if (held === undefined) return false;
    this.#drop(held);
    return true;
  }

  /** What a proof for this selection is bound to, or why the selection is refused. */
  async subjectOf(id: ImportId, request: CommitImportRequest): Promise<{ subject: `imp_${string}`; seeds: number }> {
    const held = this.#own(id);
    const selection = this.#selection(
      this.#file(held),
      request,
      knownFromListing(await this.ports.directory.keyedList()),
    );
    return { subject: importSubject(id, selection), seeds: selection.seedRows.length };
  }

  /**
   * Saves the selection in ONE directory turn, after `claim` takes the passkey proof bound to it. A duplicate that is
   * ticked without "replace password" is skipped, never written. Nothing is written for an unticked row, every new
   * account is a Login that asks first (no default is written), and the file is zeroed on success. A failure writes
   * nothing and leaves the import waiting.
   */
  async commit(
    id: ImportId,
    request: CommitImportRequest,
    claim: (subject: `imp_${string}`) => boolean,
  ): Promise<ImportResult> {
    const held = this.#own(id);
    const file = this.#file(held);
    const directory = this.ports.directory;
    const result = await directory.transact(async draft => {
      // A commit may have waited for the store lock while its import expired or was cancelled.
      this.#own(id);
      // Recheck the REVIEWED immutable identity under the directory lock, before consuming the proof or sealing anything.
      const initial = knownFromDraft(draft);
      const selection = this.#selection(file, request, initial);
      const subject = importSubject(id, selection);
      if (!claim(subject))
        throw new ImportProofMissing(subject, importSummaryWords(selection.accounts, selection.seedRows.length));
      const seeds = new Set(selection.seedRows);
      const created: AccountId[] = [];
      const replaced: AccountId[] = [];
      let skipped = 0;
      let seedCount = 0;
      // Judged once, then kept current: a later row of the same file is a duplicate of an earlier one it just created.
      const known = [...initial];
      for (const { row: at, replace } of selection.items) {
        const row = file.rows[at] as ImportRow;
        const duplicate = duplicateOf(known, row);
        if (duplicate !== undefined) {
          if (replace && row.password !== undefined) {
            await directory.applyAccount(draft, duplicate.handle, { password: row.password });
            replaced.push(duplicate.handle);
          } else skipped += 1;
          continue;
        }
        const handle = freeHandle(row, draft.accounts);
        const change: PutAccountRequest = {
          label: oneLineOf(row.name, LOGIN_LABEL_MAX_LENGTH) || handle,
          kind: 'login',
          ...(row.username === undefined ? {} : { username: row.username }),
          ...(row.password === undefined ? {} : { password: row.password }),
          ...(row.note === undefined ? {} : { note: { text: row.note, private: true } }),
        };
        const account = await directory.applyAccount(draft, handle, change);
        if (row.host !== undefined) {
          // The store's own check (at most 512 sign-ins) judges the whole change before anything is written.
          draft.signIns[directory.freshSignInId(draft)] = {
            account: account.key,
            place: { kind: 'site', domains: [row.host], match: [] },
            createdAt: draft.at,
            updatedAt: draft.at,
          };
        }
        const parsed = seeds.has(at) && row.totp !== undefined ? parseTotpInput(row.totp) : undefined;
        if (parsed?.ok === true) {
          const factor = {
            id: directory.freshTwoFactorId(draft),
            kind: 'totp' as const,
            label: 'Authenticator app',
            seal: await directory.seal(draft, account.key, 'totp', parsed.value.seed),
            params: parsed.value.params,
            ...(parsed.value.issuer === undefined ? {} : { issuer: parsed.value.issuer }),
            ...(parsed.value.accountName === undefined ? {} : { accountName: parsed.value.accountName }),
            addedAt: draft.at,
            addedBy: 'owner' as const,
          };
          draft.accounts[handle] = { ...(draft.accounts[handle] as AccountRecord), factors: [factor] };
          seedCount += 1;
        }
        known.push({
          handle,
          key: account.key,
          username: (row.username ?? '').toLowerCase(),
          hosts: new Set(row.host === undefined ? [] : [row.host]),
        });
        created.push(handle);
      }
      return { created, replaced, skipped, seedCount };
    });
    this.#drop(held);
    return {
      v: 1,
      id,
      created: result.created,
      replaced: result.replaced,
      skippedDuplicates: result.skipped,
      seeds: result.seedCount,
    };
  }

  /** Drops every staged file (a daemon shutting down, or a test). */
  clear(): void {
    for (const held of [...this.#held.values()]) this.#drop(held);
  }

  #read(text: string): ImportFile {
    try {
      return readImportFile(text, IMPORT_MAX_ROWS);
    } catch (error) {
      throw error instanceof ImportFileRefused ? new ImportRefused(400, error.code, error.message) : error;
    }
  }

  #file(held: Held): ImportFile {
    return this.#read(held.bytes.toString('utf16le'));
  }

  #own(id: ImportId): Held {
    this.#sweep();
    const held = this.#held.get(id);
    if (held === undefined)
      throw new ImportRefused(
        404,
        IMPORT_ERROR_CODES.unknownImport,
        'That import is gone: it timed out, was used or was cancelled. Choose the file again.',
      );
    return held;
  }

  #sweep(): void {
    const now = this.ports.clock.now();
    for (const held of [...this.#held.values()]) if (held.expiresAtMs <= now) this.#drop(held);
  }

  #drop(held: Held): void {
    this.#expiry.get(held.id)?.();
    this.#expiry.delete(held.id);
    held.bytes.fill(0);
    this.#held.delete(held.id);
  }

  async #preview(held: Held, file: ImportFile): Promise<ImportPreview> {
    const known = knownFromListing(await this.ports.directory.keyedList());
    const rows = file.rows.map((row, at): ImportPreviewRow => {
      const duplicateAccount = duplicateOf(known, row);
      const problem = problemOf(row);
      return {
        row: at,
        // Hidden format characters are left out of the DISPLAY of a name (the row is flagged), so the answer always passes its schema.
        name: oneLineOf(row.name.replaceAll(/\p{Cf}/gu, '').toWellFormed(), LOGIN_LABEL_MAX_LENGTH) || 'Untitled',
        ...(row.host === undefined ? {} : { host: row.host }),
        // As supplied; a character a terminal could act on (or an edge space) shows as a visible escape, and a long one is cut (both flagged).
        ...(row.username === undefined ? {} : { username: visibleText(row.username, LOGIN_USERNAME_MAX_LENGTH) }),
        hasPassword: row.password !== undefined,
        hasNote: row.note !== undefined,
        hasSeed: seedUsable(row),
        ...(duplicateAccount === undefined
          ? {}
          : { duplicateOf: duplicateAccount.handle, duplicateKey: duplicateAccount.key }),
        ...(problem === undefined ? {} : { problem }),
      };
    });
    return { v: 1, id: held.id, format: file.format, expiresAt: new Date(held.expiresAtMs).toISOString(), rows };
  }

  /** The request as a normalised selection, or a refusal: unknown, repeated or unusable rows are never guessed at. */
  #selection(
    file: ImportFile,
    request: CommitImportRequest,
    known: readonly Known[],
  ): Selection & { readonly accounts: number } {
    const seen = new Set<number>();
    for (const item of request.items) {
      const row = file.rows[item.row];
      if (row === undefined || seen.has(item.row) || problemOf(row) !== undefined)
        throw new ImportRefused(
          400,
          IMPORT_ERROR_CODES.badSelection,
          'The rows you picked do not match this file: choose the rows again.',
        );
      seen.add(item.row);
      if (duplicateOf(known, row)?.key !== item.duplicateKey)
        throw new ImportRefused(
          409,
          IMPORT_ERROR_CODES.stalePreview,
          'The matching accounts changed while you reviewed this import. Review the updated preview and confirm again.',
        );
      if (item.replacePassword === true && (item.duplicateKey === undefined || row.password === undefined))
        throw new ImportRefused(
          400,
          IMPORT_ERROR_CODES.badSelection,
          'Only a reviewed duplicate with a password can replace one.',
        );
    }
    const items = [...request.items]
      .sort((a, b) => a.row - b.row)
      .map(item => ({
        row: item.row,
        replace: item.replacePassword === true,
        ...(item.duplicateKey === undefined ? {} : { duplicateKey: item.duplicateKey }),
      }));
    const newHosts = new Set<string>();
    const newRows = items.filter(item => {
      const row = file.rows[item.row] as ImportRow;
      const identity =
        row.host === undefined ? undefined : JSON.stringify([row.host, (row.username ?? '').toLowerCase()]);
      const duplicate = item.duplicateKey !== undefined || (identity !== undefined && newHosts.has(identity));
      if (identity !== undefined) newHosts.add(identity);
      return !duplicate;
    });
    const seedRows = request.seeds
      ? newRows.filter(item => seedUsable(file.rows[item.row] as ImportRow)).map(item => item.row)
      : [];
    const accounts = newRows.length + items.filter(item => item.duplicateKey !== undefined && item.replace).length;
    return { items, seedRows, accounts };
  }
}
