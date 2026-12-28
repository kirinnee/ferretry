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
 * `bun scripts/validate/surface.ts --write` rewrites the base list from the program (it refuses while 1 to 3 are red); the list only
 * grows: a row that went stays, with its removed line. The program's surface is read from what `fy` is built with: the verb table
 * (`buildVerbTable`, the shell's own lines, the plugins' and the old spellings that still answer) and `scripts/validate/route-security.json`.
 *
 * What the list is compared with, so it cannot be talked down by deleting a row together with its verb: the list of the BASE of the
 * change, found the way the route snapshot finds its base (`FY_CHECK_BASE`, else `origin/rebuild/5.0-after`). A NAMED base that is not
 * in this clone is red with a sentence. Where the base has no list yet (the list's own first landing) the list as its first commit
 * wrote it stands in.
 *
 * What this does NOT see, said openly: the flags of a verb that checks them against a table of its own (access, accounts, agenda,
 * most of asks, browsers, vault: `option-guard.ts` SELF_VALIDATING), which stand in no manifest and so not in the list: a flag taken
 * from `fy pair` goes unseen (the cure, planned for round 24: those flags into the manifests); and a word that stays and MEANS something else (a flag kept with a new sense), an argument that
 * becomes needed, a value of a flag that is no longer taken, what `fy` prints for `--json`; and "some source holds the sentence" is
 * no proof that the refusal PRINTS it, so each piece still needs its own row that types the old word and reads the answer.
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
  /** The whole new command, ready to type; or `nothing: <one sentence why>` when something goes with nothing in its place. */
  readonly now: string;
}

const NOTHING = /^nothing:\s*/u;
/** What the refusal must print: the whole new command, or the one sentence that says why nothing replaces it. */
export const sentenceOf = (now: string): string => now.trim().replace(NOTHING, '');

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

/** The oldest committed copy of the list (the commit that added the file): what the base was before any round touched it. */
export const originalList = (run: (args: readonly string[]) => string): readonly Row[] => {
  const added = run(['log', '--diff-filter=A', '--format=%H', '--', BASE_LIST])
    .trim()
    .split('\n')
    .filter(Boolean)
    .pop();
  if (added === undefined) return [];
  return dataLines(run(['show', `${added}:${BASE_LIST}`])).map(line => {
    const [kind, ...id] = line.split('\t');
    return { kind: kind as Kind, id: id.join('\t') };
  });
};

export interface BaseList {
  readonly rows: readonly Row[];
  /** A sentence when the base the change is compared with cannot be found. */
  readonly problem?: string;
}

/** The list of the base of the change, found like the route snapshot's base; the first landing falls back to the list's first commit. */
export const baseListOf = (run: (args: readonly string[]) => string, named: string | undefined): BaseList => {
  const ref = named ?? 'origin/rebuild/5.0-after';
  const first = originalList(run);
  const known = run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() !== '';
  if (!known)
    return named === undefined
      ? { rows: first }
      : {
          rows: first,
          problem: `the base ${ref} is not in this clone, so nothing proves no row was deleted with its verb; fetch it`,
        };
  const shown = run(['show', `${ref}:${BASE_LIST}`]);
  if (shown.trim() === '') return { rows: first };
  const rows = dataLines(shown).map(line => {
    const [kind, ...id] = line.split('\t');
    return { kind: kind as Kind, id: id.join('\t') };
  });
  return { rows: [...new Map([...first, ...rows].map(row => [key(row), row] as const)).values()] };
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
/** A verb that goes takes its flags along: the line of the verb stands for every flag row of exactly that verb (never of a longer verb that stays). */
export const carriedByVerb = (removed: readonly Removed[], row: Row): boolean =>
  row.kind === 'flag' &&
  removed.some(line => line.kind === 'verb' && row.id.slice(0, row.id.lastIndexOf(' ')) === line.id);

/** Whether what a refusal printed holds what its line says: a sentence whole, or every typed word of a command (the refusal builds the command from what was typed, so only the words are asked for, never a placeholder). */
export const printsLine = (printed: string, now: string): boolean => {
  if (NOTHING.test(now.trim())) return printed.includes(sentenceOf(now));
  const seen = new Set(printed.split(/\s+/u).map(word => word.replace(/^['"`(]+|['"`),.;:]+$/gu, '')));
  return now
    .trim()
    .replace(/^fy\s+/u, '')
    .split(/\s+/u)
    .filter(
      word =>
        word !== '' && !word.startsWith('<') && !word.startsWith('[') && !word.includes('<<') && !word.includes('|'),
    )
    .every(word => seen.has(word.replace(/^['"`(]+|['"`),.;:]+$/gu, '')));
};

export const judge = (
  listed: readonly Row[],
  current: readonly Row[],
  removed: readonly Removed[],
  table: VerbTable,
  proof: Proof,
  original: readonly Row[] = [],
): readonly string[] => {
  // The list as it stands AND the oldest committed copy: a row deleted by hand with its verb is still a row that was there.
  const base = [...new Map([...original, ...listed].map(row => [key(row), row] as const)).values()];
  const have = new Set(current.map(key));
  const wasThere = new Set(base.map(key));
  const gone = new Map(removed.map(row => [key(row), row] as const));
  const found: string[] = [];
  for (const row of base)
    if (!have.has(key(row)) && !gone.has(key(row)) && !carriedByVerb(removed, row))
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
    if (NOTHING.test(row.now.trim())) {
      if (sentenceOf(row.now) === '')
        found.push(
          `${row.kind} "${row.id}" is removed with nothing in its place and no sentence: say why in one sentence`,
        );
      else if (row.kind === 'route' && !proof.held(sentenceOf(row.now)))
        found.push(
          `${row.kind} "${row.id}": no source of the program holds the sentence "${sentenceOf(row.now)}": the refusal must say it`,
        );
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
    else {
      // Every flag the new command names must be one the verb really has.
      const declared = new Set((resolved.entry.options ?? []).flatMap(option => flagNamesOf(option.flag)));
      for (const word of typed.split(/\s+/u).filter(each => /^--?[A-Za-z]/u.test(each))) {
        const name = word.split('=')[0] ?? word;
        if (!declared.has(name))
          found.push(
            `${row.kind} "${row.id}": the new command "${row.now}" uses ${name}, which "${resolved.entry.words.join(' ')}" does not have (a ferret that types it fails)`,
          );
      }
    }
    if (row.kind === 'route' && !proof.held(row.now.trim()))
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
  const named =
    process.env.FY_CHECK_BASE === undefined || process.env.FY_CHECK_BASE === '' ? undefined : process.env.FY_CHECK_BASE;
  const against = baseListOf(run, named);
  const original = against.rows;
  if (against.problem !== undefined) console.error(`❌ surface: ${against.problem}`);
  const findings = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(root, run), original).filter(
    line => !line.includes('is new and'),
  );
  if (process.argv.includes('--write')) {
    if (findings.length > 0) {
      for (const line of findings) console.error(`❌ surface: ${line}`);
      process.exit(1);
    }
    // The list only grows: a row the program no longer has stays (its removed line says why).
    const kept = new Map([...readBase(root), ...rows].map(row => [key(row), row] as const));
    const all = [...kept.values()].sort((a, b) => key(a).localeCompare(key(b)));
    writeFileSync(join(root, BASE_LIST), baseText(all));
    console.log(`surface: ${all.length} rows written to ${BASE_LIST}`);
  } else {
    const all = judge(readBase(root), rows, readRemoved(root), table, sourcesHold(root, run), original);
    for (const line of all) console.error(`❌ surface: ${line}`);
    process.exit(all.length === 0 && against.problem === undefined ? 0 : 1);
  }
}
