/**
 * THE CHOICES A BROWSER KEEPS (the breaking gate, round 23 — the small third blind place).
 *
 * The app keeps a person's choices in the browser under names of the form `fy:<owner>:<name>` (`localKey` in
 * `packages/app/src/storage/names.ts`, or the few names typed whole). Renaming one loses a person's choice with nothing said: the new
 * name starts empty and the old one is never read. `config/browser-keys.tsv` lists every such name the program has; this check is red
 * when a name of the BASE of the change is gone and `config/browser-keys-removed.tsv` has no line for it (key, then ONE sentence saying
 * what a person loses or where it went), or when a new name is not in the list yet (run \`--write\`). Like the commands list,
 * the list is compared with the one of the base of the change (\`FY_CHECK_BASE\`, else \`origin/rebuild/5.0-after\`; a missing named base is
 * red; at the list's first landing its first commit stands in), and \`--write\` only grows it.
 *
 * Three spellings are read: the new \`fy:<owner>:<name>\`, IndexedDB names from \`databaseName('<owner>')\` (\`idb:fy-<owner>\`: a new name means every phone and
 * browser starts empty, access first), and the OLDER \`fy-…\` / \`fy.…\` names handed to getItem / setItem / removeItem by a quoted text or a
 * constant (of any file). No list of exceptions: a CSS class is never handed to a store.
 *
 * Names the scan cannot follow are put in BY HAND (\`config/browser-keys-by-hand.tsv\`: name, the file it stands in, how it reaches the store): a name
 * handed over through a wrapper function or a template. Each such row must still STAND as a text in its file, else it is red (a rename is
 * seen without following the wrapper); a row that stands counts as a name of the program like any other.
 *
 * Not seen, said openly: a name handed over through a wrapper function that is not in that file (a NEW one is not found until somebody adds
 * the row), a name put together at run time (a \`localKey\` or \`databaseName\` call with a variable is listed as \`fy:?:?\` / \`idb:fy-?\` with its
 * file, so a NEW dynamic one is still a new line), what is stored under a name (a changed form of the value reads as absent by design,
 * \`format: 1\` inside), and sessionStorage names other than the ones handed to a store by a text or a constant. Choices of little cost
 * (what was seen or folded) are among them on purpose: naming the blind place is the cure.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Check, Finding } from '../gen/lib/check.ts';

export const LIST = 'config/browser-keys.tsv';
export const REMOVED = 'config/browser-keys-removed.tsv';
const HEAD = [
  '# Every browser-side name `fy:<owner>:<name>` the app keeps a choice under (scripts/validate/browser-keys.ts).',
  '# Owned by that script: do not edit by hand. A name may leave only through a line of config/browser-keys-removed.tsv.',
  'key',
];

export interface Removed {
  readonly key: string;
  readonly now: string;
}

/** The names a source text keeps: `localKey(owner, 'name'…)` calls and whole `'fy:owner:name'` texts. */
/** The `const NAME = 'fy…'` texts of the whole program: a name handed to the store by a constant that lies in another file. */
export const constantsOf = (texts: Iterable<string>): ReadonlyMap<string, ReadonlySet<string>> => {
  const found = new Map<string, Set<string>>();
  for (const text of texts)
    for (const match of text.matchAll(
      /\b(?:const|let)\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*['"`](fy[-.][^'"`]*)['"`]/gu,
    )) {
      const name = match[1] ?? '';
      found.set(name, (found.get(name) ?? new Set<string>()).add((match[2] ?? '').replace(/:$/u, '')));
    }
  return found;
};

/**
 * The names a source text keeps: `localKey(owner, 'name'…)` calls, whole `'fy:owner:name'` texts, `databaseName('owner')` calls (IndexedDB:
 * `idb:fy-<owner>`, where a new name means every browser starts empty) and the OLDER `fy-…` / `fy.…` names, found by what is HANDED to
 * `getItem` / `setItem` / `removeItem` (a quoted text, or a constant, in this file or any other): never by every text that begins with fy-.
 */
export const keysOf = (
  file: string,
  text: string,
  global: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): readonly string[] => {
  const consts = new Map<string, string>();
  for (const match of text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([a-z][a-z0-9-]*)['"]/gu))
    consts.set(match[1] ?? '', match[2] ?? '');
  const ownerOf = (raw: string): string | undefined =>
    /^['"]([a-z][a-z0-9-]*)['"]$/u.exec(raw)?.[1] ?? (raw === 'APP_OWNER' ? 'app' : consts.get(raw));
  const found = new Set<string>();
  for (const match of text.matchAll(/\blocalKey\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*[,)]/gu)) {
    const rawOwner = match[1] ?? '';
    const rawName = match[2] ?? '';
    if (rawOwner.includes(':') || rawName.includes(':')) continue; // the definition's own typed parameters, not a call
    const owner = ownerOf(rawOwner);
    const name = /^['"]([a-z][a-z0-9-]*)['"]$/u.exec(rawName)?.[1];
    found.add(owner !== undefined && name !== undefined ? `fy:${owner}:${name}` : `fy:?:? (${file})`);
  }
  for (const match of text.matchAll(/\bdatabaseName\(\s*([^()]*?)\s*\)/gu)) {
    const raw = match[1] ?? '';
    if (raw.includes(':')) continue; // the definition's typed parameter
    const owner = ownerOf(raw);
    found.add(owner === undefined ? `idb:fy-? (${file})` : `idb:fy-${owner}`);
  }
  for (const match of text.matchAll(/['"]((?:fy:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*))['"]/gu)) found.add(match[1] ?? '');
  for (const match of text.matchAll(/\.(?:getItem|setItem|removeItem)\(\s*([^,)\n]+)/gu)) {
    const arg = (match[1] ?? '').trim();
    const quoted = /^['"`](fy[-.][^'"`$]*)['"`]$/u.exec(arg)?.[1];
    if (quoted !== undefined) found.add(quoted.replace(/:$/u, ''));
    else {
      // a constant, or a template that starts with one (`${PREFIX}${daemon}`: the prefix is the name)
      const id = /^`\$\{([A-Za-z_]\w*)\}/u.exec(arg)?.[1] ?? arg;
      for (const name of global.get(id) ?? []) found.add(name);
    }
  }
  return [...found];
};

export const judge = (
  base: readonly string[],
  listed: readonly string[],
  current: readonly string[],
  removed: readonly Removed[],
): readonly string[] => {
  const have = new Set(current);
  const known = new Set([...base, ...listed]);
  const gone = new Map(removed.map(line => [line.key, line] as const));
  const found: string[] = [];
  for (const key of known)
    if (!have.has(key) && !gone.has(key))
      found.push(
        `browser name "${key}" is gone from the program and ${REMOVED} has no line for it: a person's choice kept under it is lost with nothing said. Add a line (key, then ONE sentence: where it went, or what is lost), or keep the name`,
      );
  for (const line of removed) {
    if (have.has(line.key))
      found.push(`browser name "${line.key}" is in ${REMOVED} but the program still has it: remove the line`);
    else if (!known.has(line.key))
      found.push(`browser name "${line.key}" is in ${REMOVED} but was never in ${LIST}: remove the line`);
    else if (line.now.trim() === '')
      found.push(`browser name "${line.key}" is removed with no sentence: say where it went, or what a person loses`);
  }
  for (const key of current)
    if (!known.has(key))
      found.push(
        `browser name "${key}" is new and ${LIST} does not know it: run bun scripts/validate/browser-keys.ts --write`,
      );
  return found;
};

const listText = (keys: readonly string[]): string => `${HEAD.join('\n')}\n${[...keys].sort().join('\n')}\n`;
const dataLines = (text: string): readonly string[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '' && !line.startsWith('#') && line !== 'key' && !line.startsWith('key\t'));

export const readList = (root: string): readonly string[] =>
  existsSync(join(root, LIST)) ? dataLines(readFileSync(join(root, LIST), 'utf8')) : [];
export interface ByHand {
  readonly key: string;
  readonly file: string;
  readonly how: string;
}
export const BY_HAND = 'config/browser-keys-by-hand.tsv';

/** Does the name stand in the text WHOLE: no letter, digit or hyphen follows it (a name made longer is another name). */
export const stands = (text: string, key: string): boolean =>
  new RegExp(`${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![A-Za-z0-9-])`, 'u').test(text);

export const byHandOf = (text: string): readonly ByHand[] =>
  dataLines(text).map(line => {
    const [key, file, ...how] = line.split('\t');
    return { key: key ?? '', file: file ?? '', how: how.join('\t') };
  });

/** A by-hand row is red when its name no longer stands as a text in its file (a rename), or says not how it reaches the store. */
export const handFindings = (rows: readonly ByHand[], read: (file: string) => string | undefined): readonly string[] =>
  rows.flatMap(row => {
    const text = read(row.file);
    if (text === undefined)
      return [
        `${BY_HAND}: ${row.key} is said to stand in ${row.file}, which is not there: if the name moved, change the row; if it went, add its line to ${REMOVED}`,
      ];
    if (!stands(text, row.key))
      return [
        `${BY_HAND}: ${row.key} no longer stands in ${row.file}: a person's choice kept under it is lost if it was renamed. Change the row to the new name and add the old one to ${REMOVED}`,
      ];
    return row.how.trim() === '' ? [`${BY_HAND}: ${row.key} says not how it reaches the store`] : [];
  });

export const readRemoved = (root: string): readonly Removed[] =>
  existsSync(join(root, REMOVED))
    ? dataLines(readFileSync(join(root, REMOVED), 'utf8')).map(line => {
        const [key, ...now] = line.split('\t');
        return { key: key ?? '', now: now.join('\t') };
      })
    : [];

/** The list of the base of the change; the first commit that added the list stands in where the base has none. */
export const baseKeys = (
  run: (args: readonly string[]) => string,
  named: string | undefined,
): { readonly keys: readonly string[]; readonly problem?: string } => {
  const ref = named ?? 'origin/rebuild/5.0-after';
  const added = run(['log', '--diff-filter=A', '--format=%H', '--', LIST]).trim().split('\n').filter(Boolean).pop();
  const first = added === undefined ? [] : dataLines(run(['show', `${added}:${LIST}`]));
  if (run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() === '')
    return named === undefined
      ? { keys: first }
      : {
          keys: first,
          problem: `the base ${ref} is not in this clone, so nothing proves no browser name was deleted with its row; fetch it`,
        };
  const atBase = dataLines(run(['show', `${ref}:${LIST}`]));
  return { keys: [...new Set([...first, ...atBase])] };
};

const gitIn =
  (root: string) =>
  (args: readonly string[]): string => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
    } catch {
      return '';
    }
  };

/** Every name the program's own sources (no tests, no generated code) keep. */
export const currentKeys = (root: string): readonly string[] => {
  const run = gitIn(root);
  const files = run(['ls-files', '--', 'packages/**/*.ts', 'packages/**/*.tsx'])
    .split('\n')
    .filter(file => file !== '' && !/(^|\/)tests\/|\.test\.|\/generated\//u.test(file));
  // ONE FILE AFTER THE OTHER, never all texts at once: a first pass keeps only the constants, a second reads each file again.
  const readFile = (file: string): string =>
    existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '';
  const global = constantsOf(
    (function* () {
      for (const file of files) yield readFile(file);
    })(),
  );
  const keys = new Set<string>();
  for (const file of files) for (const key of keysOf(file, readFile(file), global)) keys.add(key);
  const byHandText = existsSync(join(root, BY_HAND)) ? readFileSync(join(root, BY_HAND), 'utf8') : '';
  // A by-hand name counts only while it stands in its file: a rename makes the old name "gone" (red) and the row red.
  for (const row of byHandOf(byHandText)) if (stands(readFile(row.file), row.key)) keys.add(row.key);
  return [...keys];
};

const readIf = (root: string, file: string): string | undefined =>
  existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined;
const read = (root: string, file: string): string => readIf(root, file) ?? '';

const CHECK = 'browser-keys';

export const check: Check = {
  name: CHECK,
  summary: 'no browser-side name a choice is kept under goes without a line in config/browser-keys-removed.tsv',
  async run(ctx) {
    const git = gitIn(ctx.root);
    const named = ctx.base ?? (process.env.FY_CHECK_BASE || undefined);
    const against = baseKeys(git, named);
    const lines = judge(against.keys, readList(ctx.root), currentKeys(ctx.root), readRemoved(ctx.root));
    const found: Finding[] = [
      ...lines,
      ...handFindings(byHandOf(read(ctx.root, BY_HAND)), file => readIf(ctx.root, file)),
    ].map(message => ({ check: CHECK, where: LIST, message }));
    if (against.problem !== undefined) found.push({ check: CHECK, where: LIST, message: against.problem });
    return found;
  },
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..', '..');
  const git = gitIn(root);
  const named =
    process.env.FY_CHECK_BASE === undefined || process.env.FY_CHECK_BASE === '' ? undefined : process.env.FY_CHECK_BASE;
  const against = baseKeys(git, named);
  const current = currentKeys(root);
  const found = [
    ...judge(against.keys, readList(root), current, readRemoved(root)),
    ...handFindings(byHandOf(read(root, BY_HAND)), file => readIf(root, file)),
  ];
  if (process.argv.includes('--write')) {
    const blocking = found.filter(line => !line.includes('is new and'));
    if (blocking.length > 0) {
      for (const line of blocking) console.error(`❌ browser-keys: ${line}`);
      process.exit(1);
    }
    writeFileSync(join(root, LIST), listText([...new Set([...readList(root), ...current])]));
    console.log(`browser-keys: ${new Set([...readList(root)]).size} names in ${LIST}`);
    process.exit(0);
  }
  for (const line of found) console.error(`❌ browser-keys: ${line}`);
  if (against.problem !== undefined) console.error(`❌ browser-keys: ${against.problem}`);
  process.exit(found.length === 0 && against.problem === undefined ? 0 : 1);
}
