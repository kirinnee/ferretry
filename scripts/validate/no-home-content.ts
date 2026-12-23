// Refuses an ADDED line that equals a line of one of the person's own files (their agent instructions, settings, hooks,
// shell start files). The repo is public; a copy of a home file must never reach it, however the commit was made.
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

const listFolder = (dir: string, depth: number, seen: Set<string>): string[] => {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [];
  }
  if (seen.has(real)) return [];
  seen.add(real);
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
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
      if (depth > 1) out.push(...listFolder(path, depth - 1, seen));
    } else out.push(path);
  }
  return out;
};

/** Every home file the guard looks at, as absolute paths. Missing ones are not listed. */
export const homeFiles = (home: string): string[] => {
  const files: string[] = [];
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
  for (const [folder, depth] of FOLDERS) files.push(...listFolder(join(home, folder), depth, seen));
  return files;
};

/** Reads every home file once into memory. Pure of side effects but reading. */
export const loadHome = (home: string): HomeLines => {
  const lines = new Map<string, string>();
  const notCompared: { label: string; why: string }[] = [];
  let existing = 0;
  let read = 0;
  for (const path of homeFiles(home)) {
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

export interface Hit {
  readonly commit: string;
  readonly path: string;
  readonly line: number;
  readonly label: string;
  /** The form that matched. Kept in memory for the base check; never printed. */
  readonly form: string;
}

export interface ScanResult {
  readonly hits: Hit[];
  readonly tooLong: number;
}

const unquote = (text: string): string =>
  text.startsWith('"') && text.endsWith('"')
    ? text.slice(1, -1).replace(/\\(["\\])/gu, '$1')
    : text.replace(/\t.*$/u, '');

/**
 * Reads `git log -p --cc` / `git diff` output and returns every ADDED line that a home file holds. A merge counts only lines no
 * parent has (the `++` columns of a combined diff). One pass, one Map lookup per added line, no process per line.
 */
export const scanDiff = (diff: Iterable<string>, home: ReadonlyMap<string, string>): ScanResult => {
  const hits: Hit[] = [];
  let tooLong = 0;
  let commit = '';
  let path = '';
  let inHunk = false;
  let columns = 1;
  let next = 0;
  for (const line of diff) {
    if (!inHunk || !/^[-+ \\]/u.test(line)) {
      if (line.startsWith('commit ')) {
        commit = line.slice(7).trim();
        inHunk = false;
        continue;
      }
      if (line.startsWith('diff ')) {
        inHunk = false;
        path = '';
        continue;
      }
      if (line.startsWith('@@')) {
        const header = /^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)/u.exec(line);
        columns = (header?.[1]?.length ?? 2) - 1;
        next = Number(header?.[2] ?? 0);
        inHunk = true;
        continue;
      }
      if (!inHunk && line.startsWith('+++ ')) {
        const name = unquote(line.slice(4));
        path = name === '/dev/null' ? '' : name.replace(/^b\//u, '');
      }
      continue;
    }
    if (line.startsWith('\\')) continue;
    const marks = line.slice(0, columns);
    if (marks.includes('-')) continue; // removed from a parent: not in the result
    const number = next;
    next += 1;
    if (marks !== '+'.repeat(columns) || path === '') continue; // context, or a line a parent already has
    const text = line.slice(columns);
    if (text.length > MAX_LINE) {
      tooLong += 1;
      continue;
    }
    for (const form of forms(text)) {
      const label = home.get(form);
      if (label !== undefined) {
        hits.push({ commit, path, line: number, label, form });
        break;
      }
    }
  }
  return { hits, tooLong };
};

/** Splits a `FY_HOME_CONTENT_OK` value into `path:line` entries (comma or space separated). */
export const parseAllowed = (value: string | undefined): { path: string; line: number }[] =>
  (value ?? '')
    .split(/[\s,]+/u)
    .filter(entry => entry !== '')
    .flatMap(entry => {
      const at = entry.lastIndexOf(':');
      const line = Number(entry.slice(at + 1));
      return at > 0 && Number.isInteger(line) && line > 0 ? [{ path: entry.slice(0, at), line }] : [];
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

const gitLines = async (args: string[], stdin?: string): Promise<{ lines: string[]; code: number }> => {
  const child = Bun.spawn([...GIT, ...args], {
    stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  const lines: string[] = [];
  for await (const line of linesOf(child.stdout)) lines.push(line);
  return { lines, code: await child.exited };
};

const gitScan = async (args: string[], home: ReadonlyMap<string, string>): Promise<ScanResult> => {
  const child = Bun.spawn([...GIT, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  const result = scanDiff(await collect(linesOf(child.stdout)), home);
  const code = await child.exited;
  if (code !== 0) throw new Error(`git ${args[0] ?? ''} failed (exit ${code})`);
  return result;
};

const collect = async (source: AsyncGenerator<string>): Promise<string[]> => {
  const out: string[] = [];
  for await (const line of source) out.push(line);
  return out;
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
  readonly unusedAllowed: { path: string; line: number }[];
  readonly tooLong: number;
}

const judge = (found: Hit[], tooLong: number, allowEnv: string | undefined): Judgement => {
  const allow = parseAllowed(allowEnv);
  const used = new Set<number>();
  const hits: Hit[] = [];
  const allowed: Hit[] = [];
  for (const hit of found) {
    const index = allow.findIndex(entry => entry.path === hit.path && entry.line === hit.line);
    if (index === -1) hits.push(hit);
    else {
      used.add(index);
      allowed.push(hit);
    }
  }
  return { hits, allowed, unusedAllowed: allow.filter((_, index) => !used.has(index)), tooLong };
};

interface Sources {
  /** git arguments of the diff to read (staged diff, a log, a tree diff) */
  readonly diff: string[];
  /** the commits the base is read from */
  readonly base: () => Promise<string[]>;
}

const staged = (): Sources => ({
  diff: ['diff', '--cached', ...DIFF_FLAGS],
  base: async () => {
    const heads = ['HEAD', 'MERGE_HEAD'];
    const found: string[] = [];
    for (const rev of heads) if (await isCommit(rev)) found.push(rev);
    return found;
  },
});

const range = (tips: readonly string[], exclude: readonly string[]): Sources => ({
  diff: logArgs(tips, exclude),
  base: () => boundary(tips, exclude),
});

const tree = async (rev: string, base: string | undefined): Promise<Sources> => {
  const from = base ?? EMPTY_TREE;
  return { diff: ['diff', ...DIFF_FLAGS, from, rev], base: async () => (base === undefined ? [] : [base]) };
};

/** One `<local ref> <local sha> <remote ref> <remote sha>` line per ref, as git feeds a pre-push hook. */
export const pushSources = async (stdin: string, remote: string): Promise<Sources | undefined> => {
  const tips: string[] = [];
  const exclude: string[] = [`--remotes=${remote}`];
  for (const row of stdin.split('\n')) {
    const parts = row.trim().split(/\s+/u);
    if (parts.length < 4) continue;
    const [, local, , remoteSha] = parts as [string, string, string, string];
    if (ZERO.test(local)) continue; // a delete
    if (!(await isCommit(local))) continue; // a tag of a tree, a note: no commit to read
    tips.push(local);
    if (!ZERO.test(remoteSha) && (await isCommit(remoteSha))) exclude.push(remoteSha);
  }
  return tips.length === 0 ? undefined : range(tips, exclude);
};

export const judgeSources = async (
  sources: Sources,
  home: ReadonlyMap<string, string>,
  allowEnv: string | undefined,
): Promise<Judgement> => {
  const found = await gitScan(sources.diff, home);
  if (found.hits.length === 0) return judge([], found.tooLong, allowEnv);
  const trees = await sources.base();
  const patterns = [...new Set(found.hits.map(hit => hit.form))];
  const kept = withoutBase(found.hits, await baseLinesOf(trees, patterns));
  return judge(kept, found.tooLong, allowEnv);
};

// ---- the command ---------------------------------------------------------------------------------------------------

const USAGE = `usage: no-home-content.sh <mode>
  --staged                         the staged change (pre-commit)
  --range <base>..<tip>            every commit of the range, each commit's own added lines
  --unpushed <remote> <rev>...     the commits of <rev>... that <remote> does not have
  --push <remote>                  the ref lines git gives a pre-push hook, on stdin (every ref)
  --pre-push-env                   the one ref pre-commit hands a pre-push hook (PRE_COMMIT_*)
  --tree <rev> [--base <rev>]      the net change from <base> (default: nothing) to <rev>
Refuses when an ADDED line equals a line of your own files. Exit 0 clean, 1 a copy found, 2 cannot judge.`;

const out = (text: string): void => {
  process.stderr.write(`${text}\n`);
};

const run = async (argv: readonly string[]): Promise<number> => {
  const mode = argv[0];
  let sources: Sources | undefined;
  if (mode === '--staged') sources = staged();
  else if (mode === '--range' && argv[1]?.includes('..')) {
    const [base = '', tip = ''] = argv[1].split('..');
    sources = range([tip === '' ? 'HEAD' : tip], base === '' ? [] : [base]);
  } else if (mode === '--unpushed' && argv[1] !== undefined && argv.length > 2)
    sources = range(argv.slice(2), [`--remotes=${argv[1]}`]);
  else if (mode === '--push' && argv[1] !== undefined) sources = await pushSources(await Bun.stdin.text(), argv[1]);
  else if (mode === '--pre-push-env') {
    const to = process.env.PRE_COMMIT_TO_REF ?? '';
    const from = process.env.PRE_COMMIT_FROM_REF ?? '';
    const remote = process.env.PRE_COMMIT_REMOTE_NAME ?? 'origin';
    if (to === '' || ZERO.test(to)) return 0;
    sources = range([to], from !== '' && !ZERO.test(from) ? [from, `--remotes=${remote}`] : [`--remotes=${remote}`]);
  } else if (mode === '--tree' && argv[1] !== undefined)
    sources = await tree(argv[1], argv[2] === '--base' ? argv[3] : undefined);
  else {
    out(USAGE);
    return 2;
  }
  if (sources === undefined) return 0; // nothing to push

  const home = loadHome(process.env.HOME ?? homedir());
  for (const skipped of home.notCompared) out(`not compared: ${skipped.label} (${skipped.why})`);
  if (home.existing === 0) return 0; // another person's computer, CI, a server: nothing to compare with
  if (home.read === 0) {
    out(
      'no-home-content: none of your own files could be read, so nothing was compared. Fix the access, then run it again.',
    );
    return 2;
  }
  let result: Judgement;
  try {
    result = await judgeSources(sources, home.lines, process.env.FY_HOME_CONTENT_OK);
  } catch (error) {
    out(`no-home-content: cannot judge: ${error instanceof Error ? error.message : 'git failed'}`);
    return 2;
  }
  if (result.tooLong > 0) out(`not compared: ${result.tooLong} added line(s) over ${MAX_LINE} characters`);
  for (const hit of result.allowed)
    out(
      `allowed by FY_HOME_CONTENT_OK: ${hit.path}:${hit.line}${hit.commit === '' ? '' : ` (commit ${hit.commit.slice(0, 10)})`}`,
    );
  for (const entry of result.unusedAllowed) out(`FY_HOME_CONTENT_OK entry ${entry.path}:${entry.line} matched no line`);
  if (result.hits.length === 0) return 0;
  for (const hit of result.hits)
    out(
      `❌ ${hit.path}:${hit.line}${hit.commit === '' ? '' : ` (commit ${hit.commit.slice(0, 10)})`} — this line stands in your own ${hit.label}`,
    );
  out(
    `${result.hits.length} added line(s) copy your own files; the repo is public.\n` +
      "Go on: change the line. If it is really the repo's own text, the lead decides, and then\n" +
      '  FY_HOME_CONTENT_OK=<path>:<line> <the same command again>\n' +
      'lets exactly that line through for that one run (it says so in the output; nothing is stored). server-commit.sh does not honour it.',
  );
  return 1;
};

if (import.meta.main) process.exit(await run(Bun.argv.slice(2)));
