/**
 * `store-schemas` (`docs/upgrade-step.md`, "The schema record"): a stored-schema change needs an upgrade step, and this
 * check is what says so BEFORE an owner's file is called damaged.
 *
 * Every declared stored file that can be hashed has one row in `config/store-schemas.tsv`: its id, its `format`, a hash of
 * its schema as the code defines it, and how the last change was covered. The hash is computed, never read from a doc:
 *
 * - a `sqlite` store: the kernel's own `schemaHash` (`worker-db/ops.ts`, the one that is stored in the file's `meta` and
 *   compared on open: a file whose stored hash is not a prefix of this one is `StoreDamagedError`) over the list its worker
 *   serves with, plus the `add` of its step. The worker modules are read through the kernel's own `takeServed`, so the
 *   list is the one the worker really opens with, CHECKs built from contract lists included;
 * - a `json` / `jsonl` store with a zod schema: sha-256 of the canonical JSON Schema of that schema (the reader's INPUT
 *   side, so `.strict()`, enum and literal unions, defaults and `format` fields are all in it). There is no kernel hash for
 *   these: a document is checked by its schema on read, so the schema itself is what is hashed.
 *
 * Findings (way forward only: old data read by new code):
 *
 * 1. The record must equal the code (a stale or missing row names the store, the old and the new hash).
 * 2. Against the base branch's record, a store whose hash changed must be covered:
 *    - a `sqlite` list that only APPENDED statements (the recorded list is a prefix of the new one, same format) is the
 *      kernel's tail: built once, in the worker, after open. Covered, `tail`;
 *    - an edited statement whose OLD list the worker registers as `earlier` (it rebuilds such a file at open). Covered,
 *      `earlier`;
 *    - anything else (an edited, reordered or removed statement; any change to a document schema) needs a `format` bump
 *      and the def's `upgrade` (`{ from, run | add }`, or `{ none: '<reason>' }`). Covered, `step`/`none`.
 *    There is no other escape hatch: nothing is "compatible by itself".
 * 3. A store the code declares that cannot be hashed (not exported, not importable, no schema, no worker) is printed as
 *    `UNCOVERED` by `--list` and counted in the findings only when it is NEW (a stated gap, never silence).
 *
 * `bun scripts/validate/store-schemas.ts --write` rewrites the record, and refuses a change rule 2 would refuse.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import { loadWorkspace, sourceFiles } from '../gen/lib/workspace.ts';

const CHECK = 'store-schemas';
export const RECORD = 'config/store-schemas.tsv';
const POINTER = 'docs/upgrade-step.md';
const HEADER = ['id', 'kind', 'format', 'statements', 'hash', 'covered'] as const;

/** One store as the code defines it today. */
export interface Computed {
  /** `<name>:<path>`: a def's name and its file path. */
  readonly id: string;
  readonly kind: 'sqlite' | 'json' | 'jsonl';
  readonly format: number;
  /** Statements in the effective sqlite list (plugin list + step `add`); `0` for a document. */
  readonly statements: number;
  readonly hash: string;
  /** How a change of THIS def's schema is covered: `step <from>` / `none` / `-` (no upgrade written). */
  readonly step: string;
  /** The effective sqlite list, so an append can be told from an edit. Absent for a document. */
  readonly list?: readonly string[];
  /** `schemaHash` of every `earlier` list the worker registers (a file built from one is rebuilt at open). */
  readonly earlier?: readonly string[];
  /** Where it is declared, for a sentence. */
  readonly where: string;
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
  readonly kind: string;
  readonly format: number;
  readonly statements: number;
  readonly hash: string;
  /** `initial` | `tail` | `step <from>→<format>` | `none`. */
  readonly covered: string;
}

// ─── hashes ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** JSON with every object's keys sorted, so a re-ordered literal hashes the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** The hash of a stored document's reader: sha-256 of the canonical JSON Schema of what the file may hold. */
export function documentHash(schema: z.ZodType): string {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' });
  return createHash('sha256').update(canonical(json), 'utf8').digest('hex');
}

// ─── reading the code ─────────────────────────────────────────────────────────────────────────────────────────────

/** What this check needs of a `defineState` value (a frozen object the contract made). */
interface StateDef {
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

/** The sqlite stores' lists as each worker serves them, keyed by the def's id. */
export interface Served {
  readonly schema: readonly string[];
  /** The worker's `earlier` option: plugin lists an earlier release built files with, and how they are rebuilt. */
  readonly earlier?: readonly { readonly list: readonly string[] }[];
  readonly where: string;
}

export interface Declared {
  readonly def: StateDef;
  readonly where: string;
}

/** The pure part: what the code declares + what each worker serves → computed stores and the gaps. */
export function compute(
  declared: readonly Declared[],
  served: ReadonlyMap<string, Served>,
  schemaHash: (plugin: readonly string[]) => string,
  gaps: readonly Uncovered[] = [],
): { readonly stores: Computed[]; readonly uncovered: Uncovered[] } {
  const stores: Computed[] = [];
  const uncovered: Uncovered[] = [...gaps];
  for (const { def, where } of declared) {
    const id = `${def.name}:${def.path}`;
    const step = def.upgrade === undefined ? '-' : def.upgrade.none !== undefined ? 'none' : `step ${def.upgrade.from}`;
    if (def.store === 'sqlite') {
      const worker = served.get(id);
      if (worker === undefined) {
        uncovered.push({ id, where, why: 'a sqlite file no worker module serves (not opened through serveWorkerDb)' });
        continue;
      }
      const list = [...worker.schema, ...(def.upgrade?.add ?? [])];
      stores.push({
        id,
        kind: 'sqlite',
        format: def.format,
        statements: list.length,
        hash: schemaHash(list),
        step,
        list,
        ...(worker.earlier === undefined || worker.earlier.length === 0
          ? {}
          : { earlier: worker.earlier.map(entry => schemaHash([...entry.list, ...(def.upgrade?.add ?? [])])) }),
        where,
      });
    } else if (def.store === 'json' || def.store === 'jsonl') {
      if (def.schema === undefined) {
        uncovered.push({ id, where, why: `a ${def.store} file with no zod schema on its def` });
        continue;
      }
      try {
        stores.push({
          id,
          kind: def.store,
          format: def.format,
          statements: 0,
          hash: documentHash(def.schema),
          step,
          where,
        });
      } catch (error) {
        uncovered.push({ id, where, why: `its schema has no JSON Schema form (${(error as Error).message})` });
      }
    }
    // sqlite-cache (dropped and rebuilt), secret and opaque (no format) hold nothing an upgrade could carry.
  }
  return { stores: stores.sort((a, b) => a.id.localeCompare(b.id)), uncovered };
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
    '# One row per stored file whose schema this repo can hash. Owned by scripts/validate/store-schemas.ts: do not edit by hand,',
    `# run \`bun scripts/validate/store-schemas.ts --write\` after a schema change. Read ${POINTER} first.`,
    '# covered: initial | tail (appended CREATEs, the kernel builds them) | step <from>→<format> | none (upgrade: { none }).',
    HEADER.join('\t'),
  ];
  return `${[...head, ...[...rows].sort((a, b) => a.id.localeCompare(b.id)).map(row => [row.id, row.kind, row.format, row.statements, row.hash, row.covered].join('\t'))].join('\n')}\n`;
}

const short = (hash: string): string => hash.slice(0, 12);

/**
 * How the move from `before` (a recorded row) to the code now is covered, or the sentence that says it is not.
 * `schemaHash` answers the kernel's hash of a prefix of a sqlite list.
 */
export function coverage(
  before: Row,
  now: Computed,
  schemaHash: (plugin: readonly string[]) => string,
): { readonly covered: string } | { readonly refusal: string } {
  if (before.hash === now.hash) return { covered: before.covered };
  const where = `${now.id} (${now.where})`;
  const sayings = `${where}: the stored schema changed (${short(before.hash)} → ${short(now.hash)}, format ${before.format} → ${now.format})`;
  if (
    now.kind === 'sqlite' &&
    now.format === before.format &&
    now.list !== undefined &&
    before.statements > 0 &&
    now.list.length > before.statements &&
    schemaHash(now.list.slice(0, before.statements)) === before.hash
  )
    return { covered: 'tail' };
  if (now.format === before.format && now.earlier?.includes(before.hash) === true) return { covered: 'earlier' };
  if (now.format === 0)
    return {
      refusal: `${sayings}. This file has no \`format\` to bump, so only APPENDING statements to the end of its list is covered; an edited, reordered or removed one leaves every existing file damaged (see ${POINTER}).`,
    };
  if (now.format <= before.format)
    return {
      refusal: `${sayings} and the format did not move. A file written by the old schema is damaged on its first read. ${
        now.kind === 'sqlite'
          ? `Append the new statement to the END of the list instead (never edit, reorder or remove one), or register the old list as \`earlier\` in serveWorkerDb, or bump \`format\` with \`upgrade: { from: ${before.format}, add }\``
          : `Bump \`format\` and add \`upgrade: { from: ${before.format}, run }\` (or \`{ none: '<why the data is dropped>' }\`)`
      } (see ${POINTER}).`,
    };
  if (now.format > before.format + 1 && now.step !== 'none')
    return {
      refusal: `${sayings}: a step upgrades from ${now.format - 1} only, so a file recorded at format ${before.format} would be \`too_old\`. Bump one format at a time (see ${POINTER}).`,
    };
  if (now.step === '-')
    return {
      refusal: `${sayings}: the format moved but the def has no \`upgrade\`. Add \`upgrade: { from: ${now.format - 1}, … }\` or \`upgrade: { none: '<why the data is dropped>' }\` (see ${POINTER}).`,
    };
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
  readonly record: readonly Row[];
  readonly base?: readonly Row[];
  readonly schemaHash: (plugin: readonly string[]) => string;
}): Judgement {
  const { stores, uncovered, record, base, schemaHash } = options;
  const refusals: Finding[] = [];
  const stale: Finding[] = [];
  const say = (where: string, message: string): void => void stale.push({ check: CHECK, where, message });
  const recorded = new Map(record.map(row => [row.id, row]));
  const rows: Row[] = [];
  for (const now of stores) {
    const row = recorded.get(now.id);
    // What the move from the BASE record to now needs (rule 2). A store the base never recorded is new: nothing to carry.
    const before = base?.find(other => other.id === now.id);
    let covered = 'initial';
    if (before !== undefined) {
      const move = coverage(before, now, schemaHash);
      if ('refusal' in move) refusals.push({ check: CHECK, where: RECORD, message: move.refusal });
      else covered = move.covered;
    } else if (row !== undefined) covered = row.covered;
    const wanted: Row = {
      id: now.id,
      kind: now.kind,
      format: now.format,
      statements: now.statements,
      hash: now.hash,
      covered,
    };
    rows.push(wanted);
    if (row === undefined)
      say(
        RECORD,
        `${now.id} (${now.where}) has no row in ${RECORD} (hash ${short(now.hash)}): run \`bun scripts/validate/store-schemas.ts --write\` and commit it. A new store needs no upgrade step; a changed one does (${POINTER}).`,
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
  const known = new Set(stores.map(store => store.id));
  const gaps = new Set(uncovered.map(gap => gap.id));
  for (const row of record)
    if (!known.has(row.id) && !gaps.has(row.id))
      say(
        RECORD,
        `${row.id} is recorded but no def declares it any more: remove its row (its files stay on the owner's disk, so only do it for a store that was really deleted).`,
      );
  // A row the base recorded that this change drops while the def is still in the code is a hole, not a deletion.
  if (base !== undefined)
    for (const row of base)
      if (!recorded.has(row.id) && known.has(row.id))
        say(RECORD, `${row.id}: its row was removed from ${RECORD} while the store is still declared.`);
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
export function baseRecord(root: string, ref: string): { rows?: Row[]; unreadable?: true } {
  if (git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === undefined) return { unreadable: true };
  const mergeBase = git(root, ['merge-base', 'HEAD', ref])?.trim();
  const at = mergeBase === undefined || mergeBase === '' ? ref : mergeBase;
  const text = git(root, ['show', `${at}:${RECORD}`]);
  return text === undefined ? {} : { rows: parseRecord(text) };
}

/**
 * Sqlite files the daemon does not declare with `defineState` (the Tail host's own folder, linked computers only): there
 * is no `format` to bump, so the only covered change is an APPENDED statement.
 */
const EXTRA: readonly { readonly id: string; readonly file: string; readonly name: string }[] = [
  { id: 'tail-log:tails.sqlite', file: 'packages/core/ferrets/daemon/lib/tail-log/schema.ts', name: 'TAIL_LOG_SCHEMA' },
  {
    id: 'launch-ledger:launches.sqlite',
    file: 'packages/core/ferrets/tail/adapters/launch-ledger.ts',
    name: 'LAUNCH_SCHEMA',
  },
];

export interface Loaded {
  readonly stores: Computed[];
  readonly uncovered: Uncovered[];
  readonly schemaHash: (plugin: readonly string[]) => string;
}

/** Imports the contract modules and the worker modules of every core and plugin package, and computes every hash. */
export async function load(root: string, packageId?: string): Promise<Loaded> {
  const ws = loadWorkspace(root);
  const ops = (await import(join(root, 'packages/core/kernel/worker-db/ops.ts'))) as {
    schemaHash: (plugin: readonly string[]) => string;
  };
  const serve = (await import(join(root, 'packages/core/kernel/worker-db/serve.ts'))) as {
    takeServed: (run: () => void) => {
      def: StateDef;
      schema?: readonly string[];
      earlier?: readonly { readonly list: readonly string[] }[];
    };
  };
  const declared: Declared[] = [];
  const gaps: Uncovered[] = [];
  const served = new Map<string, Served>();
  const seen = new Set<string>();
  const packages = ws.packages
    .filter(pkg => pkg.kind === 'core' || pkg.kind === 'plugin')
    .filter(pkg => packageId === undefined || pkg.id === packageId);
  for (const pkg of packages)
    for (const file of sourceFiles(pkg, { tests: false })) {
      const source = readFileSync(file, 'utf8');
      const where = posix(relative(root, file));
      if (source.includes('defineState(')) {
        const named = [...source.matchAll(/defineState\(\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/gu)].map(match => match[1]);
        let module: Record<string, unknown>;
        try {
          module = (await import(file)) as Record<string, unknown>;
        } catch (error) {
          for (const name of named)
            gaps.push({ id: `${name}`, where, why: `its module does not import here (${(error as Error).message})` });
          continue;
        }
        const found = new Set<string>();
        for (const value of Object.values(module))
          for (const def of defsIn(value)) {
            found.add(def.name);
            if (seen.has(`${def.name}:${def.path}`)) continue;
            seen.add(`${def.name}:${def.path}`);
            declared.push({ def, where });
          }
        for (const name of named)
          if (name !== undefined && !found.has(name))
            gaps.push({ id: name, where, why: 'a def the module does not export, so it cannot be hashed' });
      }
      if (/\bserveWorkerDb\(\{/u.test(source) && !where.endsWith('worker-db/serve.ts')) {
        try {
          const taken = serve.takeServed(() => {
            // `require` runs the module's top level synchronously, where its one `serveWorkerDb` call is answered.
            // biome-ignore lint/style/noCommonJs: the kernel's own take-served seam is synchronous by design.
            require(file);
          });
          served.set(`${taken.def.name}:${taken.def.path}`, {
            schema: taken.schema ?? [],
            ...(taken.earlier === undefined ? {} : { earlier: taken.earlier }),
            where,
          });
        } catch (error) {
          gaps.push({ id: where, where, why: `its worker module could not be read (${(error as Error).message})` });
        }
      }
    }
  const computed = compute(declared, served, ops.schemaHash, gaps);
  if (packageId === undefined)
    for (const extra of EXTRA) {
      try {
        const list = ((await import(join(root, extra.file))) as Record<string, readonly string[]>)[extra.name] ?? [];
        computed.stores.push({
          id: extra.id,
          kind: 'sqlite',
          format: 0,
          statements: list.length,
          hash: ops.schemaHash(list),
          step: '-',
          list,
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
  computed.stores.sort((a, b) => a.id.localeCompare(b.id));
  return { ...computed, schemaHash: ops.schemaHash };
}

/** The sentence for a store this check cannot hash. */
export const uncoveredLine = (gap: Uncovered): string => `UNCOVERED ${gap.id} (${gap.where}): ${gap.why}`;

export const check: Check = {
  name: CHECK,
  summary:
    'a stored-schema change (sqlite list, document schema) needs an upgrade step and an updated config/store-schemas.tsv',
  async run(ctx) {
    const loaded = await load(ctx.root, ctx.packageId);
    const path = join(ctx.root, RECORD);
    const record = existsSync(path) ? parseRecord(readFileSync(path, 'utf8')) : [];
    const ref = ctx.base ?? 'origin/rebuild/5.0-after';
    const base = baseRecord(ctx.root, ref);
    const { findings } = judge({ ...loaded, record, ...(base.rows === undefined ? {} : { base: base.rows }) });
    // Locally a checkout without the base compares nothing (as `upgrade-fixture` does); in CI a base that cannot be read
    // would turn rule 2 off for every change, so it fails the job instead.
    if (base.unreadable === true && process.env.GITHUB_ACTIONS === 'true')
      findings.push({
        check: CHECK,
        where: RECORD,
        message: `the base ${ref} is not in this checkout, so no change can be compared with the base record: fetch it (scripts/ci/check-base.sh sets FY_CHECK_BASE).`,
      });
    // `--package` reads one package, so a row of another one is not "gone".
    return ctx.packageId === undefined
      ? findings
      : findings.filter(finding => !finding.message.includes('no def declares it'));
  },
};

async function main(argv: readonly string[]): Promise<never> {
  const write = argv.includes('--write');
  const list = argv.includes('--list');
  const rest = argv.filter(arg => arg !== '--write' && arg !== '--list');
  if (!write && !list) return runMain(check, rest);
  const root = rest.includes('--root')
    ? (rest[rest.indexOf('--root') + 1] as string)
    : join(import.meta.dir, '..', '..');
  const loaded = await load(root);
  const path = join(root, RECORD);
  const record = existsSync(path) ? parseRecord(readFileSync(path, 'utf8')) : [];
  const base = baseRecord(root, 'origin/rebuild/5.0-after').rows;
  if (list) {
    for (const store of loaded.stores)
      console.log(`${store.id}\t${store.kind}\tformat ${store.format}\t${short(store.hash)}`);
    for (const gap of loaded.uncovered) console.log(uncoveredLine(gap));
    process.exit(0);
  }
  // With no base record yet (the change that introduces the file) the committed record is what the change starts from.
  const { refusals, rows } = judge({ ...loaded, record, base: base ?? record });
  // The writer refuses a change the check would refuse (rule 2); a stale or missing row is what it is here to write.
  if (refusals.length > 0) {
    for (const finding of refusals) console.error(`❌ ${finding.check} · ${finding.where}: ${finding.message}`);
    process.exit(1);
  }
  writeFileSync(path, renderRecord(rows));
  console.log(`wrote ${rows.length} rows to ${RECORD} (${loaded.uncovered.length} UNCOVERED, see --list)`);
  process.exit(0);
}

if (import.meta.main) await main(process.argv.slice(2));
