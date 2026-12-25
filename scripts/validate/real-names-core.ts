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
 * across a split the tokenizer does not make (`kirinbox` as one run of letters); a name inside a binary, an image or a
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

export const hashWord = (word: string): string =>
  createHash('sha256').update(word.toLowerCase()).digest('hex').slice(0, HASH_LENGTH);

/** Files that are generated or are the licence itself: release notes quote the repository's own address, a lock file lists packages. */
const NOT_JUDGED = /^(Changelog[^/]*|CHANGELOG[^/]*|LICENSE[^/]*|COPYING[^/]*|bun\.lock|Casks\/.*)$/u;
/** The repository's own address, and the forks it depends on, name their owner on purpose: the owner word is followed by one of these. */
const OWN_ADDRESS = /^\\?\/+(?:ferretry|litert-torch|durian-markdown)\b/iu;

/** The words of a line with where each starts: each run of letters and digits, and each camelCase part of a run. */
export function wordsOf(line: string): { word: string; end: number }[] {
  const out: { word: string; end: number }[] = [];
  for (const run of line.matchAll(/[A-Za-z0-9]+/gu)) {
    const start = run.index ?? 0;
    out.push({ word: run[0], end: start + run[0].length });
    const parts = [...run[0].matchAll(/[A-Z]?[a-z]+\d*|[A-Z]+(?![a-z])\d*|\d+/gu)];
    if (parts.length > 1)
      for (const part of parts) out.push({ word: part[0], end: start + (part.index ?? 0) + part[0].length });
  }
  return out;
}

/** The rule each hit in one text broke, by line (1-based). Pure: the text and the lists in, rule names out. */
export function hitsIn(text: string, hashes: ReadonlySet<string>): { line: number; rule: string }[] {
  const hits: { line: number; rule: string }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (const { word, end } of wordsOf(line))
      if (hashes.has(hashWord(word)) && !OWN_ADDRESS.test(line.slice(end)))
        hits.push({ line: i + 1, rule: 'listed-name' });
    for (const host of line.match(HOST_SHAPE) ?? [])
      if (!INVENTED_HOSTS.has(host)) hits.push({ line: i + 1, rule: 'host-name-shape' });
    for (const _ of line.match(LAPTOP_SHAPE) ?? []) hits.push({ line: i + 1, rule: 'laptop-name-shape' });
  }
  return hits;
}

/** Judge every file: a file over its allowance is one finding per hit past it, naming file, line and rule only. */
export function judge(files: ReadonlyMap<string, string>, lists: RealNameLists): Finding[] {
  const findings: Finding[] = [];
  for (const [path, text] of files) {
    const hits = hitsIn(text, lists.hashes);
    const allowed = lists.allow.get(path) ?? 0;
    for (const hit of hits.slice(allowed))
      findings.push({
        check: NAME,
        where: `${path}:${hit.line}`,
        message: `a real name (rule: ${hit.rule}); use an invented one. The name is not printed on purpose: logs are public.`,
      });
  }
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

export function readLists(root: string): RealNameLists {
  const read = (file: string): unknown => {
    const path = join(root, file);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  };
  const hashes = (read(HASHES_FILE) as { hashes?: string[] }).hashes ?? [];
  const allow = (read(ALLOW_FILE) as { allow?: Record<string, number> }).allow ?? {};
  return { hashes: new Set(hashes), allow: new Map(Object.entries(allow)) };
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
