/**
 * `surface`: nothing a person or a ferret TYPES may disappear in silence. The committed base list, `config/surface.tsv`, holds
 * every verb, every flag of a verb and every route this program has; the program may only differ from it by a line in
 * `config/surface-removed.tsv` that says what to type instead (the breaking round's gate, owner 2026-12-28: "make sure the
 * breaking change is done now": one last breaking update, then nothing breaks again).
 *
 * What is red, each with the sentence that says what to do:
 *
 * 1. a row of the base list that the program no longer has, with no line in the removed list: someone's old command, flag or
 *    route stops working with no sentence for the ferret that still has it in its head;
 * 2. a removed line whose NEW command is not a real verb of this program, or whose sentence the program does not hold (a
 *    ferret that runs over the update must be told the WHOLE new command, ready to type, and it must exist);
 * 3. a removed line for something the program still has (it is not removed);
 * 4. a verb, flag or route the program has that the base list does not know (run `--write`: the list is the new base).
 *
 * `bun scripts/validate/surface.ts --write` rewrites the base list from the program (it refuses while 1 to 3 are red). The
 * program's surface is read from what `fy` is built with: the verb table (`buildVerbTable`, the shell's own lines, the plugins'
 * and the old spellings that still answer) and `scripts/validate/route-security.json`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registry } from '../../packages/cli/src/generated/commands.ts';
import { buildVerbTable, resolveVerb, type VerbTable } from '../../packages/cli/src/lib/verbs.ts';

export const BASE_LIST = 'config/surface.tsv';
export const REMOVED_LIST = 'config/surface-removed.tsv';
const ROUTES = 'scripts/validate/route-security.json';

export type Kind = 'verb' | 'flag' | 'route';
export interface Row {
  readonly kind: Kind;
  readonly id: string;
}
export interface Removed extends Row {
  /** The whole new command, ready to type. */
  readonly now: string;
}

const key = (row: Row): string => `${row.kind}\t${row.id}`;

/** Every long and short name a declared option line spells: `-s, --session <id>` → `-s`, `--session`. */
export const flagNamesOf = (flag: string): readonly string[] =>
  flag
    .split(',')
    .map(part => part.trim().split(/\s+/u)[0] ?? '')
    .filter(name => /^--?[A-Za-z][A-Za-z0-9-]*$/u.test(name));

/** What the program has: its verbs (including the old spellings that still answer), their flags, and its routes. */
export const surfaceOf = (table: VerbTable, routes: readonly string[]): readonly Row[] => {
  const rows = new Map<string, Row>();
  const add = (row: Row): void => void rows.set(key(row), row);
  for (const entry of table.entries) {
    const words = entry.words.join(' ');
    add({ kind: 'verb', id: words });
    for (const option of entry.options ?? [])
      for (const name of flagNamesOf(option.flag)) add({ kind: 'flag', id: `${words} ${name}` });
  }
  for (const route of routes) add({ kind: 'route', id: route });
  return [...rows.values()].sort((a, b) => key(a).localeCompare(key(b)));
};

/** The routes of the committed security snapshot: one id per `METHOD /path`. */
export const routesOfSnapshot = (root: string): readonly string[] => {
  const file = join(root, ROUTES);
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { readonly rows?: readonly { readonly key?: string }[] };
  return [...new Set((parsed.rows ?? []).flatMap(row => (row.key === undefined ? [] : [row.key])))];
};

const dataLines = (text: string): readonly string[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '' && !line.startsWith('#'))
    .slice(1);

export const readBase = (root: string): readonly Row[] => {
  const file = join(root, BASE_LIST);
  if (!existsSync(file)) return [];
  return dataLines(readFileSync(file, 'utf8')).map(line => {
    const [kind, ...id] = line.split('\t');
    return { kind: kind as Kind, id: id.join('\t') };
  });
};

export const readRemoved = (root: string): readonly Removed[] => {
  const file = join(root, REMOVED_LIST);
  if (!existsSync(file)) return [];
  return dataLines(readFileSync(file, 'utf8')).map(line => {
    const [kind, id, now] = line.split('\t');
    return { kind: kind as Kind, id: id ?? '', now: now ?? '' };
  });
};

const BASE_HEAD = [
  '# Every verb, flag of a verb and route this program has: the base the breaking gate (scripts/validate/surface.ts) compares with.',
  '# Owned by that script: do not edit by hand. A row may leave only through a line of config/surface-removed.tsv that says what to type instead.',
  'kind\tid',
].join('\n');

export const baseText = (rows: readonly Row[]): string => `${BASE_HEAD}\n${rows.map(key).join('\n')}\n`;

export interface Proof {
  /** Is this text typed somewhere in the program's own sources (never a test, never a doc)? */
  held(sentence: string): boolean;
}

/** The findings, each one sentence: what is wrong and what to do. Pure. */
export const judge = (
  base: readonly Row[],
  current: readonly Row[],
  removed: readonly Removed[],
  table: VerbTable,
  proof: Proof,
): readonly string[] => {
  const have = new Set(current.map(key));
  const wasThere = new Set(base.map(key));
  const gone = new Map(removed.map(row => [key(row), row] as const));
  const found: string[] = [];
  for (const row of base)
    if (!have.has(key(row)) && !gone.has(key(row)))
      found.push(
        `${row.kind} "${row.id}" is gone from the program and ${REMOVED_LIST} has no line for it: add one with what to type instead (the whole command, ready to type), or put the ${row.kind} back`,
      );
  for (const row of removed) {
    if (have.has(key(row))) {
      found.push(
        `${row.kind} "${row.id}" is in ${REMOVED_LIST} but the program still has it: remove the line, or take the ${row.kind} out`,
      );
      continue;
    }
    if (!wasThere.has(key(row)))
      found.push(`${row.kind} "${row.id}" is in ${REMOVED_LIST} but was never in ${BASE_LIST}: remove the line`);
    if (row.now.trim() === '') {
      found.push(`${row.kind} "${row.id}" is removed with no new command: say the whole command to type instead`);
      continue;
    }
    const typed = row.now.trim().replace(/^fy\s+/u, '');
    const words = typed
      .split(/\s+/u)
      .filter(word => !word.startsWith('<') && !word.startsWith('[') && !word.startsWith('-'));
    const resolved = resolveVerb(table, words);
    if (resolved.kind !== 'verb')
      found.push(
        `${row.kind} "${row.id}": the new command "${row.now}" is not a command of this program (a ferret told to type it would fail)`,
      );
    if (!proof.held(row.now.trim()))
      found.push(
        `${row.kind} "${row.id}": no source of the program holds the sentence "${row.now}": the refusal must say the whole new command`,
      );
  }
  for (const row of current)
    if (!wasThere.has(key(row)))
      found.push(
        `${row.kind} "${row.id}" is new and ${BASE_LIST} does not know it: run bun scripts/validate/surface.ts --write`,
      );
  return found;
};

/** The program's own sources, to prove a refusal sentence is really typed there: git grep over packages, no tests, no docs. */
export const sourcesHold = (root: string, run: (args: readonly string[]) => string): Proof => ({
  held: sentence => {
    const hit = run([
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
    ]);
    return hit.trim() !== '';
  },
});

export const currentSurface = (routes: readonly string[]): { table: VerbTable; rows: readonly Row[] } => {
  const table = buildVerbTable(registry);
  return { table, rows: surfaceOf(table, routes) };
};

if (import.meta.main) {
  const root = join(import.meta.dir, '..', '..');
  const { execFileSync } = await import('node:child_process');
  const run = (args: readonly string[]): string => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    } catch {
      return '';
    }
  };
  const { table, rows } = currentSurface(routesOfSnapshot(root));
  const findings = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(root, run)).filter(
    line => !line.includes('is new and'),
  );
  if (process.argv.includes('--write')) {
    if (findings.length > 0) {
      for (const line of findings) console.error(`❌ surface: ${line}`);
      process.exit(1);
    }
    writeFileSync(join(root, BASE_LIST), baseText(rows));
    console.log(`surface: ${rows.length} rows written to ${BASE_LIST}`);
  } else {
    const all = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(root, run));
    for (const line of all) console.error(`❌ surface: ${line}`);
    process.exit(all.length === 0 ? 0 : 1);
  }
}
