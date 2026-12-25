/**
 * `real-names`: no real person, organisation, machine or work-laptop name in a tracked text file. The repository is
 * public, so the list of those names must not sit in it in clear text. The list is a set of SHA-256 prefixes of
 * lower-case words (`real-names.hashes.json`); a file is judged word by word (split on every non-letter, digit
 * boundary and camelCase hump) and a word whose hash is listed is a finding. Two SHAPES are judged too, because a
 * shape needs no list: a machine host name (`ip-` and four numbers) and a laptop serial name (`AMER-` and ten letters
 * or digits).
 *
 * A finding names the FILE, the LINE and the RULE, never the word and never the value, because CI logs are public.
 * `real-names.allow.json` holds, per file, how many hits that file may keep (the repository's own address, the
 * licence line, a vendored action, a fixture that must keep a real model name). A file over its count is a finding;
 * the allowance only ever goes down.
 *
 * WHAT IT CANNOT SEE (declared gaps): a word that is not on the list (a new name nobody added); a name spelled
 * across a split the tokenizer does not make (`zorblaxbox` as one run of letters); a name inside a binary, an image or a
 * file the tracker does not list; and the list itself: a hash of a short common word can be guessed by anyone who
 * tries every word, so the hashes hide the names from a reader and a search, not from a determined guesser.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface Finding {
  readonly check: string;
  readonly where: string;
  readonly message: string;
}

export const NAME = 'real-names';
const HASH_LENGTH = 12;
const HASHES_FILE = 'scripts/validate/real-names.hashes.json';
const ALLOW_FILE = 'scripts/validate/real-names.allow.json';
/** Invented machine names the tests may use: the shape is refused for any other. */
const INVENTED_HOSTS = new Set(['ip-198-51-17-44', 'ip-10-0-0-7']);
const HOST_SHAPE = /\bip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/gu;
const LAPTOP_SHAPE = /\bAMER-[A-Z0-9]{8,12}\b/gu;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.worktrees', 'dist', 'coverage']);
const BINARY = /\.(png|jpe?g|gif|ico|woff2?|ttf|zip|gz|wasm|bin|lockb?|mp4|webm|pdf)$/iu;

export interface RealNameLists {
  readonly hashes: ReadonlySet<string>;
  /** path → the number of hits that file may keep. */
  readonly allow: ReadonlyMap<string, number>;
}

const hashed = new Map<string, string>();
/** Each different word is hashed once: a whole tree holds a few thousand different words and a million of them. */
export function hashWord(word: string): string {
  const key = word.toLowerCase();
  let hash = hashed.get(key);
  if (hash === undefined) {
    hash = createHash('sha256').update(key).digest('hex').slice(0, HASH_LENGTH);
    hashed.set(key, hash);
  }
  return hash;
}

/** Files that are generated or are the licence itself: release notes quote the repository's own address, a lock file lists packages. */
const NOT_JUDGED = /^(Changelog[^/]*|CHANGELOG[^/]*|LICENSE[^/]*|COPYING[^/]*|bun\.lock|Casks\/.*)$/u;
/** The repository's own address, and the forks it depends on, name their owner on purpose: the owner word is followed by one of these. */
const OWN_ADDRESS = /^\\?\/+(?:ferretry|litert-torch|durian-markdown)\b/iu;

/** Whether a word is on the list, each different word looked up once per list. */
const verdicts = new WeakMap<ReadonlySet<string>, Map<string, boolean>>();
function listed(word: string, hashes: ReadonlySet<string>): boolean {
  let seen = verdicts.get(hashes);
  if (seen === undefined) verdicts.set(hashes, (seen = new Map()));
  let verdict = seen.get(word);
  if (verdict === undefined) seen.set(word, (verdict = hashes.has(hashWord(word))));
  return verdict;
}

/** The words of a text with where each ends: each run of letters and digits, and each camelCase part of a mixed run. */
export function wordsOf(text: string): { word: string; end: number }[] {
  const out: { word: string; end: number }[] = [];
  for (const run of text.matchAll(/[A-Za-z0-9]+/gu)) {
    const start = run.index ?? 0;
    out.push({ word: run[0], end: start + run[0].length });
    if (!/[A-Z]|\d[a-z]/u.test(run[0])) continue; // an all-lower-case run has no parts
    const parts = [...run[0].matchAll(/[A-Z]?[a-z]+\d*|[A-Z]+(?![a-z])\d*|\d+/gu)];
    if (parts.length > 1)
      for (const part of parts) out.push({ word: part[0], end: start + (part.index ?? 0) + part[0].length });
  }
  return out;
}

/** The rule each hit in one text broke, by line (1-based). Pure: the text and the lists in, rule names out. */
export function hitsIn(text: string, hashes: ReadonlySet<string>): { line: number; rule: string }[] {
  const found: { at: number; rule: string }[] = [];
  for (const { word, end } of wordsOf(text))
    if (word.length >= 3 && listed(word, hashes) && !OWN_ADDRESS.test(text.slice(end, end + 40)))
      found.push({ at: end, rule: 'listed-name' });
  if (text.includes('ip-'))
    for (const m of text.matchAll(HOST_SHAPE))
      if (!INVENTED_HOSTS.has(m[0])) found.push({ at: m.index ?? 0, rule: 'host-name-shape' });
  if (text.includes('AMER-'))
    for (const m of text.matchAll(LAPTOP_SHAPE)) found.push({ at: m.index ?? 0, rule: 'laptop-name-shape' });
  if (found.length === 0) return [];
  found.sort((x, y) => x.at - y.at);
  const lineOf = (at: number): number => {
    let n = 1;
    for (let i = text.indexOf('\n'); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) n += 1;
    return n;
  };
  return found.map(hit => ({ line: lineOf(hit.at), rule: hit.rule }));
}

/**
 * Judge every file: a file over its allowance is one finding per hit past it; a file UNDER its allowance is one finding
 * ("lower the number"), so the allowance only ever goes down; an allowance for a file that is not judged is one finding.
 * Every finding names file, line and rule only.
 */
export function judge(files: ReadonlyMap<string, string>, lists: RealNameLists): Finding[] {
  return judgeHits(new Map([...files].map(([path, text]) => [path, hitsIn(text, lists.hashes)] as const)), lists);
}

/** The same judgement over hits already found (a caller may cache them by file bytes). */
export function judgeHits(
  found: ReadonlyMap<string, readonly { line: number; rule: string }[]>,
  lists: RealNameLists,
): Finding[] {
  const findings: Finding[] = [];
  for (const [path, hits] of found) {
    const allowed = lists.allow.get(path) ?? 0;
    for (const hit of hits.slice(allowed))
      findings.push({
        check: NAME,
        where: `${path}:${hit.line}`,
        message: `a real name (rule: ${hit.rule}); use an invented one. The name is not printed on purpose: logs are public.`,
      });
    if (hits.length < allowed)
      findings.push({
        check: NAME,
        where: path,
        message: `the allowance in ${ALLOW_FILE} is ${allowed} but the file holds ${hits.length} (rule: allowance-too-high); lower the number.`,
      });
  }
  for (const path of lists.allow.keys())
    if (!found.has(path))
      findings.push({
        check: NAME,
        where: path,
        message: `the allowance in ${ALLOW_FILE} names a file that is not judged (rule: allowance-stale); remove the entry.`,
      });
  return findings;
}

function listFiles(root: string): string[] {
  const tracked = Bun.spawnSync(['git', '-C', root, 'ls-files', '-z']);
  if (tracked.exitCode === 0 && tracked.stdout.length > 0) return tracked.stdout.toString().split('\0').filter(Boolean);
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED_FOLDERS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(root, full));
    }
  };
  walk(root);
  return out;
}

export interface LoadedLists extends RealNameLists {
  /** Why a list cannot be used; a check with any problem is RED, never green. */
  readonly problems: readonly string[];
}

/** Read both lists. A missing, unreadable, empty or malformed list is a problem, not an empty list: no list must never mean green. */
export function readLists(root: string): LoadedLists {
  const problems: string[] = [];
  const read = (file: string): Record<string, unknown> | undefined => {
    const path = join(root, file);
    if (!existsSync(path)) {
      problems.push(`no list: ${file} is missing (rule: no-list)`);
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      /* falls through to the problem below */
    }
    problems.push(`no list: ${file} cannot be read as a JSON object (rule: no-list)`);
    return undefined;
  };
  const hashFile = read(HASHES_FILE);
  const allowFile = read(ALLOW_FILE);
  const hashes = Array.isArray(hashFile?.hashes) ? (hashFile.hashes as unknown[]) : undefined;
  if (
    hashFile !== undefined &&
    (hashes === undefined ||
      hashes.length === 0 ||
      !hashes.every(h => typeof h === 'string' && /^[0-9a-f]{12}$/u.test(h)))
  )
    problems.push(`no list: ${HASHES_FILE} holds no usable hash (rule: no-list)`);
  const allow = allowFile?.allow;
  const allowOk =
    allow !== null &&
    typeof allow === 'object' &&
    !Array.isArray(allow) &&
    Object.values(allow as object).every(n => Number.isInteger(n) && (n as number) > 0);
  if (allowFile !== undefined && !allowOk)
    problems.push(`no list: ${ALLOW_FILE} holds no usable allowance (rule: no-list)`);
  return {
    hashes: new Set(typeof hashes?.[0] === 'string' ? (hashes as string[]) : []),
    allow: new Map(allowOk ? Object.entries(allow as Record<string, number>) : []),
    problems,
  };
}

export function readFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of listFiles(root)) {
    if (BINARY.test(path) || NOT_JUDGED.test(path) || path === HASHES_FILE || path === ALLOW_FILE) continue;
    const full = join(root, path);
    try {
      if (!statSync(full).isFile() || statSync(full).size > MAX_FILE_BYTES) continue;
      const text = readFileSync(full, 'utf8');
      if (!text.includes('\0')) files.set(path, text);
    } catch {
      /* an unreadable file is not judged */
    }
  }
  return files;
}
