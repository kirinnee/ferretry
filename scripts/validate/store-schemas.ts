/**
 * `store-schemas` (`docs/upgrade-step.md`, "The schema record"): a stored-schema change needs an upgrade step, and this
 * check is what says so BEFORE an owner's file is called damaged.
 *
 * Every declared stored file has one row in `config/store-schemas.tsv`: its id, its `format`, a hash of its schema as the
 * code defines it, and how the last change was covered. A file the check cannot hash is a row too, `uncovered`, with the
 * reason (a stated gap, never silence). The hash is computed, never read from a doc:
 *
 * - a `sqlite` store: the kernel's own `schemaHash` (`worker-db/ops.ts`, the one that is stored in the file's `meta` and
 *   compared on open: a file whose stored hash is not a prefix of this one is `StoreDamagedError`) over the list its worker
 *   serves with, plus the `add` of its step. The worker modules are read through the kernel's own `takeServed`, so the
 *   list is the one the worker really opens with, CHECKs built from contract lists included;
 * - a `json` / `jsonl` store with a zod schema: sha-256 of the canonical JSON Schema of that schema (the reader's INPUT
 *   side, so `.strict()`, enum and literal unions, defaults and `format` fields are all in it). There is no kernel hash for
 *   these: a document is checked by its schema on read, so the schema itself is what is hashed. A jsonl file whose def
 *   carries no schema is hashed through the line schema `LINE_SCHEMAS` names for it.
 *
 * Findings (way forward only: old data read by new code):
 *
 * 1. The record must equal the code (a stale or missing row names the store, the old and the new hash).
 * 2. Against the base branch's record, a store whose hash changed must be covered. For a sqlite file "covered" is not a
 *    claim read from text: the check builds the OLD file in memory (the recorded list is a prefix of the new one, or an
 *    `earlier` list the worker registers) and opens it with the kernel's own `openSchema`, as the worker would. What the
 *    kernel refuses is red here, with the kernel's sentence:
 *    - `tail`: statements APPENDED at the same format that the kernel will build (CREATE TABLE/INDEX/VIEW/TRIGGER);
 *    - `step <from>→<format>`: `format` went up by one, the def's `upgrade: { from, add }` is real and the old list is a
 *      prefix of the new one;
 *    - `earlier`: an edited statement whose old list the worker registers with a NON-EMPTY `rebuild`, a test in its package
 *      that names the old hash, and a rebuild that gives the current shape.
 *    A document: `format` up by one and the def's `upgrade` (`{ from, run }` or `{ none }`). Anything else is red.
 *    There is no other escape hatch: nothing is "compatible by itself".
 * 3. A store that cannot be hashed is a recorded gap; a NEW one, a hashed one that stops being hashable, and a hashed one
 *    that the base recorded and is now a gap are red.
 *
 * `bun scripts/validate/store-schemas.ts --write` rewrites the record, and refuses a change rule 2 would refuse.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Database } from 'bun:sqlite';
import { z } from 'zod';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import { loadWorkspace, sourceFiles } from '../gen/lib/workspace.ts';
import {
  COLUMNS,
  type Load,
  canonical,
  columnFile,
  columnId,
  jsonSchemaOf,
  schemaFileText,
  widerProblem,
} from './stored-columns.ts';

export { canonical };

const CHECK = 'store-schemas';
export const RECORD = 'config/store-schemas.tsv';
const POINTER = 'docs/upgrade-step.md';
const HEADER = ['id', 'kind', 'format', 'statements', 'hash', 'covered'] as const;
const UNCOVERED = 'uncovered';
const DELETED = 'deleted';

/** The kernel functions this check runs (the real ones; a test hands the same). */
export interface Kernel {
  readonly schemaHash: (plugin: readonly string[]) => string;
  readonly installSchema: (db: Handle, plugin: readonly string[], file?: string) => unknown;
  readonly openSchema: (
    db: Handle,
    plugin: readonly string[],
    file: string,
    step: SqliteStepDef | undefined,
    appends: 'creates' | 'creates-and-columns',
    earlier?: readonly EarlierEntry[],
  ) => { readonly tail: unknown };
  readonly tailPending: (tail: never) => boolean;
  readonly runTailStep: (db: Handle, tail: never) => unknown;
}

/** The kernel's `SqliteHandle`. */
export interface Handle {
  query<Row>(sql: string, params?: readonly unknown[]): readonly Row[];
  run(sql: string, params?: readonly unknown[]): { readonly changes: number };
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface SqliteStepDef {
  readonly from: number;
  readonly add: readonly string[];
  readonly backfill?: { readonly sql: string; readonly batch: number };
}

/** What a worker registers as `earlier`. */
export interface EarlierEntry {
  readonly list: readonly string[];
  readonly rebuild: readonly string[];
}

/** One store as the code defines it today. */
export interface Computed {
  /** `<package id>:<path>`: where the file lives and which package owns its def. */
  readonly id: string;
  readonly kind: 'sqlite' | 'json' | 'jsonl' | 'column';
  readonly format: number;
  /** Statements in the effective sqlite list (plugin list + step `add`); `0` for a document. */
  readonly statements: number;
  readonly hash: string;
  /** How a change of THIS def's schema is covered: `step <from>` / `none` / `-` (no upgrade written). */
  readonly step: string;
  /** The effective sqlite list (plugin + add), so an append can be told from an edit. Absent for a document. */
  readonly list?: readonly string[];
  /** The plugin part of it, as the worker serves it. */
  readonly plugin?: readonly string[];
  /** The def's sqlite step, when it has an `add`. */
  readonly stepDef?: SqliteStepDef;
  /** The statements a worker may append: creates only, or columns too (the Tail host's files). */
  readonly appends?: 'creates' | 'creates-and-columns';
  /** Every `earlier` list the worker registers, with its hash and whether a test of the package names that hash. */
  readonly earlier?: readonly { readonly hash: string; readonly entry: EarlierEntry; readonly tested: boolean }[];
  /** Where it is declared, for a sentence. */
  readonly where: string;
  /** A sqlite file: the worker's package folder (the sources where its columns are read). */
  readonly pkg?: string;
  /** A JSON column (kind `column`): the JSON Schema itself, kept in its own file so a change can be compared with the base's. */
  readonly json?: unknown;
  /** A JSON column whose reader only casts. */
  readonly cast?: boolean;
  /** A JSON column: the id of its store. */
  readonly store?: string;
}

/** A store the code declares that this check cannot hash. */
export interface Uncovered {
  readonly id: string;
  readonly where: string;
  readonly why: string;
}

/** One row of `config/store-schemas.tsv`. */
export interface Row {
  readonly id: string;
  /** `sqlite` | `json` | `jsonl` | `column` | `uncovered`. */
  readonly kind: string;
  readonly format: number;
  readonly statements: number;
  /** The hash; `-` for an `uncovered` row. */
  readonly hash: string;
  /** `initial` | `tail` | `step <from>→<format>` | `none` | `earlier`; for an `uncovered` row, the reason. */
  readonly covered: string;
}

// ─── hashes ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The hash of a stored document's reader: sha-256 of the canonical JSON Schema of what the file may hold. **Declared gap:**
 * a `.refine()`, `.superRefine()`, `.transform()` or `z.custom()` is code, not data: JSON Schema cannot hold it, so changing
 * only that does not move the hash.
 */
export function documentHash(schema: z.ZodType): string {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' });
  return createHash('sha256').update(canonical(json), 'utf8').digest('hex');
}

// ─── reading the code ─────────────────────────────────────────────────────────────────────────────────────────────

/** What this check needs of a `defineState` value (a frozen object the contract made). */
export interface StateDef {
  readonly kind: 'state';
  readonly name: string;
  readonly path: string;
  readonly store: string;
  readonly format: number;
  readonly schema?: z.ZodType;
  readonly upgrade?: { readonly from?: number; readonly add?: readonly string[]; readonly none?: string };
}

const isDef = (value: unknown): value is StateDef =>
  typeof value === 'object' &&
  value !== null &&
  (value as { kind?: unknown }).kind === 'state' &&
  typeof (value as { name?: unknown }).name === 'string' &&
  typeof (value as { path?: unknown }).path === 'string';

/** A def an export is, or the `state` list of a plugin manifest an export is (`manifest.ts` declares its own inline). */
function defsIn(value: unknown): StateDef[] {
  if (isDef(value)) return [value];
  const state = (value as { data?: { state?: unknown } } | null)?.data?.state;
  return Array.isArray(state) ? state.filter(isDef) : [];
}

const posix = (path: string): string => (sep === '/' ? path : path.split(sep).join('/'));

/** The sqlite stores' lists as each worker serves them, keyed by the def's `name:path`. */
export interface Served {
  readonly schema: readonly string[];
  /** The worker's `earlier` option: plugin lists an earlier release built files with, and how they are rebuilt. */
  readonly earlier?: readonly EarlierEntry[];
  readonly where: string;
  /** The worker's package folder, relative to the root, so a test of that package can be looked for. */
  readonly pkg: string;
}

export interface Declared {
  readonly def: StateDef;
  readonly where: string;
  /** The id of the package whose file declares the def. */
  readonly pkg: string;
}

export interface NamedSchema {
  readonly file: string;
  readonly name: string;
  /** The reader parses `{ <wrap>: [entry, …] }` by hand, entry by entry: the check puts that envelope together over `name`. */
  readonly wrap?: string;
}

/**
 * Line schemas for jsonl files whose def carries none (adding `schema` to such a def would change the reader, so the schema
 * the lines are really parsed with is named here instead). Key: the store id. The hash is the same one a def's schema gets.
 */
export const LINE_SCHEMAS: Readonly<Record<string, NamedSchema>> = {
  'conversation:*/queue.jsonl': { file: 'packages/core/mailbox/contract/lines.ts', name: 'QueueEventSchema' },
  'conversation:*/sends.jsonl': { file: 'packages/core/mailbox/contract/lines.ts', name: 'SendLineSchema' },
  'conversation:*/inbox.jsonl': { file: 'packages/plugins/conversation/contract/lines.ts', name: 'InboxLineSchema' },
  'conversation:*/outbox.jsonl': { file: 'packages/plugins/conversation/contract/lines.ts', name: 'OutboxLineSchema' },
  'conversation:*/answers.jsonl': { file: 'packages/plugins/conversation/contract/lines.ts', name: 'AnswerLineSchema' },
  // Whole-document readers of json files whose defs carry no schema either (each reader parses with exactly this).
  'accounts:identity-links.json': {
    file: 'packages/plugins/accounts/contract/routes/identity-links.ts',
    name: 'IdentityLinksDocumentSchema',
  },
  'accounts:sign-in-rules.json': {
    file: 'packages/plugins/accounts/contract/routes/sign-in-rules.ts',
    name: 'OriginalSignInRulesDocumentSchema',
  },
  'accounts:project-sign-in-rules.json': {
    file: 'packages/plugins/accounts/contract/routes/sign-in-rules.ts',
    name: 'ProjectSignInRulesDocumentSchema',
  },
  'accounts:sign-in-ways.json': {
    file: 'packages/plugins/accounts/daemon/lib/ways/document.ts',
    name: 'SignInWaysDocumentSchema',
  },
  // Documents whose def carries no schema because the reader (in `daemon/`) parses with its own: a `schema` on a def would change
  // the read, so the schema the reader really uses is named here. Nothing about how a file is read or written changes.
  'accounts:accounts.json': {
    file: 'packages/plugins/accounts/contract/routes/accounts.ts',
    name: 'AccountIndexDocumentSchema',
  },
  'accounts:copy-rules.json': {
    file: 'packages/plugins/accounts/daemon/adapters/secure-copy/file-paste-rules.ts',
    name: 'RulesDocumentSchema',
  },
  'connections:tunnel.json': {
    file: 'packages/plugins/connections/daemon/adapters/tunnel/file-tunnel-holding.ts',
    name: 'HoldingSchema',
  },
  'connections:tunnel-program.json': {
    file: 'packages/plugins/connections/daemon/adapters/tunnel/ferretry-cloudflared.ts',
    name: 'InstalledProgramSchema',
  },
  'ferrets:auto-resume.json': {
    file: 'packages/core/ferrets/daemon/lib/session/auto-resume/types.ts',
    name: 'AutoResumeLedgerSchema',
  },
  'ferrets:auto-resume-summary.json': {
    file: 'packages/core/ferrets/daemon/lib/protocol/auto-resume.ts',
    name: 'AutoResumeSummarySchema',
  },
  // The restart queue is read by hand (`{ queued }`, then each entry on its own so one bad entry is dropped, not the file).
  'ferrets:restarts.json': {
    file: 'packages/core/ferrets/contract/session-restart.ts',
    name: 'RestartQueueEntrySchema',
    wrap: 'queued',
  },
  'registry:registries.json': {
    file: 'packages/plugins/registry/daemon/lib/shared-registries/document.ts',
    name: 'RegistryDocumentSchema',
  },
  'registry:links.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-links/document.ts',
    name: 'LinksDocumentSchema',
  },
  'registry:members.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-members/document.ts',
    name: 'MembersDocumentSchema',
  },
  'registry:shares.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-members/document.ts',
    name: 'SharesDocumentSchema',
  },
  'registry:installs.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-installs/store.ts',
    name: 'RegistryInstallStateSchema',
  },
  'registry:install-prefs.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-installs/prefs.ts',
    name: 'RegistryInstallPrefsStateSchema',
  },
  'registry:first-seen.json': {
    file: 'packages/plugins/registry/daemon/lib/registry-installs/first-seen.ts',
    name: 'FirstSeenStateSchema',
  },
  'registry:pulls.json': {
    file: 'packages/plugins/registry/daemon/lib/pulls/state.ts',
    name: 'RegistryPullsStateSchema',
  },
  'registry:sites.json': {
    file: 'packages/plugins/registry/daemon/lib/sites/service.ts',
    name: 'RegistrySitesDocumentSchema',
  },
  'registry:member-passkeys.json': {
    file: 'packages/plugins/registry/daemon/adapters/member-passkey-store.ts',
    name: 'MemberPasskeysDocumentSchema',
  },
  'registry:member-unlocks.json': {
    file: 'packages/plugins/registry/daemon/adapters/member-unlocks.ts',
    name: 'MemberUnlocksDocumentSchema',
  },
};

/** The schema a map entry names, put together as the reader reads (an envelope parsed by hand is rebuilt over its entry schema). */
export function schemaOf(mod: Readonly<Record<string, unknown>>, entry: NamedSchema): z.ZodType | undefined {
  const schema = mod[entry.name] as z.ZodType | undefined;
  if (schema === undefined) return undefined;
  return entry.wrap === undefined ? schema : z.strictObject({ [entry.wrap]: z.array(schema) });
}

/**
 * Declared stores that no code parses as a document: a recorded gap with THIS reason (never the generic "no schema"). A def
 * deleted from here is a separate piece; the row stays a gap until a reader exists.
 */
export const NO_DOCUMENT: Readonly<Record<string, string>> = {
  'connections:advertisement.json': 'declared, but no code reads or writes it through the def: no shape to protect',
  'ferrets:limits-applied.json': 'declared, but no code reads or writes it through the def: no shape to protect',
  'ferrets:moves/*.json':
    'declared, but no code reads or writes it through the def (the move report is move-inflight.md, opaque)',
  'browsers:data.json': 'declared, but no code reads or writes it through the def: no shape to protect',
  'ferrets:monitor-tick.json': 'rewritten at every tick, nothing kept; written from a JSON text, read by no schema',
};

/** The pure part: what the code declares + what each worker serves → computed stores, the gaps and the id collisions. */
export function compute(
  declared: readonly Declared[],
  served: ReadonlyMap<string, Served>,
  kernel: Pick<Kernel, 'schemaHash'>,
  options: {
    readonly gaps?: readonly Uncovered[];
    readonly external?: ReadonlyMap<string, z.ZodType>;
    /** Why a named schema could not be taken (its module did not import, or the name is not exported). */
    readonly unnamed?: ReadonlyMap<string, string>;
    /** Whether a test in the package folder names this hash (the proof an `earlier` rebuild was run). */
    readonly tested?: (pkg: string, hash: string) => boolean;
  } = {},
): { readonly stores: Computed[]; readonly uncovered: Uncovered[]; readonly problems: string[] } {
  const stores: Computed[] = [];
  const uncovered: Uncovered[] = [...(options.gaps ?? [])];
  const problems: string[] = [];
  // A def a manifest repeats beside its contract (the same file declared twice) is one store when both say the same.
  const keep = (store: Computed): void => {
    const first = stores.find(other => other.id === store.id);
    if (first === undefined) stores.push(store);
    else if (first.hash !== store.hash || first.format !== store.format)
      problems.push(
        `${store.id} is declared twice in one package (${first.where} and ${store.where}) with different schemas or formats (${short(first.hash)} / ${short(store.hash)}): one id would hide one of them`,
      );
  };
  for (const { def, where, pkg } of declared) {
    const id = `${pkg}:${def.path}`;
    if (def.store === 'sqlite-cache' || def.store === 'secret' || def.store === 'opaque') continue; // nothing an upgrade could keep
    const step = def.upgrade === undefined ? '-' : def.upgrade.none !== undefined ? 'none' : `step ${def.upgrade.from}`;
    if (def.store === 'sqlite') {
      const worker = served.get(`${def.name}:${def.path}`);
      if (worker === undefined) {
        uncovered.push({ id, where, why: 'a sqlite file no worker module serves (not opened through serveWorkerDb)' });
        continue;
      }
      const add = def.upgrade?.add ?? [];
      const list = [...worker.schema, ...add];
      const earlier = (worker.earlier ?? []).map(entry => {
        // The kernel matches a stored hash against the earlier list ALONE (`rebuilt` in worker-db/ops.ts), never with the step's add.
        const hash = kernel.schemaHash(entry.list);
        return { hash, entry, tested: options.tested?.(worker.pkg, hash) ?? false };
      });
      keep({
        id,
        kind: 'sqlite',
        format: def.format,
        statements: list.length,
        hash: kernel.schemaHash(list),
        step,
        list,
        plugin: worker.schema,
        ...(add.length === 0 ? {} : { stepDef: def.upgrade as SqliteStepDef }),
        appends: 'creates',
        pkg: worker.pkg,
        ...(earlier.length === 0 ? {} : { earlier }),
        where,
      });
    } else if (def.store === 'json' || def.store === 'jsonl') {
      const schema = def.schema ?? options.external?.get(id);
      if (schema === undefined) {
        uncovered.push({
          id,
          where,
          why: NO_DOCUMENT[id] ?? options.unnamed?.get(id) ?? `a ${def.store} file with no zod schema on its def`,
        });
        continue;
      }
      try {
        keep({
          id,
          kind: def.store,
          format: def.format,
          statements: 0,
          hash: documentHash(schema),
          step,
          where,
        });
      } catch (error) {
        uncovered.push({ id, where, why: `its schema has no JSON Schema form (${(error as Error).message})` });
      }
    }
  }
  const gapIds = new Set<string>();
  const distinct = uncovered.filter(gap => !gapIds.has(gap.id) && gapIds.add(gap.id));
  return { stores: stores.sort((a, b) => a.id.localeCompare(b.id)), uncovered: distinct, problems };
}

// ─── the record ───────────────────────────────────────────────────────────────────────────────────────────────────

export function parseRecord(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const cells = line.split('\t');
    if (cells[0] === 'id') continue;
    const [id, kind, format, statements, hash, covered] = cells;
    if (cells.length !== HEADER.length || id === undefined || kind === undefined || hash === undefined)
      throw new Error(`${RECORD}: a row has ${HEADER.length} tab-separated columns (${HEADER.join(', ')}): "${line}"`);
    rows.push({ id, kind, format: Number(format), statements: Number(statements), hash, covered: covered ?? '' });
  }
  return rows;
}

export function renderRecord(rows: readonly Row[]): string {
  const head = [
    '# One row per stored file this repo declares. Owned by scripts/validate/store-schemas.ts: do not edit by hand,',
    `# run \`bun scripts/validate/store-schemas.ts --write\` after a schema change. Read ${POINTER} first.`,
    '# covered: initial | tail (appended CREATEs, the kernel builds them) | step <from>→<format> | earlier (rebuild) | none | wider (a column: proven wider).',
    `# kind ${UNCOVERED}: the file cannot be hashed (hash -); "covered" is the reason. A change to its shape is NOT caught.`,
    HEADER.join('\t'),
  ];
  return `${[...head, ...[...rows].sort((a, b) => a.id.localeCompare(b.id)).map(row => [row.id, row.kind, row.format, row.statements, row.hash, row.covered].join('\t'))].join('\n')}\n`;
}

const short = (hash: string): string => hash.slice(0, 12);

// ─── the kernel as the oracle ─────────────────────────────────────────────────────────────────────────────────────

/** A bun:sqlite database in memory behind the kernel's handle. */
export function memory(): Handle {
  const database = new Database(':memory:');
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.run(sql, params as never[]).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
}

/** Tables, columns and indexes of a database, so two builds of "the same schema" can be compared. */
function shapeOf(db: Handle): string {
  const objects = db.query<{ type: string; name: string; tbl_name: string; sql: string | null }>(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
  );
  // The CREATE text is part of the shape (a CHECK lives only there); a rename quotes names and a rebuild may re-space.
  const text = (sql: string | null): string => (sql ?? '').replace(/["`\s]/gu, '').toLowerCase();
  const columns = objects
    .filter(object => object.type === 'table')
    .map(object => `${object.name}: ${canonical(db.query(`PRAGMA table_info("${object.name}")`))}`);
  return [
    ...objects.map(object => `${object.type} ${object.name} on ${object.tbl_name}: ${text(object.sql)}`),
    ...columns,
  ].join('\n');
}

/**
 * What the kernel says to opening a file built from `oldList` (at `format`) with the new list: its own `openSchema`, then every
 * tail statement it defers. `undefined` is "it opens"; otherwise the kernel's own sentence.
 */
export function kernelRefusal(
  kernel: Kernel,
  now: Computed,
  oldList: readonly string[],
  format: number,
  earlier: readonly EarlierEntry[] | undefined,
): string | undefined {
  const db = memory();
  try {
    kernel.installSchema(db, oldList, now.id);
    db.run(`PRAGMA user_version = ${format}`);
    const opened = kernel.openSchema(
      db,
      now.plugin ?? [],
      now.id,
      now.stepDef,
      now.appends ?? 'creates',
      earlier === undefined ? undefined : earlier,
    );
    while (kernel.tailPending(opened.tail as never)) kernel.runTailStep(db, opened.tail as never);
    if (earlier !== undefined) {
      const fresh = memory();
      try {
        kernel.installSchema(fresh, now.list ?? [], now.id);
        if (shapeOf(db) !== shapeOf(fresh))
          return 'the `earlier` rebuild does not leave the tables, columns, CHECKs and indexes a fresh file of the current list has (its CREATE text differs)';
      } finally {
        fresh.close();
      }
    }
    return undefined;
  } catch (error) {
    return (error as { sentence?: string }).sentence ?? (error as Error).message;
  } finally {
    db.close();
  }
}

/**
 * How the move from `before` (a recorded row) to the code now is covered, or the sentence that says it is not.
 */
export function coverage(
  before: Row,
  now: Computed,
  kernel: Kernel,
  baseJson?: unknown,
  stores: readonly Computed[] = [],
): { readonly covered: string } | { readonly refusal: string } {
  if (before.hash === now.hash && before.format === now.format) return { covered: before.covered };
  const where = `${now.id} (${now.where})`;
  const sayings = `${where}: the stored schema changed (${short(before.hash)} → ${short(now.hash)}, format ${before.format} → ${now.format})`;
  const refuse = (text: string): { refusal: string } => ({ refusal: `${sayings}. ${text} (see ${POINTER}).` });
  if (before.kind === UNCOVERED) return { covered: 'initial' };
  if (now.kind === 'column') {
    // The format of a column is its store's: that move is judged on the store's own row.
    if (before.hash === now.hash) return { covered: before.covered };
    const store = stores.find(other => other.id === now.store);
    if (now.format === before.format + 1 && store?.stepDef?.backfill !== undefined)
      return { covered: `step ${before.format}→${now.format}` };
    if (baseJson === undefined)
      return refuse(
        `The base holds no schema file for this column (${columnFile(now.id)}), so the change cannot be compared with it`,
      );
    const problem = widerProblem(baseJson, now.json, { cast: now.cast === true });
    if (problem !== undefined)
      return refuse(
        `A column has no step of its own (the kernel refuses a step with no ADD COLUMN), so a change is covered only when it is PROVEN wider: every old document still right. It is not: ${problem}. Cover it with a real step of the store (a column and a backfill, ${POINTER}), or make the change wider (a new property that is not required, a new enum or union member, a looser limit)`,
      );
    return { covered: 'wider' };
  }
  if (now.format < before.format) return refuse('The format went DOWN.');
  if (now.kind === 'sqlite') {
    const list = now.list ?? [];
    const n = before.statements;
    const prefix = list.length >= n && kernel.schemaHash(list.slice(0, n)) === before.hash;
    const early = now.earlier?.find(entry => entry.hash === before.hash);
    if (!prefix && early === undefined)
      return refuse(
        `The kernel opens an existing file only when its stored hash is a PREFIX of the new list (statements appended at the end) or an \`earlier\` list the worker registers; an edited, reordered or removed statement leaves every existing file damaged, with or without a format bump. Append the new statement to the END of the list, or register the old list as \`earlier\` with a rebuild`,
      );
    if (prefix) {
      if (now.format > before.format + 1)
        return refuse(
          `A step upgrades from ${now.format - 1} only, so a file at format ${before.format} would be \`too_old\``,
        );
      if (now.format > before.format && now.step === '-')
        return refuse(`The format moved but the def has no \`upgrade: { from: ${now.format - 1}, add }\``);
      if (now.format > before.format && now.step === 'none')
        return refuse(
          'A sqlite file has no wipe path: `upgrade: { none }` leaves its files damaged. Use `{ from, add }`',
        );
      const why = kernelRefusal(kernel, now, list.slice(0, n), before.format, undefined);
      if (why !== undefined) return refuse(`The kernel refuses to open the old file with the new list: ${why}`);
      return { covered: now.format > before.format ? `step ${before.format}→${now.format}` : 'tail' };
    }
    // an `earlier` list: a same-format edit the kernel rebuilds at open
    const entry = early as NonNullable<typeof early>;
    if (now.format !== before.format)
      return refuse('An `earlier` list covers an edit at the SAME format; a format bump takes an `upgrade` step');
    if (entry.entry.rebuild.length === 0)
      return refuse(
        'Its `earlier` entry has an empty `rebuild`: the kernel would stamp the new hash over the old CHECK',
      );
    if (!entry.tested)
      return refuse(
        `No test in the worker's package names the old hash ${before.hash}: the rebuild must be run against a file built from that list`,
      );
    const why = kernelRefusal(
      kernel,
      now,
      entry.entry.list,
      before.format,
      now.earlier?.map(e => e.entry),
    );
    if (why !== undefined) return refuse(`The kernel's open of the old file fails: ${why}`);
    return { covered: 'earlier' };
  }
  // a document
  if (now.format <= before.format)
    return refuse(
      `The format did not move, so a file written by the old schema is damaged on its first read. Bump \`format\` and add \`upgrade: { from: ${before.format}, run }\` (or \`{ none: '<why the data is dropped>' }\`)`,
    );
  if (now.format > before.format + 1 && now.step !== 'none')
    return refuse(
      `A step upgrades from ${now.format - 1} only, so a file recorded at format ${before.format} would be \`too_old\`. Bump one format at a time`,
    );
  if (now.step === '-')
    return refuse(
      `The format moved but the def has no \`upgrade\`. Add \`upgrade: { from: ${now.format - 1}, run }\` or \`upgrade: { none: '<why the data is dropped>' }\``,
    );
  return { covered: now.step === 'none' ? 'none' : `step ${now.step.slice(5)}→${now.format}` };
}

export interface Judgement {
  /** Rule 2: a change nothing covers. The writer refuses these. */
  readonly refusals: Finding[];
  /** Rule 1: the record is not what the code says. The writer fixes these. */
  readonly stale: Finding[];
  readonly findings: Finding[];
  /** What the record should hold if every change is covered (the writer's answer). */
  readonly rows: Row[];
}

/**
 * The whole rule. `record` is the committed file; `base` the file on the base branch (`undefined`: it cannot be read, or
 * the base has no record yet, and rule 2 compares nothing).
 */
export function judge(options: {
  readonly stores: readonly Computed[];
  readonly uncovered: readonly Uncovered[];
  readonly problems?: readonly string[];
  readonly record: readonly Row[];
  readonly base?: readonly Row[];
  /** The JSON Schema of each column on the base, by column id. */
  readonly baseJson?: ReadonlyMap<string, unknown>;
  readonly kernel: Kernel;
}): Judgement {
  const { stores, uncovered, record, base, kernel } = options;
  const refusals: Finding[] = [];
  const stale: Finding[] = [];
  const say = (where: string, message: string): void => void stale.push({ check: CHECK, where, message });
  for (const problem of options.problems ?? []) refusals.push({ check: CHECK, where: RECORD, message: problem });
  const recorded = new Map(record.map(row => [row.id, row]));
  const rows: Row[] = [];
  const gapOf = new Map(uncovered.map(gap => [gap.id, gap]));
  for (const now of stores) {
    const row = recorded.get(now.id);
    // What the move from the BASE record to now needs (rule 2). A store the base never recorded is new: nothing to carry.
    const before = base?.find(other => other.id === now.id);
    let covered = 'initial';
    if (before !== undefined) {
      const move = coverage(before, now, kernel, options.baseJson?.get(now.id), stores);
      if ('refusal' in move) refusals.push({ check: CHECK, where: RECORD, message: move.refusal });
      else covered = move.covered;
    } else if (row !== undefined && row.kind !== UNCOVERED) covered = row.covered;
    rows.push({ id: now.id, kind: now.kind, format: now.format, statements: now.statements, hash: now.hash, covered });
    if (row === undefined)
      say(
        RECORD,
        `${now.id} (${now.where}) has no row in ${RECORD} (hash ${short(now.hash)}): run \`bun scripts/validate/store-schemas.ts --write\` and commit it. A new store needs no upgrade step; a changed one does (${POINTER}).`,
      );
    else if (row.kind === UNCOVERED)
      say(
        RECORD,
        `${now.id} was recorded UNCOVERED and can be hashed now (${short(now.hash)}): run \`bun scripts/validate/store-schemas.ts --write\`.`,
      );
    else if (row.hash !== now.hash || row.format !== now.format)
      say(
        RECORD,
        `${now.id} (${now.where}): ${RECORD} holds hash ${short(row.hash)} at format ${row.format}, the code now says ${short(now.hash)} at format ${now.format}. ` +
          `A changed stored schema needs an upgrade step AND this row updated in the same change (${POINTER}); run \`bun scripts/validate/store-schemas.ts --write\` once the step is written.`,
      );
    else if (row.covered !== covered)
      say(RECORD, `${now.id}: the row says "${row.covered}" covered, the change from the base is "${covered}".`);
  }
  for (const gap of uncovered) {
    const row = recorded.get(gap.id);
    const was = base?.find(other => other.id === gap.id);
    if (was !== undefined && was.kind !== UNCOVERED)
      refusals.push({
        check: CHECK,
        where: RECORD,
        message: `${gap.id} (${gap.where}) was hashed on the base (${short(was.hash)}) and is UNCOVERED now (${gap.why}): a change to its schema would go unseen. Fix what made it unreadable (${POINTER}).`,
      });
    rows.push({ id: gap.id, kind: UNCOVERED, format: 0, statements: 0, hash: '-', covered: gap.why });
    if (row === undefined)
      say(
        RECORD,
        `${gap.id} (${gap.where}) is a NEW store the gate cannot hash (${gap.why}): give its def a zod \`schema\` (or export it), or record the gap on purpose with \`bun scripts/validate/store-schemas.ts --write\`. ${POINTER} lists the gaps.`,
      );
    else if (row.kind !== UNCOVERED)
      say(
        RECORD,
        `${gap.id} (${gap.where}) was hashed (${short(row.hash)}) and is UNCOVERED now (${gap.why}): a change to its schema would go unseen.`,
      );
    else if (row.covered !== gap.why)
      say(RECORD, `${gap.id}: the recorded reason is "${row.covered}", it is now "${gap.why}": run --write.`);
  }
  const known = new Set([...stores.map(store => store.id), ...gapOf.keys()]);
  for (const row of record) {
    if ((row.kind === DELETED || row.kind === UNCOVERED) && row.covered.trim() === '')
      say(RECORD, `${row.id}: a \`${row.kind}\` row carries its reason in the last column, and it is empty.`);
    if (row.kind === DELETED) {
      if (known.has(row.id))
        say(RECORD, `${row.id} is recorded as deleted but a def declares it: remove the deleted row.`);
      else rows.push(row);
    } else if (!known.has(row.id))
      say(
        RECORD,
        `${row.id} is recorded but no def declares it any more: its files stay on the owner's disk. If the store was really deleted, record it: \`bun scripts/validate/store-schemas.ts --write --deleted '${row.id}=<why>'\`.`,
      );
  }
  // A store the base recorded that no def declares now is NOT a deletion until a row says so: a def turned into a cache
  // (the opener then WIPES the file), a changed path or a def the scan can no longer name would otherwise leave quietly.
  if (base !== undefined)
    for (const row of base) {
      if (row.kind === DELETED) continue;
      if (known.has(row.id)) {
        if (!recorded.has(row.id))
          say(RECORD, `${row.id}: its row was removed from ${RECORD} while the store is still declared.`);
      } else if (recorded.get(row.id)?.kind !== DELETED)
        refusals.push({
          check: CHECK,
          where: RECORD,
          message: `${row.id} was a stored file on the base and no def declares it now (it became a cache or an opaque file, its path or package moved, or its def can no longer be read by the scan). Its files stay on the owner's disk and a \`sqlite-cache\` is WIPED on a format change. If it was really deleted, record that with a reason: \`bun scripts/validate/store-schemas.ts --write --deleted '${row.id}=<why>'\` (see ${POINTER}).`,
        });
    }
  return { refusals, stale, findings: [...refusals, ...stale], rows };
}

// ─── the world ────────────────────────────────────────────────────────────────────────────────────────────────────

const git = (root: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
};

/**
 * The base branch's record. `rows` is absent when the base holds none yet (the change that introduces the file); `unreadable`
 * is set when the base ref itself is not in this checkout. The merge-base is preferred (a branch that is behind must not
 * be blamed for the base's newer rows); a shallow clone has no merge-base, so the ref's own tip is used then: in CI the ref is
 * the pull request's base commit (`scripts/ci/check-base.sh`), which IS the tip a change is compared with.
 */
export function baseRecord(
  root: string,
  ref: string,
): { rows?: Row[]; unreadable?: true; json?: Map<string, unknown> } {
  if (git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === undefined) return { unreadable: true };
  const mergeBase = git(root, ['merge-base', 'HEAD', ref])?.trim();
  const at = mergeBase === undefined || mergeBase === '' ? ref : mergeBase;
  const text = git(root, ['show', `${at}:${RECORD}`]);
  if (text === undefined) return {};
  const rows = parseRecord(text);
  // The JSON Schema of each column on the base: a column's change is judged by comparing it with the new one.
  const json = new Map<string, unknown>();
  for (const row of rows) {
    if (row.kind !== 'column') continue;
    const file = git(root, ['show', `${at}:${columnFile(row.id)}`]);
    if (file !== undefined) json.set(row.id, JSON.parse(file) as unknown);
  }
  return { rows, json };
}

/** Rule 1 for a column's schema file: the committed file must be the one the code makes (`--write` writes it). */
export function columnFileFindings(
  files: ReadonlyMap<string, string>,
  read: (path: string) => string | undefined,
): Finding[] {
  const found: Finding[] = [];
  for (const [id, text] of files) {
    const have = read(columnFile(id));
    if (have !== text)
      found.push({
        check: CHECK,
        where: columnFile(id),
        message: `${id}: its schema file is ${have === undefined ? 'missing' : 'not what the code makes'}: run \`bun scripts/validate/store-schemas.ts --write\` and commit it (${POINTER}).`,
      });
  }
  return found;
}

/**
 * Sqlite files the daemon does not declare with `defineState` (the Tail host's own folder, linked computers only): there
 * is no `format` to bump, so the only covered change is an APPENDED statement (the host opens them with
 * `creates-and-columns`).
 */
const EXTRA: readonly { readonly id: string; readonly file: string; readonly name: string }[] = [
  { id: 'tail-log:tails.sqlite', file: 'packages/core/ferrets/daemon/lib/tail-log/schema.ts', name: 'TAIL_LOG_SCHEMA' },
  {
    id: 'launch-ledger:launches.sqlite',
    file: 'packages/core/ferrets/tail/adapters/launch-ledger.ts',
    name: 'LAUNCH_SCHEMA',
  },
];

/**
 * Documents the KERNEL keeps under `state/kernel/` that no plugin declares with `defineState`: the file, the schema its reader
 * takes the file by (an export next to the reader), and the `format` inside. Each is hashed like a declared document.
 */
const KERNEL_DOCUMENTS: readonly {
  readonly id: string;
  readonly file: string;
  readonly name: string;
  readonly format: number;
}[] = [
  {
    id: 'kernel:plugins-accepted.json',
    file: 'packages/core/kernel/host/accepted-plugins.ts',
    name: 'PluginsAcceptedSchema',
    format: 1,
  },
  {
    id: 'kernel:fence-departed.json',
    file: 'packages/core/kernel/host/fence-departed.ts',
    name: 'DepartedCheckpointSchema',
    format: 1,
  },
];

export interface Loaded {
  readonly stores: Computed[];
  readonly uncovered: Uncovered[];
  readonly problems: string[];
  readonly kernel: Kernel;
  /** The text of each column's schema file, by column id. */
  readonly columnFiles: ReadonlyMap<string, string>;
}

const idOf = (pkg: { id?: string; rel: string }): string => pkg.id ?? pkg.rel.split('/').pop() ?? pkg.rel;

function testFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...testFiles(path));
    else if (/\.test\.tsx?$/u.test(entry.name)) found.push(path);
  }
  return found;
}

/** The text of `defineState({ … })` calls in a source: each one's name and path, read as written. */
export function namedIn(
  source: string,
): { name: string | undefined; path: string | undefined; store: string | undefined }[] {
  const found: { name: string | undefined; path: string | undefined; store: string | undefined }[] = [];
  const constant = (word: string): string | undefined =>
    new RegExp(`\\bconst\\s+${word}\\s*=\\s*['"]([^'"]+)['"]`, 'u').exec(source)?.[1];
  const read = (body: string, key: string): string | undefined => {
    const literal = new RegExp(`\\b${key}:\\s*['"]([^'"]+)['"]`, 'u').exec(body)?.[1];
    if (literal !== undefined) return literal;
    const word = new RegExp(`\\b${key}:\\s*([A-Za-z_][\\w]*)\\s*[,}]`, 'u').exec(body)?.[1];
    return word === undefined ? undefined : constant(word);
  };
  // Every call form: `defineState({`, `defineState<Shape>({` and `defineState(spec)` (the last, whose argument is not a literal
  // object, has nothing to read: it is named a gap). Comments that start a line are cut first so prose that quotes a call is not one (a `/*` inside a path string is not a comment).
  const code = source
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gmu, match => match.replace(/[^\n]/gu, ' '))
    .replace(/^\s*\/\/.*$/gmu, '');
  const starts = [...code.matchAll(/(?<!function\s+)\bdefineState\s*(?:<[^()]*?>)?\s*\(\s*(\{)?/gu)];
  for (const [at, match] of starts.entries()) {
    if (match[1] === undefined) {
      found.push({ name: undefined, path: undefined, store: undefined });
      continue;
    }
    const from = (match.index ?? 0) + match[0].length;
    // A call's text ends where the next call begins: a later def's literal name is never this one's.
    const to = Math.min(from + 700, starts[at + 1]?.index ?? Number.POSITIVE_INFINITY);
    const body = code.slice(from, to);
    found.push({ name: read(body, 'name'), path: read(body, 'path'), store: read(body, 'store') });
  }
  return found;
}

/** Imports the contract modules and the worker modules of every core and plugin package, and computes every hash. */
export async function load(root: string): Promise<Loaded> {
  const ws = loadWorkspace(root);
  const ops = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as Kernel;
  const serve = (await import(join(root, 'packages/core/kernel/worker-db/serve.ts'))) as {
    takeServed: (run: () => void) => {
      def: StateDef;
      schema?: readonly string[];
      earlier?: readonly EarlierEntry[];
    };
  };
  const kernel: Kernel = {
    schemaHash: ops.schemaHash,
    installSchema: ops.installSchema,
    openSchema: ops.openSchema,
    tailPending: ops.tailPending,
    runTailStep: ops.runTailStep,
  };
  const declared: Declared[] = [];
  const gaps: Uncovered[] = [];
  const served = new Map<string, Served>();
  const packages = ws.packages.filter(pkg => pkg.kind === 'core' || pkg.kind === 'plugin');
  for (const pkg of packages)
    for (const file of sourceFiles(pkg, { tests: false })) {
      const source = readFileSync(file, 'utf8');
      const where = posix(relative(root, file));
      if (/\bdefineState\s*[<(]/u.test(source)) {
        const named = namedIn(source);
        const own = new Set(named.flatMap(entry => (entry.name === undefined ? [] : [entry.name])));
        // A call the text cannot name (a computed or imported name) is a gap, never a store the check forgets.
        named.forEach((entry, at) => {
          // a factory of cache, secret or opaque files holds nothing an upgrade could keep: no row, no gap
          if (entry.name === undefined && !['sqlite-cache', 'secret', 'opaque'].includes(entry.store ?? ''))
            gaps.push({
              id: `${idOf(pkg)}:unnamed@${where}#${at + 1}`,
              where,
              why: 'a defineState whose name the scan cannot read as a literal or a same-file constant',
            });
        });
        let module: Record<string, unknown>;
        try {
          module = (await import(file)) as Record<string, unknown>;
        } catch (error) {
          for (const entry of named)
            gaps.push({
              id: `${idOf(pkg)}:${entry.path ?? entry.name ?? 'unnamed'}`,
              where,
              why: `its module does not import here (${(error as Error).message})`,
            });
          continue;
        }
        const found = new Set<StateDef>();
        for (const value of Object.values(module))
          for (const def of defsIn(value)) if (own.has(def.name)) found.add(def);
        for (const def of found) declared.push({ def, where, pkg: idOf(pkg) });
        for (const entry of named)
          if (entry.name !== undefined && ![...found].some(def => def.name === entry.name))
            gaps.push({
              id: `${idOf(pkg)}:${entry.path ?? entry.name}`,
              where,
              why: 'a def the module does not export, so it cannot be hashed',
            });
      }
      if (/\bserveWorkerDb\(\{/u.test(source) && !where.endsWith('worker-db/serve.ts')) {
        try {
          const taken = serve.takeServed(() => {
            // `require` runs the module's top level synchronously, where its one `serveWorkerDb` call is answered.
            // A second `load` in one process (a test, the writer after the check) must find the module again: forget it first.
            // biome-ignore lint/style/noCommonJs: the kernel's own take-served seam is synchronous by design.
            delete require.cache[require.resolve(file)];
            // biome-ignore lint/style/noCommonJs: the kernel's own take-served seam is synchronous by design.
            require(file);
          });
          served.set(`${taken.def.name}:${taken.def.path}`, {
            schema: taken.schema ?? [],
            ...(taken.earlier === undefined ? {} : { earlier: taken.earlier }),
            where,
            pkg: pkg.rel,
          });
        } catch (error) {
          gaps.push({
            id: `${idOf(pkg)}:${where}`,
            where,
            why: `its worker module could not be read (${(error as Error).message})`,
          });
        }
      }
    }
  // The line schemas of jsonl files whose defs carry none.
  const external = new Map<string, z.ZodType>();
  const unnamed = new Map<string, string>();
  for (const [id, entry] of Object.entries(LINE_SCHEMAS)) {
    try {
      const schema = schemaOf((await import(join(root, entry.file))) as Record<string, unknown>, entry);
      if (schema === undefined) unnamed.set(id, `its named schema ${entry.name} is not exported by ${entry.file}`);
      else external.set(id, schema);
    } catch (error) {
      unnamed.set(
        id,
        `its named schema ${entry.name} (${entry.file}) does not import here (${(error as Error).message})`,
      );
    }
  }
  const testTexts = new Map<string, string>();
  const tested = (pkgRel: string, hash: string): boolean => {
    let text = testTexts.get(pkgRel);
    if (text === undefined) {
      text = testFiles(join(root, pkgRel, 'tests'))
        .map(path => readFileSync(path, 'utf8'))
        .join('\n');
      testTexts.set(pkgRel, text);
    }
    return text.includes(hash);
  };
  const computed = compute(declared, served, kernel, { gaps, external, unnamed, tested });
  for (const extra of EXTRA) {
    try {
      const list = ((await import(join(root, extra.file))) as Record<string, readonly string[]>)[extra.name] ?? [];
      computed.stores.push({
        id: extra.id,
        kind: 'sqlite',
        format: 0,
        statements: list.length,
        hash: kernel.schemaHash(list),
        step: '-',
        list,
        plugin: list,
        appends: 'creates-and-columns',
        where: extra.file,
      });
    } catch (error) {
      computed.uncovered.push({
        id: extra.id,
        where: extra.file,
        why: `not importable here (${(error as Error).message})`,
      });
    }
  }
  for (const document of KERNEL_DOCUMENTS) {
    try {
      const schema = ((await import(join(root, document.file))) as Record<string, z.ZodType | undefined>)[
        document.name
      ];
      if (schema === undefined) throw new Error(`${document.name} is not exported`);
      computed.stores.push({
        id: document.id,
        kind: 'json',
        format: document.format,
        statements: 0,
        hash: documentHash(schema),
        step: '-',
        where: document.file,
      });
    } catch (error) {
      computed.uncovered.push({
        id: document.id,
        where: document.file,
        why: `its schema cannot be taken here (${(error as Error).message})`,
      });
    }
  }
  // The JSON columns of the sqlite stores: the schema of each document, from the program's own exports.
  const loadModule: Load = async file => (await import(join(root, file))) as Record<string, unknown>;
  const columnFiles = new Map<string, string>();
  for (const spec of COLUMNS) {
    const id = columnId(spec);
    const store = computed.stores.find(other => other.id === spec.store && other.kind === 'sqlite');
    if (store === undefined) {
      computed.uncovered.push({
        id,
        where: spec.store,
        why: `its store ${spec.store} is not a hashed sqlite file here`,
      });
      continue;
    }
    if (spec.build === undefined) {
      computed.uncovered.push({ id, where: store.where, why: spec.gap ?? 'no schema' });
      continue;
    }
    try {
      const json = jsonSchemaOf(await spec.build(loadModule));
      columnFiles.set(id, schemaFileText(json));
      computed.stores.push({
        id,
        kind: 'column',
        format: store.format,
        statements: 0,
        hash: createHash('sha256').update(canonical(json), 'utf8').digest('hex'),
        step: '-',
        where: `${store.where}: ${spec.table}.${spec.column}`,
        json,
        cast: spec.read === 'cast',
        store: spec.store,
      });
    } catch (error) {
      computed.uncovered.push({
        id,
        where: store.where,
        why: `its schema could not be put together (${(error as Error).message})`,
      });
    }
  }
  computed.stores.sort((a, b) => a.id.localeCompare(b.id));
  computed.uncovered.sort((a, b) => a.id.localeCompare(b.id));
  return { ...computed, kernel, columnFiles };
}

/** The sentence for a store this check cannot hash. */
export const uncoveredLine = (gap: Uncovered): string => `UNCOVERED ${gap.id} (${gap.where}): ${gap.why}`;

export const check: Check = {
  name: CHECK,
  summary:
    'a stored-schema change (sqlite list, document schema) needs an upgrade step and an updated config/store-schemas.tsv',
  async run(ctx) {
    const loaded = await load(ctx.root);
    const path = join(ctx.root, RECORD);
    const record = existsSync(path) ? parseRecord(readFileSync(path, 'utf8')) : [];
    const ref = ctx.base ?? 'origin/rebuild/5.0-after';
    const base = baseRecord(ctx.root, ref);
    const { findings } = judge({
      ...loaded,
      record,
      ...(base.rows === undefined ? {} : { base: base.rows }),
      ...(base.json === undefined ? {} : { baseJson: base.json }),
    });
    findings.push(
      ...columnFileFindings(loaded.columnFiles, path => {
        const file = join(ctx.root, path);
        return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
      }),
    );
    // Locally a checkout without the base compares nothing (as `upgrade-fixture` does); in CI a base that cannot be read
    // would turn rule 2 off for every change, so it fails the job instead.
    if (base.unreadable === true && process.env.GITHUB_ACTIONS === 'true')
      findings.push({
        check: CHECK,
        where: RECORD,
        message: `the base ${ref} is not in this checkout, so no change can be compared with the base record: fetch it (scripts/ci/check-base.sh sets FY_CHECK_BASE).`,
      });
    return findings;
  },
};

async function main(argv: readonly string[]): Promise<never> {
  const write = argv.includes('--write');
  const list = argv.includes('--list');
  const deleted = argv.flatMap((arg, at) => (argv[at - 1] === '--deleted' ? [arg] : []));
  const rest = argv.filter(
    (arg, at) => arg !== '--write' && arg !== '--list' && arg !== '--deleted' && argv[at - 1] !== '--deleted',
  );
  if (!write && !list) return runMain(check, rest);
  const root = rest.includes('--root')
    ? (rest[rest.indexOf('--root') + 1] as string)
    : join(import.meta.dir, '..', '..');
  const loaded = await load(root);
  const path = join(root, RECORD);
  const record = existsSync(path) ? parseRecord(readFileSync(path, 'utf8')) : [];
  const baseRead = baseRecord(root, process.env.FY_CHECK_BASE ?? 'origin/rebuild/5.0-after');
  const base = baseRead.rows;
  if (list) {
    for (const store of loaded.stores)
      console.log(`${store.id}\t${store.kind}\tformat ${store.format}\t${short(store.hash)}`);
    for (const gap of loaded.uncovered) console.log(uncoveredLine(gap));
    process.exit(0);
  }
  // With no base record yet (the change that introduces the file) the committed record is what the change starts from.
  const marked: Row[] = deleted.map(entry => {
    const at = entry.indexOf('=');
    const reason = at < 0 ? '' : entry.slice(at + 1).trim();
    if (reason === '') throw new Error(`--deleted takes <id>=<reason>, and the reason is not empty: "${entry}"`);
    const id = entry.slice(0, at);
    if (![...(base ?? []), ...record].some(row => row.id === id))
      throw new Error(
        `--deleted names "${id}", which neither the base nor the record has a row for: check the id (see --list)`,
      );
    return { id: entry.slice(0, at), kind: DELETED, format: 0, statements: 0, hash: '-', covered: reason };
  });
  const withDeleted = [...record.filter(row => !marked.some(other => other.id === row.id)), ...marked];
  const { refusals, rows } = judge({
    ...loaded,
    record: withDeleted,
    base: base ?? record,
    ...(baseRead.json === undefined ? {} : { baseJson: baseRead.json }),
  });
  // The writer refuses a change the check would refuse (rule 2); a stale or missing row is what it is here to write.
  if (refusals.length > 0) {
    for (const finding of refusals) console.error(`❌ ${finding.check} · ${finding.where}: ${finding.message}`);
    process.exit(1);
  }
  writeFileSync(path, renderRecord(rows));
  mkdirSync(join(root, 'config/stored-columns'), { recursive: true });
  for (const [id, text] of loaded.columnFiles) writeFileSync(join(root, columnFile(id)), text);
  console.log(`wrote ${rows.length} rows to ${RECORD} (${loaded.uncovered.length} UNCOVERED, see --list)`);
  process.exit(0);
}

if (import.meta.main) await main(process.argv.slice(2));
