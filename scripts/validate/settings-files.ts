/**
 * THE FILES A PERSON WRITES (settings, `config/<name>.yaml`, a folder of `<name>.yaml`), and the rule that the program never
 * refuses a file that was right yesterday without saying so (the breaking gate, round 23; `docs/config-files.md`).
 *
 * `config/store-schemas.tsv` holds what the program STORES; this holds what a PERSON writes. Every `defineConfig` the manifests
 * declare is one record, `config/settings-files/<id>.json`: the JSON Schema (input side) of the file, written by `--write`.
 * The check is red when
 *   1. a settings file is gone from the program, or its schema is not PROVEN wider than the one of the base of the change
 *      (a key gone or renamed, a value no longer allowed, a new key that must be there, a tighter limit: `widerProblem` of
 *      `stored-columns.ts`, the same proof that covers a database column), and no line of `config/settings-changes.tsv`
 *      (id, now: ONE sentence naming the new way, which a source of the program must hold) says it was meant;
 *   2. a record is not what the program says now (run `--write`).
 * GREEN: a new optional key, a wider value, a new settings file.
 *
 * Compared with the BASE of the change (`FY_CHECK_BASE`, else `origin/rebuild/5.0-after`), so a record rewritten in the same
 * commit hides nothing; where the base has no records yet (this check's own first landing) the first commit of the records stands in.
 *
 * Not seen, said openly: a file read outside a manifest's `data.config` (the count of `defineConfig` calls against the defs found is
 * printed by `--count`), a value whose meaning changes under the same schema, and a refinement a JSON Schema cannot hold
 * (`unrepresentable: any`: it is seen as "anything", so a tighter refinement alone is NOT seen).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadManifests, loadWorkspace } from '../gen/lib/workspace.ts';
import type { Check, Finding } from '../gen/lib/check.ts';
import { jsonSchemaOf, schemaFileText, widerProblem } from './stored-columns.ts';

export const RECORDS = 'config/settings-files';
export const CHANGES = 'config/settings-changes.tsv';

/** One settings file or folder as the program declares it. */
export interface Declared {
  readonly id: string;
  readonly kind: 'file' | 'collection';
  /** The pattern a collection item's name must match (a file has none). */
  readonly name?: string;
  readonly json: unknown;
}

export interface Change {
  readonly id: string;
  readonly now: string;
}

export const recordFile = (id: string): string => `${RECORDS}/${id.replace(/[^A-Za-z0-9_.-]+/gu, '_')}.json`;

const recordOf = (declared: Declared): unknown => ({
  'x-kind': declared.kind,
  ...(declared.name === undefined ? {} : { 'x-name': declared.name }),
  schema: declared.json,
});

export const recordText = (declared: Declared): string =>
  schemaFileText({ 'x-id': declared.id, ...(recordOf(declared) as object) });

/** What the pieces say about a record: id, kind, name pattern and schema. */
export const parseRecord = (text: string): Declared | undefined => {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (typeof value['x-id'] !== 'string') return undefined;
    return {
      id: value['x-id'],
      kind: value['x-kind'] === 'collection' ? 'collection' : 'file',
      ...(typeof value['x-name'] === 'string' ? { name: value['x-name'] } : {}),
      json: value.schema,
    };
  } catch {
    return undefined;
  }
};

export interface Proof {
  held(sentence: string): boolean;
}

/** The findings, one sentence each. Pure. */
export const judge = (
  base: readonly Declared[],
  committed: readonly Declared[],
  now: readonly Declared[],
  changes: readonly Change[],
  proof: Proof,
  /** The lines the BASE of the change already has: they freed THEIR change and are dead for the next one. */
  spent: readonly Change[] = [],
): readonly string[] => {
  const found: string[] = [];
  const used = new Set(spent.map(line => `${line.id}\t${line.now.trim()}`));
  const meant = new Map(
    changes
      .filter(change => !used.has(`${change.id}\t${change.now.trim()}`))
      .map(change => [change.id, change] as const),
  );
  const current = new Map(now.map(each => [each.id, each] as const));
  const recorded = new Map(committed.map(each => [each.id, each] as const));
  for (const before of base) {
    const after = current.get(before.id);
    const say = (what: string): void => {
      const line = meant.get(before.id);
      if (line === undefined)
        found.push(
          `settings file "${before.id}" ${what}: a file a person wrote yesterday is refused with nothing said. Make it wider, or add a NEW line to ${CHANGES} (id, then ONE sentence naming the new way, which the program must print; a line the base already has freed an earlier change and counts no more)`,
        );
      else if (line.now.trim() === '')
        found.push(`settings file "${before.id}" is in ${CHANGES} with no sentence: say the new way in one sentence`);
      else if (!proof.held(line.now.trim()))
        found.push(
          `settings file "${before.id}": no source of the program holds the sentence "${line.now}": the refusal must print it`,
        );
    };
    if (after === undefined) {
      say('is gone from the program');
      continue;
    }
    if (before.kind !== after.kind) {
      say(`changed from a ${before.kind} to a ${after.kind}`);
      continue;
    }
    if (before.name !== after.name) say(`changed the pattern of its item names (${before.name} → ${after.name})`);
    const problem = widerProblem(before.json, after.json, { cast: false });
    if (problem !== undefined) say(`is not wider than before (${problem})`);
  }
  const wasThere = new Set(base.map(each => each.id));
  for (const line of changes)
    if (!wasThere.has(line.id) && !used.has(`${line.id}\t${line.now.trim()}`) && !current.has(line.id))
      found.push(`${CHANGES} names "${line.id}", which was never a settings file: remove the line`);
  for (const after of now) {
    const have = recorded.get(after.id);
    if (have === undefined || recordText(have) !== recordText(after))
      found.push(
        `settings file "${after.id}": ${recordFile(after.id)} is not what the program says now: run bun scripts/validate/settings-files.ts --write`,
      );
  }
  for (const have of committed)
    if (!current.has(have.id) && !meant.has(have.id))
      found.push(`${recordFile(have.id)} is a record of a settings file the program no longer has`);
  return found;
};

export const changesOf = (text: string): readonly Change[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '' && !line.startsWith('#') && !line.startsWith('id\t'))
    .map(line => {
      const [id, ...now] = line.split('\t');
      return { id: id ?? '', now: now.join('\t') };
    });

export const readChanges = (root: string): readonly Change[] =>
  existsSync(join(root, CHANGES)) ? changesOf(readFileSync(join(root, CHANGES), 'utf8')) : [];

/** The lines of the base of the change (its tsv); none at the first landing. */
export const baseChanges = (run: (args: readonly string[]) => string, named: string | undefined): readonly Change[] =>
  changesOf(run(['show', `${named ?? 'origin/rebuild/5.0-after'}:${CHANGES}`]));

export const readRecords = (root: string): readonly Declared[] => {
  const dir = join(root, RECORDS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .flatMap(name => parseRecord(readFileSync(join(dir, name), 'utf8')) ?? []);
};

/** The records of the base of the change; where it has none, the first commit that added the folder stands in. */
export const baseRecords = (
  run: (args: readonly string[]) => string,
  named: string | undefined,
): { readonly rows: readonly Declared[]; readonly problem?: string } => {
  const ref = named ?? 'origin/rebuild/5.0-after';
  const read = (rev: string): Declared[] =>
    run(['ls-tree', '-r', '--name-only', rev, '--', RECORDS])
      .split('\n')
      .filter(name => name.endsWith('.json'))
      .flatMap(name => parseRecord(run(['show', `${rev}:${name}`])) ?? []);
  const added = run(['log', '--diff-filter=A', '--format=%H', '--', RECORDS]).trim().split('\n').filter(Boolean).pop();
  const first = added === undefined ? [] : read(added);
  const known = run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() !== '';
  if (!known)
    return named === undefined
      ? { rows: first }
      : {
          rows: first,
          problem: `the base ${ref} is not in this clone, so nothing proves no settings file narrowed; fetch it`,
        };
  const atBase = read(ref);
  return { rows: atBase.length > 0 ? atBase : first };
};

/** Every settings file the manifests declare. */
export const declaredNow = async (root: string): Promise<readonly Declared[]> => {
  const { loaded } = await loadManifests(loadWorkspace(root));
  const defs = loaded.flatMap(
    ({ manifest }) =>
      (
        manifest as {
          readonly data?: {
            readonly config?: readonly {
              readonly shape: 'file' | 'collection';
              readonly file?: string;
              readonly collection?: string;
              readonly name?: RegExp;
              readonly schema: never;
            }[];
          };
        }
      ).data?.config ?? [],
  );
  const byId = new Map<string, Declared>();
  for (const def of defs) {
    const id = def.shape === 'file' ? (def.file as string) : (def.collection as string);
    byId.set(id, {
      id,
      kind: def.shape,
      ...(def.name === undefined ? {} : { name: def.name.source }),
      json: jsonSchemaOf(def.schema),
    });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
};

/** git in `root`; an answer that fails is the empty text. */
export const gitIn =
  (root: string) =>
  (args: readonly string[]): string => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
    } catch {
      return '';
    }
  };

/** Is this sentence typed in the program's own sources (never a test, a doc or generated code)? */
export const sentenceHeldIn =
  (run: (args: readonly string[]) => string) =>
  (sentence: string): boolean =>
    run([
      'grep',
      '-F',
      '-l',
      '-e',
      sentence,
      '--',
      'packages',
      ':(exclude)**/tests/**',
      ':(exclude)**/*.test.*',
      ':(exclude)**/generated/**',
    ]).trim() !== '';

const CHECK = 'settings-files';

/** `fy check` runs this: a settings file narrowed, changed or gone without a line is a finding. */
export const check: Check = {
  name: CHECK,
  summary:
    'no settings file a person writes narrows or goes without a line in config/settings-changes.tsv (the base is that of the change)',
  async run(ctx) {
    const git = gitIn(ctx.root);
    const named = ctx.base ?? (process.env.FY_CHECK_BASE || undefined);
    const against = baseRecords(git, named);
    const lines = judge(
      against.rows,
      readRecords(ctx.root),
      await declaredNow(ctx.root),
      readChanges(ctx.root),
      { held: sentenceHeldIn(git) },
      baseChanges(git, named),
    );
    const found: Finding[] = lines.map(message => ({ check: CHECK, where: RECORDS, message }));
    if (against.problem !== undefined) found.push({ check: CHECK, where: RECORDS, message: against.problem });
    return found;
  },
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..', '..');
  const run = gitIn(root);
  const now = await declaredNow(root);
  if (process.argv.includes('--count')) {
    const calls = run(['grep', '-c', 'defineConfig(', '--', 'packages', ':(exclude)**/tests/**'])
      .split('\n')
      .reduce((sum, line) => sum + Number(line.split(':').pop() || 0), 0);
    console.log(
      `settings-files: ${now.length} declared settings files/folders; ${calls} defineConfig( call lines in program sources`,
    );
    process.exit(0);
  }
  const named =
    process.env.FY_CHECK_BASE === undefined || process.env.FY_CHECK_BASE === '' ? undefined : process.env.FY_CHECK_BASE;
  const against = baseRecords(run, named);
  const sentenceHeld = sentenceHeldIn(run);
  const findings = [
    ...(against.problem === undefined ? [] : [against.problem]),
    ...judge(against.rows, readRecords(root), now, readChanges(root), { held: sentenceHeld }, baseChanges(run, named)),
  ];
  if (process.argv.includes('--write')) {
    const blocking = findings.filter(
      line =>
        !line.includes('run bun scripts/validate/settings-files.ts --write') &&
        !line.includes('is a record of a settings file'),
    );
    if (blocking.length > 0) {
      for (const line of blocking) console.error(`❌ settings-files: ${line}`);
      process.exit(1);
    }
    mkdirSync(join(root, RECORDS), { recursive: true });
    for (const declared of now) writeFileSync(join(root, recordFile(declared.id)), recordText(declared));
    console.log(`settings-files: ${now.length} records written to ${RECORDS}`);
    process.exit(0);
  }
  for (const line of findings) console.error(`❌ settings-files: ${line}`);
  process.exit(findings.length === 0 ? 0 : 1);
}
