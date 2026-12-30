// Refuses an ADDED line that equals a line of one of the person's own files (their agent instructions, settings, hooks,
// shell start files). The repo is public; a copy of a home file must never reach it, however the commit was made.
// The same rule holds for the lines of a commit message, a tag message and the NAME of a pushed ref: they are public too.
//
// NEVER LEAKS. The guard holds the home lines in memory only: no line, no hash and no temp file is ever written, and a
// refusal names the repo file, its line number and the home FILE, never the line. Candidate lines go to `git grep` on
// STDIN, never as an argument (an argument shows in a process list).
//
// GAP, said openly: a changed or shortened sentence passes. It catches copies, not paraphrases.
// GAP: `git push` with several refs at once is judged by the hook for the FIRST ref only (pre-commit hands a pre-push hook
// one ref); the repo's own tools push one ref per call. `--push` judges every line git gives it, for a caller that reads them.
//
// Exit: 0 clean (or no home files at all) · 1 a copy found · 2 cannot judge (no readable home file, git failed, bad usage).
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const MIN_LETTERS = 25;
/** A home file over this is `not compared`; so is a repo line over MAX_LINE (a minified blob is nobody's typed line). */
export const MAX_HOME_FILE = 4 * 1024 * 1024;
export const MAX_LINE = 20_000;
const ZERO = /^0+$/u;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** The lookups of one line: itself trimmed, and without a leading diff `+`/`>` or list marker (a copy inside a patch or a list). */
export const forms = (raw: string): string[] => {
  const trimmed = raw.replace(/\r$/u, '').trim();
  if (trimmed.length < MIN_LETTERS) return [];
  const stripped = trimmed
    .replace(/^[+>]+\s*/u, '')
    .replace(/^(?:[-*]|\d+[.)])\s+/u, '')
    .trim();
  return stripped !== trimmed && stripped.length >= MIN_LETTERS ? [trimmed, stripped] : [trimmed];
};

const letters = (text: string): number => {
  let count = 0;
  for (const char of text) if (/\p{L}/u.test(char)) count += 1;
  return count;
};

export interface HomeLines {
  /** form -> label of the first home file that holds it (`~/.zshrc`). */
  readonly lines: ReadonlyMap<string, string>;
  /** Home files that exist but were not compared, with the reason. */
  readonly notCompared: readonly { readonly label: string; readonly why: string }[];
  readonly existing: number;
  readonly read: number;
}

const FIXED = [
  '.claude/CLAUDE.md',
  '.codex/AGENTS.md',
  '.codex/config.toml',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.profile',
  '.config/fish/config.fish',
];
/** Folders whose files count: [folder, depth]. v4 keeps instructions under components/, v5 beside the config. */
const FOLDERS: readonly (readonly [string, number])[] = [
  ['.claude/hooks', 3],
  ['.ferretry/config/components/instructions', 1],
  ['.ferretry5/config/instructions', 1],
  ['.ferretry5/config/codex/hooks', 1],
];

/** A folder that is there but cannot be read is named, not passed in silence (a missing one is simply not there). */
const refuse = (error: unknown, dir: string, bad: string[]): void => {
  if ((error as { code?: string }).code !== 'ENOENT') bad.push(dir);
};

const listFolder = (dir: string, depth: number, seen: Set<string>, bad: string[]): string[] => {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch (error) {
    refuse(error, dir, bad);
    return [];
  }
  if (seen.has(real)) return [];
  seen.add(real);
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch (error) {
    refuse(error, dir, bad);
    return [];
  }
  const out: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(path);
    } catch {
      out.push(path); // a dangling link: exists, cannot be read
      continue;
    }
    if (stat.isDirectory()) {
      if (depth > 1) out.push(...listFolder(path, depth - 1, seen, bad));
    } else out.push(path);
  }
  return out;
};

/** Every home file the guard looks at, as absolute paths. Missing ones are not listed. */
export const homeFiles = (home: string): { files: string[]; bad: string[] } => {
  const files: string[] = [];
  const bad: string[] = [];
  for (const rel of FIXED) {
    const path = join(home, rel);
    try {
      lstatSync(path);
      files.push(path);
    } catch {
      /* missing: skipped */
    }
  }
  try {
    for (const name of readdirSync(join(home, '.claude')).sort())
      if (/^settings.*\.json$/u.test(name)) files.push(join(home, '.claude', name));
  } catch {
    /* no folder */
  }
  const seen = new Set<string>();
  for (const [folder, depth] of FOLDERS) files.push(...listFolder(join(home, folder), depth, seen, bad));
  return { files, bad };
};

/** Reads every home file once into memory. Pure of side effects but reading. */
export const loadHome = (home: string): HomeLines => {
  const lines = new Map<string, string>();
  const notCompared: { label: string; why: string }[] = [];
  let existing = 0;
  let read = 0;
  const listed = homeFiles(home);
  for (const dir of listed.bad) {
    existing += 1;
    notCompared.push({
      label: dir.startsWith(`${home}/`) ? `~/${dir.slice(home.length + 1)}` : dir,
      why: 'cannot be read',
    });
  }
  for (const path of listed.files) {
    existing += 1;
    const label = path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
    let text: string;
    try {
      const stat = statSync(path);
      if (!stat.isFile()) {
        notCompared.push({ label, why: 'not a file' });
        continue;
      }
      if (stat.size > MAX_HOME_FILE) {
        notCompared.push({ label, why: 'too large' });
        continue;
      }
      const buffer = readFileSync(path);
      if (buffer.includes(0)) {
        notCompared.push({ label, why: 'binary' });
        continue;
      }
      text = buffer.toString('utf8');
    } catch {
      notCompared.push({ label, why: 'cannot be read' });
      continue;
    }
    read += 1;
    for (const raw of text.split('\n')) {
      if (raw.length > MAX_LINE) continue;
      for (const form of forms(raw)) if (!lines.has(form) && letters(form) >= MIN_LETTERS) lines.set(form, label);
    }
  }
  return { lines, notCompared, existing, read };
};

export const MIN_NAME = 4;

/** What a name is compared as: lower case, and a space, `-`, `_` or `.` between words all the same (a label `Zebrafish Main` and a file `zebrafish-main.json`). */
export const canon = (text: string): string => text.toLowerCase().replace(/[\s_.-]+/gu, ' ');

/** The value after `label:`: quoted (`"` or `'`) or plain up to a comment. Nothing else of the line is kept. */
const fieldValue = (rest: string): string | undefined => {
  const text = rest.trim();
  if (text.startsWith('"')) return /^"((?:[^"\\]|\\.)*)"/u.exec(text)?.[1]?.replace(/\\(["\\])/gu, '$1');
  if (text.startsWith("'")) return /^'((?:[^']|'')*)'/u.exec(text)?.[1]?.replace(/''/gu, "'");
  const plain = text.replace(/[ \t]+#.*$/u, '').trim();
  return plain === '' ? undefined : plain;
};

/**
 * The names a login or runtime file gives itself. The real files hold `label:` (the name a person typed and sees; `LoginFileSchema` and
 * `RuntimeFileSchema` in packages/plugins/{logins,runtimes}/contract); `name:` is kept for any file that has one. Top-level keys only.
 */
const nameFields = (text: string): string[] =>
  [...text.matchAll(/^(?:label|name):(.*)$/gmu)]
    .map(found => fieldValue(found[1] ?? ''))
    .filter((value): value is string => value !== undefined);

/** Where the logins and runtimes of both homes (version 4 and 5) keep one file each. */
const NAME_FOLDERS = [
  '.ferretry/config/logins',
  '.ferretry/config/runtimes',
  '.ferretry5/config/logins',
  '.ferretry5/config/tool-logins',
  '.ferretry5/config/runtimes',
];

/**
 * The names of the person's logins and runtimes, read at run time: a file's own name and its `name:` field, nothing else of a file. A
 * file that looks like a credential (`cred`, `token`, `secret`, `auth` in its name) is not read and not named. Kept in memory only.
 */
export const loadNames = (home: string): string[] => {
  const names = new Set<string>();
  const add = (raw: string | undefined): void => {
    const text = raw === undefined ? undefined : canon(raw.trim()).trim();
    if (text === undefined || text.length < MIN_NAME || text.length > 80 || /\p{Cc}/u.test(text)) return;
    if (
      (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < MIN_NAME ||
      /^\d+$/u.test(text) ||
      ['null', 'true', 'false'].includes(text)
    )
      return;
    names.add(text);
  };
  for (const folder of NAME_FOLDERS) {
    let entries: string[];
    try {
      entries = readdirSync(join(home, folder));
    } catch {
      continue; // no such folder: another version, another computer
    }
    for (const entry of entries) {
      if (/cred|token|secret|auth/iu.test(entry)) continue;
      add(entry.replace(/\.(?:ya?ml|json|toml)$/u, ''));
      if (!/\.ya?ml$/u.test(entry)) continue;
      try {
        const path = join(home, folder, entry);
        if (statSync(path).size <= 65_536) for (const value of nameFields(readFileSync(path, 'utf8'))) add(value);
      } catch {
        /* unreadable: its own name stays */
      }
    }
  }
  return [...names];
};

/** One whole-word, case-insensitive match for any of the names (a name inside a longer word does not match). */
export const nameRegex = (names: readonly string[]): RegExp | undefined =>
  names.length === 0
    ? undefined
    : new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${[...names]
          .sort((a, b) => b.length - a.length)
          .map(name => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ /gu, '[\\s_.-]+'))
          .join('|')})(?![\\p{L}\\p{N}])`,
        'iu',
      );

/** Every different name a line holds, lower case (the line is never kept). */
export const namesIn = (text: string, names: RegExp): string[] => [
  ...new Set([...text.matchAll(new RegExp(names.source, 'giu'))].map(found => canon(found[0]))),
];

/** Where a made-up key belongs to the story: scenes, fixtures, tests and docs. A key-shaped line elsewhere is not looked at. */
export const KEY_PATH =
  /(?:^|\/)(?:tests?|__tests__|fixtures?|scenes?|docs?|testing|realworld|mocks?)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\.mdx?$/u;
/** A line that says it is pretend is not a finding: write `sk-example-not-a-key`. */
const PRETEND = /example|fake|not-a-key|notakey/iu;
/** The usual beginnings of a real key or token. */
const KEY_SHAPES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/u,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/u,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u,
];

const entropy = (text: string): number => {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
};

/**
 * Whether a line holds key-shaped text that does not say it is pretend: a usual key beginning (sk-, ghp_, xoxb-, AKIA, a JWT) or a
 * run of 32 or more letters, digits, - or _ that mixes upper case, lower case and digits and is not an ordinary word (entropy 4 bits a
 * character or more; a hex string is a hash, not a key). Pure; never returns the text.
 */
export const keyShaped = (text: string): boolean => {
  // The mark must stand in the key itself: `api.example.com` elsewhere on the line says nothing about the key.
  for (const shape of KEY_SHAPES)
    for (const found of text.matchAll(new RegExp(shape.source, 'gu'))) if (!PRETEND.test(found[0])) return true;
  for (const run of text.match(/[A-Za-z0-9_-]{32,}/gu) ?? []) {
    if (PRETEND.test(run)) continue;
    if (/^[0-9a-f]+$/u.test(run) || /^[0-9A-F]+$/u.test(run)) continue;
    if (!/[a-z]/u.test(run) || !/[A-Z]/u.test(run) || !/\d/u.test(run)) continue;
    if (entropy(run) >= 4) return true;
  }
  return false;
};

export interface KeyWarning {
  readonly commit: string;
  readonly path: string;
  readonly line: number;
  /** The trimmed line. Kept in memory for the base check; never printed. */
  readonly form: string;
}

export interface Warning {
  readonly commit: string;
  readonly path: string;
  /** 0 = the file's own name */
  readonly line: number;
  /** The matched name, lower case. Kept in memory for the base check; never printed. */
  readonly name: string;
}

/** What a hit stands in. A file line has the repo path; the rest have a fixed word, so the refusal never repeats the text. */
export const MESSAGE = 'commit-message';
export const TAG_MESSAGE = 'tag-message';
export const REF_NAME = 'ref-name';
export const MAX_FILE_ADDED = 200_000;

export interface Hit {
  /** The commit (or, for the staged change and a message file, the tree) the line belongs to: the one-line escape names it. */
  readonly commit: string;
  readonly path: string;
  readonly line: number;
  readonly label: string;
  /** The form that matched. Kept in memory for the base check; never printed. */
  readonly form: string;
}

export interface NotCompared {
  readonly path: string;
  readonly why: string;
}

export interface ScanResult {
  readonly hits: Hit[];
  readonly notCompared: NotCompared[];
  readonly warnings: Warning[];
  readonly keys: KeyWarning[];
}

const unquote = (text: string): string =>
  text.startsWith('"') && text.endsWith('"')
    ? text.slice(1, -1).replace(/\\(["\\])/gu, '$1')
    : text.replace(/\t.*$/u, '');

export interface Scanner {
  push: (line: string) => void;
  finish: () => ScanResult;
}

/**
 * Reads `git log -p --cc` / `git diff` output line by line and collects every ADDED line that a home file holds. A merge counts
 * only lines no parent has (the `++` columns of a combined diff). One pass, one Map lookup per added line, no process per line.
 * What it cannot compare is collected, not passed in silence: a binary file, a file with more added lines than MAX_FILE_ADDED, and
 * any path with a line over MAX_LINE characters.
 */
export const createScanner = (home: ReadonlyMap<string, string>, names?: RegExp): Scanner => {
  const hits: Hit[] = [];
  const warnings: Warning[] = [];
  const keys: KeyWarning[] = [];
  const warn = (path: string, line: number, text: string): void => {
    if (names === undefined) return;
    for (const name of namesIn(text, names)) warnings.push({ commit, path, line, name });
  };
  const skipped = new Map<string, NotCompared>();
  const skip = (path: string, why: string): void => {
    skipped.set(`${path}\0${why}`, { path, why });
  };
  let commit = '';
  let path = '';
  let headerPath = '';
  let inHunk = false;
  let columns = 1;
  let next = 0;
  let added = 0;
  let tooMany = false;
  const push = (line: string): void => {
    if (!inHunk || !/^[-+ \\]/u.test(line)) {
      if (line.startsWith('commit ')) {
        commit = line.slice(7).trim();
        inHunk = false;
        return;
      }
      if (line.startsWith('diff ')) {
        inHunk = false;
        path = '';
        added = 0;
        tooMany = false;
        const combined = /^diff --(?:cc|combined) (.*)$/u.exec(line);
        headerPath = combined?.[1] === undefined ? '' : unquote(combined[1]);
        return;
      }
      if (line.startsWith('@@')) {
        const header = /^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)/u.exec(line);
        columns = (header?.[1]?.length ?? 2) - 1;
        next = Number(header?.[2] ?? 0);
        inHunk = true;
        return;
      }
      if (!inHunk && line.startsWith('+++ ')) {
        const name = unquote(line.slice(4));
        path = name === '/dev/null' ? '' : name.replace(/^b\//u, '');
        if (path !== '') warn(path, 0, path);
        return;
      }
      if (!inHunk && (line.startsWith('Binary files ') || line === 'GIT binary patch')) {
        const named = /^Binary files .* and b\/(.*) differ$/u.exec(line);
        const target = named?.[1] === undefined ? headerPath : unquote(named[1]);
        if (target !== '') skip(target, 'binary');
      }
      return;
    }
    if (line.startsWith('\\')) return;
    const marks = line.slice(0, columns);
    if (marks.includes('-')) return; // removed from a parent: not in the result
    const number = next;
    next += 1;
    if (marks !== '+'.repeat(columns) || path === '' || tooMany) return; // context, a line a parent already has, or a skipped file
    added += 1;
    if (added > MAX_FILE_ADDED) {
      tooMany = true;
      skip(path, `over ${MAX_FILE_ADDED} added lines`);
      return;
    }
    const text = line.slice(columns);
    if (text.length > MAX_LINE) {
      skip(path, `a line over ${MAX_LINE} characters`);
      return;
    }
    warn(path, number, text);
    for (const form of forms(text)) {
      const label = home.get(form);
      if (label !== undefined) {
        hits.push({ commit, path, line: number, label, form });
        return; // a copy of a home line is red already: no second word about the same line
      }
    }
    if (KEY_PATH.test(path) && keyShaped(text)) keys.push({ commit, path, line: number, form: text.trim() });
  };
  return { push, finish: () => ({ hits, notCompared: [...skipped.values()], warnings, keys }) };
};

export const scanDiff = (diff: Iterable<string>, home: ReadonlyMap<string, string>, names?: RegExp): ScanResult => {
  const scanner = createScanner(home, names);
  for (const line of diff) scanner.push(line);
  return scanner.finish();
};

/**
 * The lines of a commit or tag message that a home file holds. A `#` line counts: `git commit -m` and a tag keep it. Only a message FILE
 * (the editor's text, before git cleans it) skips them, and stops at the scissors line of `git commit -v`, which git drops too.
 */
export const scanMessage = (
  text: string,
  home: ReadonlyMap<string, string>,
  commit: string,
  path: string,
  skipComments = false,
): Hit[] => {
  const hits: Hit[] = [];
  const rows = text.split('\n');
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? '';
    if ((skipComments && row.startsWith('#')) || row.length > MAX_LINE) continue;
    for (const form of forms(row)) {
      const label = home.get(form);
      if (label !== undefined) {
        hits.push({ commit, path, line: index + 1, label, form });
        break;
      }
    }
  }
  return hits;
};

/** The lines of a message that hold the name of a login or runtime (never the name itself). */
export const scanMessageNames = (
  text: string,
  names: RegExp,
  commit: string,
  path: string,
  skipComments = false,
): Warning[] => {
  const warnings: Warning[] = [];
  const rows = text.split('\n');
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? '';
    if ((skipComments && row.startsWith('#')) || row.length > MAX_LINE) continue;
    for (const name of namesIn(row, names)) warnings.push({ commit, path, line: index + 1, name });
  }
  return warnings;
};

/** What a name is compared as: letters and digits only, lower case (`fix/never-leave-a-half-finished-sentence` equals the sentence). */
export const nameKey = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Home lines as name keys, for the names of pushed refs. Built only when a name is to be checked. */
export const homeNameKeys = (home: ReadonlyMap<string, string>): Map<string, string> => {
  const keys = new Map<string, string>();
  for (const [form, label] of home) {
    const key = nameKey(form);
    if (key.length >= MIN_LETTERS && !keys.has(key)) keys.set(key, label);
  }
  return keys;
};

/** The home file a ref name copies (the whole name equals, holds or sits inside a home line), else undefined. */
export const nameHit = (name: string, keys: ReadonlyMap<string, string>): string | undefined => {
  const key = nameKey(name.replace(/^refs\/(?:heads|tags|remotes)\//u, ''));
  if (key.length < MIN_LETTERS) return undefined;
  for (const [home, label] of keys) if (home.includes(key) || key.includes(home)) return label;
  return undefined;
};

export interface Allowed {
  readonly id: string;
  readonly path: string;
  readonly line: number;
}

/**
 * Splits a `FY_HOME_CONTENT_OK` value into `<commit>:<path>:<line>` entries (comma or space separated). The commit is a hex prefix of
 * 7 to 40 characters, so an entry ends by itself with the commit it was given for: it can stay exported in a shell and still lets
 * nothing later through. (For the staged change and a message file the id is the staged tree.)
 */
export const parseAllowed = (value: string | undefined): Allowed[] =>
  (value ?? '')
    .split(/[\s,]+/u)
    .filter(entry => entry !== '')
    .flatMap(entry => {
      const match = /^([0-9a-f]{7,40}):(.+):(\d+)$/u.exec(entry);
      const line = Number(match?.[3]);
      return match?.[1] !== undefined && match[2] !== undefined && line > 0
        ? [{ id: match[1], path: match[2], line }]
        : [];
    });

/** Drops the hits whose line the base already has (compared trimmed, in memory). `baseLines` are raw lines of base files. */
export const withoutBase = (hits: readonly Hit[], baseLines: Iterable<string>): Hit[] => {
  const present = new Set<string>();
  for (const raw of baseLines) for (const form of forms(raw)) present.add(form);
  return hits.filter(hit => !present.has(hit.form));
};

// ---- git side ------------------------------------------------------------------------------------------------------

const GIT = ['git', '-c', 'core.quotepath=off', '-c', 'diff.renames=false', '-c', 'diff.noprefix=false'];
const DIFF_FLAGS = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '-U0',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    let at = rest.indexOf('\n');
    let start = 0;
    while (at !== -1) {
      yield rest.slice(start, at);
      start = at + 1;
      at = rest.indexOf('\n', start);
    }
    rest = rest.slice(start);
  }
  rest += decoder.decode();
  if (rest !== '') yield rest;
}

const spawnGit = (args: string[], stdin?: string) =>
  Bun.spawn([...GIT, ...args], {
    stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });

const gitLines = async (args: string[], stdin?: string): Promise<{ lines: string[]; code: number }> => {
  const child = spawnGit(args, stdin);
  const lines: string[] = [];
  for await (const line of linesOf(child.stdout)) lines.push(line);
  return { lines, code: await child.exited };
};

const gitText = async (args: string[]): Promise<{ text: string; code: number }> => {
  const child = spawnGit(args);
  const text = await new Response(child.stdout).text();
  return { text, code: await child.exited };
};

/** Streams the diff through the scanner: nothing is held but the hits. */
const gitScan = async (args: string[], home: ReadonlyMap<string, string>, names?: RegExp): Promise<ScanResult> => {
  const child = spawnGit(args);
  const scanner = createScanner(home, names);
  for await (const line of linesOf(child.stdout)) scanner.push(line);
  const code = await child.exited;
  if (code !== 0) throw new Error(`git ${args[0] ?? ''} failed (exit ${code})`);
  return scanner.finish();
};

/** The base files' lines: ONE `git grep` over the base trees, patterns on stdin, no -x (the base line may be indented). */
const baseLinesOf = async (trees: readonly string[], forms_: readonly string[]): Promise<string[]> => {
  if (trees.length === 0 || forms_.length === 0) return [];
  const { lines, code } = await gitLines(
    ['grep', '-h', '-F', '-I', '--no-color', '-f', '-', ...trees, '--'],
    `${forms_.join('\n')}\n`,
  );
  if (code > 1) throw new Error(`git grep failed (exit ${code})`);
  return lines;
};

/** Which of the names stand anywhere in the base trees (an ordinary word of the product): one `git grep -o`, names on stdin. */
const namesInBase = async (trees: readonly string[], names: readonly string[]): Promise<Set<string>> => {
  if (trees.length === 0 || names.length === 0) return new Set();
  // A name stands in the base when its words appear in a file, written with a space, `-`, `_` or `.` between them, or in a path.
  const patterns = [...new Set(names.flatMap(name => [' ', '-', '_', '.'].map(sep => name.replaceAll(' ', sep))))];
  const { lines, code } = await gitLines(
    ['grep', '-o', '-h', '-w', '-i', '-F', '-I', '--no-color', '-f', '-', ...trees, '--'],
    `${patterns.join('\n')}\n`,
  );
  if (code > 1) throw new Error(`git grep failed (exit ${code})`);
  const found = new Set(lines.map(line => canon(line.trim())));
  const missing = names.filter(name => !found.has(name));
  const first = trees[0];
  const asPath = missing.length === 0 || first === undefined ? undefined : nameRegex(missing);
  if (asPath !== undefined && first !== undefined) {
    const listed = await gitLines(['ls-tree', '-r', '--name-only', first]);
    if (listed.code !== 0) throw new Error(`git ls-tree failed (exit ${listed.code})`);
    for (const path of listed.lines) for (const name of namesIn(path, asPath)) found.add(name);
  }
  return found;
};

const isCommit = async (rev: string): Promise<boolean> =>
  (await gitLines(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).code === 0;

/** The commits a log would show and the public commits they stand on (the base), from tips and exclusions. */
const boundary = async (tips: readonly string[], exclude: readonly string[]): Promise<string[]> => {
  const { lines, code } = await gitLines(['rev-list', '--boundary', ...tips, '--not', ...exclude]);
  if (code !== 0) throw new Error(`git rev-list failed (exit ${code})`);
  return lines.filter(line => line.startsWith('-')).map(line => line.slice(1));
};

const logArgs = (tips: readonly string[], exclude: readonly string[]): string[] => [
  'log',
  '-p',
  '--cc',
  '--format=commit %H',
  ...DIFF_FLAGS,
  ...tips,
  '--not',
  ...exclude,
];

export interface Judgement {
  readonly hits: Hit[];
  readonly allowed: Hit[];
  readonly unusedAllowed: Allowed[];
  readonly notCompared: NotCompared[];
  /** A name of one of the person's logins or runtimes stands here: a warning, never red. */
  readonly warnings: Warning[];
  /** Key-shaped text that does not say it is pretend: a warning, never red. */
  readonly keys: KeyWarning[];
  /** Names that must not be printed: those that do NOT stand in the base. Kept in memory for the printing; never printed. */
  readonly hide: string[];
  /** The look-up of names in the base failed: the warnings may name ordinary words. */
  readonly notChecked: boolean;
}

const judge = (
  found: Hit[],
  notCompared: NotCompared[],
  warnings: Warning[],
  allowEnv: string | undefined,
): Judgement => {
  const allow = parseAllowed(allowEnv);
  const used = new Set<number>();
  const hits: Hit[] = [];
  const allowed: Hit[] = [];
  for (const hit of found) {
    const index = allow.findIndex(
      entry => hit.commit.startsWith(entry.id) && entry.path === hit.path && entry.line === hit.line,
    );
    if (index === -1) hits.push(hit);
    else {
      used.add(index);
      allowed.push(hit);
    }
  }
  return {
    hits,
    allowed,
    unusedAllowed: allow.filter((_, index) => !used.has(index)),
    notCompared,
    warnings,
    keys: [],
    hide: [],
    notChecked: false,
  };
};

interface Sources {
  /** git arguments of the diff to read (staged diff, a log, a tree diff); none for a message file alone */
  readonly diff?: string[];
  /** the commits the base is read from */
  readonly base: () => Promise<string[]>;
  /** git arguments that list the messages of the commits of the range, NUL separated: `<sha>\n<message>` */
  readonly messages?: string[];
  /** a commit message file (the commit-msg hook, server-commit.sh) */
  readonly messageFile?: string;
  /** tag objects pushed: their messages are public too */
  readonly tags?: readonly string[];
  /** the names of the refs pushed */
  readonly refs?: readonly string[];
  /** the id of what has no commit yet (the staged tree): the one-line escape names it */
  readonly ownId?: () => Promise<string>;
}

const stagedTree = async (): Promise<string> => (await gitLines(['write-tree'])).lines[0] ?? '';

const staged = (): Sources => ({
  diff: ['diff', '--cached', ...DIFF_FLAGS],
  base: async () => {
    const heads = ['HEAD', 'MERGE_HEAD'];
    const found: string[] = [];
    for (const rev of heads) if (await isCommit(rev)) found.push(rev);
    return found;
  },
  ownId: stagedTree,
});

const messageFileSources = (path: string): Sources => ({
  base: staged().base,
  messageFile: path,
  ownId: stagedTree,
});

const range = (
  tips: readonly string[],
  exclude: readonly string[],
  extra: { tags?: readonly string[]; refs?: readonly string[] } = {},
): Sources => ({
  diff: logArgs(tips, exclude),
  base: () => boundary(tips, exclude),
  messages: ['log', '-z', '--format=%H%n%B', ...tips, '--not', ...exclude],
  ...extra,
});

const tree = async (rev: string, base: string | undefined): Promise<Sources> => {
  const from = base ?? EMPTY_TREE;
  const resolved = (await gitLines(['rev-parse', '--verify', '--quiet', `${rev}^{tree}`])).lines[0] ?? '';
  return {
    diff: ['diff', ...DIFF_FLAGS, from, rev],
    base: async () => (base === undefined ? [] : [base]),
    ownId: async () => resolved,
  };
};

/** One `<local ref> <local sha> <remote ref> <remote sha>` line per ref, as git feeds a pre-push hook. */
export const pushSources = async (stdin: string, remote: string): Promise<Sources | undefined> => {
  const tips: string[] = [];
  const tags: string[] = [];
  const refs: string[] = [];
  // git gives a remote NAME for `git push origin`, and the address itself for `git push <url>`: only a name can be asked what it has.
  const known = (await gitLines(['remote'])).lines;
  const exclude: string[] = [known.includes(remote) ? `--remotes=${remote}` : '--remotes'];
  for (const row of stdin.split('\n')) {
    const parts = row.trim().split(/\s+/u);
    if (parts.length < 4) continue;
    const [localRef, local, remoteRef, remoteSha] = parts as [string, string, string, string];
    if (ZERO.test(local)) continue; // a delete
    const named = (name: string): boolean => !/^[0-9a-f]{40}$/u.test(name);
    if (named(remoteRef)) refs.push(remoteRef);
    if (named(localRef) && !localRef.startsWith('refs/heads/')) refs.push(localRef);
    const kind = (await gitLines(['cat-file', '-t', local])).lines[0];
    if (kind !== 'commit' && kind !== 'tag')
      throw new Error(`a pushed ref points at ${kind ?? 'an object that is not here'}, which cannot be judged`);
    if (kind === 'tag') tags.push(local);
    if (!(await isCommit(local))) continue; // a tag of a tree, a note: no commit to read
    tips.push(local);
    if (!ZERO.test(remoteSha) && (await isCommit(remoteSha))) exclude.push(remoteSha);
  }
  if (tips.length === 0 && tags.length === 0 && refs.length === 0) return undefined;
  if (tips.length === 0) return { base: async () => [], tags, refs };
  return range(tips, exclude, { tags, refs });
};

const messageHits = async (
  sources: Sources,
  home: ReadonlyMap<string, string>,
  names: RegExp | undefined,
): Promise<{ hits: Hit[]; warnings: Warning[] }> => {
  const hits: Hit[] = [];
  const warnings: Warning[] = [];
  const read = (text: string, commit: string, path: string, skipComments = false): void => {
    hits.push(...scanMessage(text, home, commit, path, skipComments));
    if (names !== undefined) warnings.push(...scanMessageNames(text, names, commit, path, skipComments));
  };
  if (sources.messages !== undefined) {
    const { text, code } = await gitText(sources.messages);
    if (code !== 0) throw new Error(`git log failed (exit ${code})`);
    for (const chunk of text.split('\0')) {
      const at = chunk.indexOf('\n');
      const sha = (at === -1 ? chunk : chunk.slice(0, at)).trim();
      if (sha === '' || at === -1) continue;
      read(chunk.slice(at + 1), sha, MESSAGE);
    }
  }
  for (const first of sources.tags ?? []) {
    // A tag may point at another tag: every message on the chain is public, so every one is read (a loop is cut off).
    const seen = new Set<string>();
    let tag = first;
    while (tag !== '' && !seen.has(tag) && seen.size < 50) {
      seen.add(tag);
      const { text } = await gitText(['cat-file', 'tag', tag]);
      const body = text.indexOf('\n\n');
      if (body !== -1) read(text.slice(body + 2), tag, TAG_MESSAGE);
      const header = body === -1 ? text : text.slice(0, body);
      tag = /^type tag$/mu.test(header) ? (/^object ([0-9a-f]{40,64})$/mu.exec(header)?.[1] ?? '') : '';
    }
  }
  if (sources.messageFile !== undefined) {
    const own = (await sources.ownId?.()) ?? '';
    let written: string;
    try {
      written = readFileSync(sources.messageFile, 'utf8');
    } catch {
      throw new Error('the message file cannot be read'); // never the path: it may hold a name
    }
    read(written.split(/^# -+ >8 -+$/mu)[0] ?? '', own, MESSAGE, true);
  }
  return { hits, warnings };
};

const refHits = (sources: Sources, home: ReadonlyMap<string, string>): Hit[] => {
  if (sources.refs === undefined || sources.refs.length === 0) return [];
  const keys = homeNameKeys(home);
  const hits: Hit[] = [];
  for (const [index, name] of sources.refs.entries()) {
    const label = nameHit(name, keys);
    if (label !== undefined) hits.push({ commit: '', path: REF_NAME, line: index + 1, label, form: '' });
  }
  return hits;
};

export const judgeSources = async (
  sources: Sources,
  home: ReadonlyMap<string, string>,
  allowEnv: string | undefined,
  names: readonly string[] = [],
  homeTexts: readonly string[] = [],
): Promise<Judgement> => {
  const pattern = nameRegex(names);
  const found =
    sources.diff === undefined
      ? ({ hits: [], notCompared: [], warnings: [], keys: [] } satisfies ScanResult)
      : await gitScan(sources.diff, home, pattern);
  let kept: Hit[] = [];
  if (found.hits.length > 0) {
    const trees = await sources.base();
    const patterns = [...new Set(found.hits.map(hit => hit.form))];
    kept = withoutBase(found.hits, await baseLinesOf(trees, patterns));
  }
  const own = sources.ownId === undefined ? '' : await sources.ownId();
  const fromMessages = await messageHits(sources, home, pattern);
  const all = [...kept, ...fromMessages.hits, ...refHits(sources, home)].map(hit =>
    hit.commit === '' ? { ...hit, commit: own } : hit,
  );
  // A name that stands anywhere in the base tree is an ordinary word of the product, not a login of this person.
  let warnings = [...found.warnings, ...fromMessages.warnings];
  // What may be printed: a name that stands in the base is an ordinary word, so a path under it is shown; one that does not is hidden.
  // Only the newest base tree is asked (one `git grep`), and a look-up that fails says so instead of ending the run.
  const candidates =
    pattern === undefined
      ? []
      : [
          ...new Set([
            ...warnings.map(warning => warning.name),
            ...found.notCompared.flatMap(skipped => namesIn(skipped.path, pattern)),
            // the path of an exemption is printed back ("matched no line"), so its names are looked up too
            ...parseAllowed(allowEnv).flatMap(entry => namesIn(entry.path, pattern)),
            ...[...all.map(hit => hit.label), ...homeTexts].flatMap(text => namesIn(text, pattern)),
          ]),
        ];
  let inBase = new Set<string>();
  let notChecked = false;
  if (candidates.length > 0) {
    try {
      inBase = await namesInBase((await sources.base()).slice(0, 1), candidates);
    } catch {
      notChecked = true;
    }
  }
  warnings = warnings.filter(warning => !inBase.has(warning.name));
  const hide = candidates.filter(name => !inBase.has(name));
  const hideRe = nameRegex(hide);
  const hiddenPaths = [...new Set(all.filter(hit => hideRe?.test(hit.path)).map(hit => hit.path))].sort();
  const numbered = all.map(hit =>
    hideRe?.test(hit.path) ? { ...hit, path: `#${hiddenPaths.indexOf(hit.path) + 1}` } : hit,
  );
  // Lines the base already has do not count for a key-shaped line either (compared trimmed, in memory).
  let keys = found.keys;
  if (keys.length > 0) {
    const present = new Set(
      (await baseLinesOf(await sources.base(), [...new Set(keys.map(key => key.form))])).map(row => row.trim()),
    );
    keys = keys.filter(key => !present.has(key.form));
  }
  return { ...judge(numbered, found.notCompared, warnings, allowEnv), keys, hide, notChecked };
};

// ---- the command ---------------------------------------------------------------------------------------------------

const USAGE = `usage: no-home-content.sh <mode>
  --staged                         the staged change (pre-commit)
  --message-file <file>            a commit message (commit-msg hook, server-commit.sh)
  --range <base>..<tip>            every commit of the range: each commit's own added lines and its message
  --unpushed <remote> <rev>...     the commits of <rev>... that <remote> does not have
  --push <remote>                  the ref lines git gives a pre-push hook, on stdin (every ref; names and tag messages too)
  --pre-push-env                   the one ref pre-commit hands a pre-push hook (PRE_COMMIT_*)
  --tree <rev> [--base <rev>]      the net change from <base> (default: nothing) to <rev>
Refuses when an ADDED line, a commit or tag message line or a pushed ref name equals a line of your own files.
Exit 0 clean, 1 a copy found, 2 cannot judge.`;

const out = (text: string): void => {
  process.stderr.write(`${text}\n`);
};

/** The path of a file whose name holds one of the person's names: said as this, in every line of output. */
const HIDDEN = 'a file whose name holds one of your logins or runtimes';
let hideIn: RegExp | undefined;
const shown = (path: string): string => (hideIn?.test(path) ? HIDDEN : path);

/** A hit under a hidden path carries its number (`#1`), which the printed escape names too. */
const placeOf = (path: string): string => (path.startsWith('#') ? `${HIDDEN} ${path}` : shown(path));

const where = (hit: Hit): string =>
  `${placeOf(hit.path)}${hit.path === REF_NAME ? ` ${hit.line}` : `:${hit.line}`}${hit.commit === '' ? '' : ` (${hit.commit.slice(0, 10)})`}`;

const token = (hit: Hit): string => `${hit.commit.slice(0, 12)}:${hit.path}:${hit.line}`;

/**
 * What pre-commit hands a pre-push hook: ONE ref, in PRE_COMMIT_*. It sets no TO_REF for a commit without a parent or a push by address, so
 * then the tip is the local ref (a raw sha, a branch or a tag). Only a zero sha is a delete; nothing that says what is pushed cannot be
 * judged (exit 2), never "nothing to push". A pushed tag's message is judged. What ANY remote has is left out when the push is by address.
 */
const prePushEnv = async (): Promise<Sources | undefined> => {
  const to = process.env.PRE_COMMIT_TO_REF ?? '';
  const from = process.env.PRE_COMMIT_FROM_REF ?? '';
  const local = process.env.PRE_COMMIT_LOCAL_BRANCH ?? '';
  const remoteBranch = process.env.PRE_COMMIT_REMOTE_BRANCH ?? '';
  const remote = process.env.PRE_COMMIT_REMOTE_NAME ?? '';
  if ((to !== '' && ZERO.test(to)) || local === '(delete)') return undefined; // a delete
  const tip = to !== '' ? to : local;
  if (tip === '') throw new Error('the pre-push hook was given nothing that says what is pushed');
  const object = async (name: string): Promise<{ sha: string; kind: string | undefined }> => {
    const named = await gitLines(['rev-parse', '--verify', '--quiet', name]);
    const sha = named.lines[0] ?? '';
    return { sha, kind: named.code === 0 ? (await gitLines(['cat-file', '-t', sha])).lines[0] : undefined };
  };
  const { sha, kind } = await object(tip);
  if (kind !== 'commit' && kind !== 'tag')
    throw new Error(`what is pushed is ${kind ?? 'not an object here'}, which cannot be judged`);
  // A pushed tag's message is judged whichever of the two names pre-commit gave us holds the tag object.
  const own = local === '' ? undefined : await object(local);
  const tags = [
    ...new Set([kind === 'tag' ? sha : '', own?.kind === 'tag' ? own.sha : ''].filter(name => name !== '')),
  ];
  const known = (await gitLines(['remote'])).lines;
  const everywhere = known.includes(remote) ? [`--remotes=${remote}`] : ['--remotes'];
  const exclude = from !== '' && !ZERO.test(from) && (await isCommit(from)) ? [from, ...everywhere] : everywhere;
  const refs = [remoteBranch, local].filter(name => name !== '' && !/^[0-9a-f]{40}$/u.test(name));
  return range([sha], exclude, { tags, refs });
};

const run = async (argv: readonly string[]): Promise<number> => {
  const mode = argv[0];
  let sources: Sources | undefined | 'usage';
  try {
    sources = await choose(mode, argv);
  } catch (error) {
    out(`no-home-content: cannot judge: ${error instanceof Error ? error.message : 'git failed'}`);
    return 2;
  }
  if (sources === 'usage') {
    out(USAGE);
    return 2;
  }
  if (sources === undefined) return 0; // nothing to push
  return report(sources);
};

const choose = async (mode: string | undefined, argv: readonly string[]): Promise<Sources | undefined | 'usage'> => {
  let sources: Sources | undefined | 'usage';
  if (mode === '--staged') sources = staged();
  else if (mode === '--message-file' && argv[1] !== undefined) sources = messageFileSources(argv[1]);
  else if (mode === '--range' && argv[1]?.includes('..')) {
    const [base = '', tip = ''] = argv[1].split('..');
    sources = range([tip === '' ? 'HEAD' : tip], base === '' ? [] : [base]);
  } else if (mode === '--unpushed' && argv[1] !== undefined && argv.length > 2)
    sources = range(argv.slice(2), [`--remotes=${argv[1]}`]);
  else if (mode === '--push' && argv[1] !== undefined) sources = await pushSources(await Bun.stdin.text(), argv[1]);
  else if (mode === '--pre-push-env') sources = await prePushEnv();
  else if (mode === '--tree' && argv[1] !== undefined)
    sources = await tree(argv[1], argv[2] === '--base' ? argv[3] : undefined);
  else sources = 'usage';
  return sources;
};

const report = async (sources: Sources): Promise<number> => {
  const homePath = process.env.HOME ?? homedir();
  const home = loadHome(homePath);
  const names = loadNames(homePath);
  hideIn = nameRegex(names); // until the base has been asked, every name is hidden
  const sayHomeNotCompared = (): void => {
    for (const skipped of home.notCompared) out(`not compared: ${shown(skipped.label)} (${skipped.why})`);
  };
  if (home.existing === 0 && names.length === 0) {
    sayHomeNotCompared();
    return 0; // another person's computer, CI, a server: nothing to compare with
  }
  if (home.existing > 0 && home.read === 0) {
    sayHomeNotCompared();
    out(
      'no-home-content: none of your own files could be read, so nothing was compared. Fix the access, then run it again.',
    );
    return 2;
  }
  let result: Judgement;
  try {
    result = await judgeSources(
      sources,
      home.lines,
      process.env.FY_HOME_CONTENT_OK,
      names,
      home.notCompared.map(skipped => skipped.label),
    );
  } catch (error) {
    sayHomeNotCompared();
    out(`no-home-content: cannot judge: ${error instanceof Error ? error.message : 'git failed'}`);
    return 2;
  }
  hideIn = nameRegex(result.hide);
  sayHomeNotCompared();
  if (result.notChecked)
    out('names were not checked against the base (git failed): a warning below may name an ordinary word');
  const SHOWN = 30;
  for (const skipped of result.notCompared.slice(0, SHOWN))
    out(`not compared: ${shown(skipped.path)} (${skipped.why})`);
  if (result.notCompared.length > SHOWN) out(`not compared: ${result.notCompared.length - SHOWN} more file(s)`);
  if (result.notCompared.some(skipped => skipped.why === 'binary'))
    out(
      "not compared: a picture or other binary file is not read. For a picture the text that was drawn counts, so look at the scene's data it was drawn from.",
    );
  const seenPlaces = new Set<string>();
  const places = result.warnings.filter(warning => {
    const place = `${warning.commit}\0${warning.path}\0${warning.line}`;
    if (seenPlaces.has(place)) return false;
    seenPlaces.add(place);
    return true;
  });
  for (const warning of places.slice(0, SHOWN))
    out(
      `⚠️  ${warning.line > 0 ? `${shown(warning.path)}:${warning.line}` : 'a file name'}${warning.commit === '' ? '' : ` (${warning.commit.slice(0, 10)})`} holds the name of one of your logins or runtimes: is it a made-up one?`,
    );
  if (places.length > SHOWN) out(`⚠️  ${places.length - SHOWN} more place(s) hold such a name`);
  for (const key of result.keys.slice(0, SHOWN))
    out(
      `⚠️  ${shown(key.path)}:${key.line}${key.commit === '' ? '' : ` (${key.commit.slice(0, 10)})`} holds text shaped like a key or token and does not say example, fake or not-a-key: if it is made up, write sk-example-not-a-key; if it is real, stop: do not push, replace the key (the text is not shown)`,
    );
  if (result.keys.length > SHOWN) out(`⚠️  ${result.keys.length - SHOWN} more place(s) hold key-shaped text`);
  for (const hit of result.allowed) out(`allowed by FY_HOME_CONTENT_OK: ${token(hit)}`);
  for (const entry of result.unusedAllowed)
    out(`FY_HOME_CONTENT_OK entry ${entry.id}:${shown(entry.path)}:${entry.line} matched no line`);
  if (result.hits.length === 0) return 0;
  for (const hit of result.hits) out(`❌ ${where(hit)} — this line stands in your own ${shown(hit.label)}`);
  out(
    `${result.hits.length} line(s), message line(s) or ref name(s) copy your own files; the repo is public.\n` +
      "Go on: change the line. If it is really the repo's own text, the lead decides, and then\n" +
      `  FY_HOME_CONTENT_OK=${[...new Set(result.hits.filter(hit => hit.commit !== '').map(token))].join(',')} <the same command again>\n` +
      'lets exactly these through, for these commits only (an entry names its commit, so it ends by itself; it says so in the output; nothing is stored). server-commit.sh does not honour it.',
  );
  return 1;
};

if (import.meta.main) process.exit(await run(Bun.argv.slice(2)));
