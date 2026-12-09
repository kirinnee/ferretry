/**
 * A content-addressed cache of what a check finds in ONE file, for the checks whose answer for a file is a pure
 * function of that file's bytes (`bannedIn`, `compatIn`, `formatsIn`, `readScopedIn`, `liveTitles`). It exists so the
 * commit hook re-reads only what a commit changed: the workspace is ~13k files and parsing and walking them is the
 * 5.0 checks' whole cost (docs/standards/ci-cd).
 *
 * THE KEY holds everything the answer can depend on, so a stale entry is unreachable rather than invalidated:
 *   sha256( code hash · namespace · extra · file bytes )
 *   - the code hash covers every source file of `scripts/gen` and `scripts/validate` (tests excluded), `bun.lock`
 *     (the parser's version) and the running Bun version, so editing a check, its helpers or the lockfile re-checks
 *     everything;
 *   - `extra` is whatever else the caller feeds the function (its `where` path, a flag);
 *   - the file bytes are hashed, never its mtime or size.
 * Whole-graph checks (anything reading more than one file to answer) never use this.
 *
 * WHERE: `<root>/node_modules/.cache/fy-check/<namespace>.json` — per worktree (node_modules is per worktree and
 * git-ignored), never shared between worktrees. It is OFF when there is no `<root>/node_modules` (a fixture root),
 * when `CI` is set (CI always checks cold), or when `FY_CHECK_CACHE=off`. Each file is written to a temporary name
 * and renamed, holds only the keys this run asked for (so it never grows), and a file that does not parse is
 * treated as empty: the cache can make a run faster, never wrong.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Entries = Record<string, unknown>;

interface Namespace {
  readonly path: string;
  readonly loaded: Entries;
  readonly used: Entries;
  dirty: boolean;
}

const sha256 = (...parts: readonly (string | Uint8Array)[]): string => {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(part);
    hash.update('\0');
  }
  return hash.digest('hex');
};

const SCRIPTS = join(import.meta.dir, '..', '..');

/** Every file of the code that computes an answer (the checks and the generator library), tests excluded. */
function sourceFilesOf(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'tests') out.push(...sourceFilesOf(path));
    } else if (/\.(ts|tsx|json)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(path);
  }
  return out;
}

/** The hash of the code under one `scripts/` folder and the `bun.lock` beside it (a parameter so a test can plant both). */
export function codeHashOf(scripts: string): string {
  const parts: string[] = [Bun.version];
  const files = [...sourceFilesOf(join(scripts, 'gen')), ...sourceFilesOf(join(scripts, 'validate'))].sort();
  for (const file of files) parts.push(file, sha256(readFileSync(file)));
  const lock = join(scripts, '..', 'bun.lock');
  parts.push(existsSync(lock) ? sha256(readFileSync(lock)) : 'no lockfile');
  return sha256(...parts);
}

let codeHashMemo: string | undefined;

/** The hash of every input of the code that is running; computed once per process. */
export function codeHash(): string {
  codeHashMemo ??= codeHashOf(SCRIPTS);
  return codeHashMemo;
}

export interface FileCache {
  /** The cached answer for this file's bytes, or `compute()` stored for next time. `T` must survive JSON. */
  get<T>(namespace: string, file: string, extra: string, compute: () => T): T;
  /** Writes what changed; call once at the end of a run. */
  flush(): void;
}

const NONE: FileCache = {
  get: (_namespace, _file, _extra, compute) => compute(),
  flush: () => {},
};

/** The cache of one root, or a pass-through when caching is off there (see the header). */
export function fileCacheFor(root: string, options: { readonly codeHash?: string } = {}): FileCache {
  if (process.env.CI || process.env.FY_CHECK_CACHE === 'off') return NONE;
  if (!existsSync(join(root, 'node_modules'))) return NONE;
  const dir = join(root, 'node_modules', '.cache', 'fy-check');
  const namespaces = new Map<string, Namespace>();
  const open = (name: string): Namespace => {
    let found = namespaces.get(name);
    if (found !== undefined) return found;
    const path = join(dir, `${name}.json`);
    let loaded: Entries = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) loaded = parsed as Entries;
    } catch {
      loaded = {};
    }
    found = { path, loaded, used: {}, dirty: Object.keys(loaded).length === 0 };
    namespaces.set(name, found);
    return found;
  };
  return {
    get<T>(namespace: string, file: string, extra: string, compute: () => T): T {
      const space = open(namespace);
      const key = sha256(options.codeHash ?? codeHash(), namespace, extra, readFileSync(file));
      if (Object.hasOwn(space.loaded, key)) {
        space.used[key] = space.loaded[key];
        return space.loaded[key] as T;
      }
      const answer = compute();
      space.used[key] = answer;
      space.dirty = true;
      return answer;
    },
    flush() {
      for (const space of namespaces.values()) {
        const stale = Object.keys(space.loaded).length !== Object.keys(space.used).length;
        if (!space.dirty && !stale) continue;
        try {
          mkdirSync(dir, { recursive: true });
          const temporary = `${space.path}.${process.pid}.tmp`;
          writeFileSync(temporary, JSON.stringify(space.used));
          renameSync(temporary, space.path);
        } catch {
          // a cache that cannot be written is only slower next time
        }
      }
    },
  };
}
