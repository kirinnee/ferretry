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
 * Two spellings are read: the new \`fy:<owner>:<name>\` and the OLDER \`fy-…\` / \`fy.…\` texts (\`fy-carrier-preference-v1\`, \`fy.start.v1\`): a versioned
 * text anywhere in the program, an unversioned one only in a .ts file that touches a browser store. A CSS class in a .tsx is not a name.
 *
 * Not seen, said openly: a name put together at run time (the owner or the name is not a quoted text or a constant of the same file: it is
 * listed as \`fy:?:?\` with its file, so a NEW dynamic one is still a new line), what is stored under a name (a changed form of the value
 * reads as absent by design, \`format: 1\` inside), and sessionStorage / IndexedDB names other than the typed \`fy:…\` texts.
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
export const keysOf = (file: string, text: string): readonly string[] => {
  const consts = new Map<string, string>();
  for (const match of text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([a-z][a-z0-9-]*)['"]/gu))
    consts.set(match[1] ?? '', match[2] ?? '');
  const found = new Set<string>();
  for (const match of text.matchAll(/\blocalKey\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*[,)]/gu)) {
    const rawOwner = match[1] ?? '';
    const rawName = match[2] ?? '';
    if (rawOwner.includes(':') || rawName.includes(':')) continue; // the definition's own typed parameters, not a call
    const owner =
      /^['"]([a-z][a-z0-9-]*)['"]$/u.exec(rawOwner)?.[1] ?? (rawOwner === 'APP_OWNER' ? 'app' : consts.get(rawOwner));
    const name = /^['"]([a-z][a-z0-9-]*)['"]$/u.exec(rawName)?.[1];
    found.add(owner !== undefined && name !== undefined ? `fy:${owner}:${name}` : `fy:?:? (${file})`);
  }
  for (const match of text.matchAll(/['"]((?:fy:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*))['"]/gu)) found.add(match[1] ?? '');
  // The OLDER spelling the app still keeps many choices under: `fy-carrier-preference-v1`, `fy.start.v1`. A versioned text is a storage
  // name by its own convention; an unversioned `fy-…` text counts only in a .ts file that touches a browser store (a CSS class in a .tsx does not).
  const touchesStore = /\b(?:getItem|setItem|removeItem|localStorage|sessionStorage|indexedDB)\b/u.test(text);
  for (const match of text.matchAll(/['"`](fy[-.][a-z0-9][a-z0-9.:_-]*)['"`]/gu)) {
    const name = (match[1] ?? '').replace(/:$/u, '');
    if (name.includes('__') || /\.(?:ts|tsx|css|json|js)$/u.test(name)) continue;
    if (/[-.:]v\d+$/u.test(name) || (file.endsWith('.ts') && touchesStore)) found.add(name);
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
  const keys = new Set<string>();
  for (const file of files) {
    const path = join(root, file);
    if (existsSync(path)) for (const key of keysOf(file, readFileSync(path, 'utf8'))) keys.add(key);
  }
  return [...keys];
};

const CHECK = 'browser-keys';

export const check: Check = {
  name: CHECK,
  summary: 'no browser-side name a choice is kept under goes without a line in config/browser-keys-removed.tsv',
  async run(ctx) {
    const git = gitIn(ctx.root);
    const named = ctx.base ?? (process.env.FY_CHECK_BASE || undefined);
    const against = baseKeys(git, named);
    const lines = judge(against.keys, readList(ctx.root), currentKeys(ctx.root), readRemoved(ctx.root));
    const found: Finding[] = lines.map(message => ({ check: CHECK, where: LIST, message }));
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
  const found = judge(against.keys, readList(root), current, readRemoved(root));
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
