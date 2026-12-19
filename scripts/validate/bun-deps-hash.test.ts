import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repository = join(import.meta.dir, '../..');
const script = join(repository, 'scripts/validate/bun-deps-hash.sh');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

// Each case evaluates the flake once, which is a few seconds of Nix, not a unit of work for bun's default 5 s.
const EVALUATION_MS = 120_000;

const HASH_A = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const HASH_B = 'sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
const HASHES = 'nix/bun-deps.hashes.d';
const HEADER = '# header: one line per install digest\n';

/**
 * A throwaway git checkout holding the real flake and `nix/` (so the gate evaluates the real
 * `installDigest`) around a tiny workspace: a lockfile, a root manifest that vendors one package by
 * `file:` path, and one workspace package. `entries` maps a file name in nix/bun-deps.hashes.d to its text
 * (the real directory's files are not copied, so a case records exactly what it names).
 */
function checkout(entries: Readonly<Record<string, string>>): string {
  const directory = mkdtempSync(join(tmpdir(), 'bun-deps-hash-'));
  scratch.push(directory);
  cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
  cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
  cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
  rmSync(join(directory, HASHES), { recursive: true, force: true });
  for (const [file, content] of Object.entries({
    VERSION: '1.0.0\n',
    'bun.lock': '{"lockfileVersion":1}\n',
    'package.json': JSON.stringify({
      name: 'fixture',
      version: '1.0.0',
      workspaces: ['packages/*'],
      overrides: { vendored: 'file:./vendor/vendored' },
    }),
    'packages/a/package.json': JSON.stringify({ name: '@fixture/a', version: '1.0.0' }),
    'vendor/vendored/package.json': JSON.stringify({ name: 'vendored', version: '0.0.0' }),
    'vendor/vendored/index.js': 'module.exports = 1;\n',
    ...Object.fromEntries(Object.entries(entries).map(([name, text]) => [`${HASHES}/${name}`, text])),
  })) {
    mkdirSync(join(directory, file, '..'), { recursive: true });
    writeFileSync(join(directory, file), content);
  }
  const git = Bun.spawnSync(['bash', '-c', 'git init -q . && git add --all'], { cwd: directory });
  if (git.exitCode !== 0) throw new Error(`git setup failed: ${git.stderr.toString()}`);
  return directory;
}

function run(directory: string, args: readonly string[] = [], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(['bash', script, '--root', directory, ...args], {
    env: { ...process.env, ...env },
  });
  return { status: result.exitCode, err: result.stderr.toString(), out: result.stdout.toString() };
}
const gate = (directory: string) => run(directory);

function edit(directory: string, file: string, change: (text: string) => string): void {
  const path = join(directory, file);
  writeFileSync(path, change(readFileSync(path, 'utf8')));
  Bun.spawnSync(['git', 'add', '--all'], { cwd: directory });
}

/** The file names recorded in a checkout's nix/bun-deps.hashes.d, sorted. */
const recordedOf = (directory: string): string[] => readdirSync(join(directory, HASHES)).sort();

/** The digest the gate reports as current, read from a checkout that records nothing. */
function currentDigest(directory: string): string {
  const match = /nix\/bun-deps\.hashes\.d\/([0-9a-f]{64}) {3}containing/.exec(gate(directory).err);
  if (match?.[1] === undefined) throw new Error(`the gate printed no current digest: ${gate(directory).err}`);
  return match[1];
}

/** A stand-in for the Nix build: what a mismatching fixed-output derivation prints. */
const fakeBuild = (hash: string): string =>
  `echo "error: hash mismatch in fixed-output derivation '/nix/store/x.drv':" >&2; echo "         got:    ${hash}" >&2; exit 1`;

/** One commit per group of stale files, each a day newer than the last, so "age" is real commit time. */
function commitInGroups(directory: string, groups: readonly (readonly string[])[]): void {
  mkdirSync(join(directory, HASHES), { recursive: true });
  groups.forEach((names, index) => {
    for (const name of names) writeFileSync(join(directory, HASHES, name), `${HASH_B}\n`);
    const date = `2020-01-${String(index + 1).padStart(2, '0')}T00:00:00Z`;
    const commit = Bun.spawnSync(
      [
        'bash',
        '-c',
        'git add --all && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q -m group',
      ],
      { cwd: directory, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
    );
    if (commit.exitCode !== 0) throw new Error(`commit failed: ${commit.stderr.toString()}`);
  });
}

describe('scripts/validate/bun-deps-hash.sh', () => {
  test(
    'this checkout passes',
    () => {
      expect(Bun.spawnSync(['bash', script]).exitCode).toBe(0);
    },
    EVALUATION_MS,
  );

  test(
    'a missing file fails naming the path, the command, and that a lockfile merge makes this expected',
    () => {
      const directory = checkout({});
      const digest = currentDigest(directory);
      const result = gate(directory);
      expect(result.status).toBe(1);
      expect(result.err).toContain('nix/bun-deps.hashes.d has no file for the current Bun install inputs');
      expect(result.err).toContain(`nix/bun-deps.hashes.d/${digest}   containing   sha256-<outputHash>`);
      expect(result.err).toContain('scripts/validate/bun-deps-hash.sh --refresh');
      expect(result.err).toContain('expected after a merge');
    },
    EVALUATION_MS,
  );

  test(
    'the file for the current digest passes, however many stale or malformed files surround it',
    () => {
      const digest = currentDigest(checkout({}));
      const directory = checkout({
        [digest]: `${HASH_A}\n`,
        ['1'.repeat(64)]: `${HASH_B}\n`,
        ['2'.repeat(64)]: 'not a hash\n',
        'not-a-digest': `${HASH_B}\n`,
      });
      expect(gate(directory)).toMatchObject({ status: 0 });
    },
    EVALUATION_MS,
  );

  test(
    'a file for the current digest that is not exactly a hash reads as no entry',
    () => {
      const digest = currentDigest(checkout({}));
      for (const text of ['', 'sha256-short\n', `${HASH_A} trailing\n`, `# comment\n${HASH_A}\n`]) {
        const result = gate(checkout({ [digest]: text }));
        expect({ text, status: result.status }).toEqual({ text, status: 1 });
      }
    },
    EVALUATION_MS * 2,
  );

  test(
    'a changed lockfile fails; a changed manifest version alone passes',
    () => {
      const digest = currentDigest(checkout({}));
      const directory = checkout({ [digest]: `${HASH_A}\n` });
      expect(gate(directory)).toMatchObject({ status: 0 });

      // The release commit restamps `version` in every manifest; it never reaches node_modules.
      edit(directory, 'package.json', text => text.replace('"version":"1.0.0"', '"version":"2.0.0"'));
      edit(directory, 'packages/a/package.json', text => text.replace('"version":"1.0.0"', '"version":"2.0.0"'));
      expect(gate(directory)).toMatchObject({ status: 0 });

      edit(directory, 'bun.lock', text => text.replace('"lockfileVersion":1', '"lockfileVersion":1,"packages":{}'));
      const stale = gate(directory);
      expect(stale.status).toBe(1);
      expect(stale.err).toContain('nix/bun-deps.hashes.d has no file for the current Bun install inputs');
    },
    EVALUATION_MS * 2,
  );

  test(
    'a changed dependency in a workspace manifest or a vendored file fails',
    () => {
      const digest = currentDigest(checkout({}));
      const directory = checkout({ [digest]: `${HASH_A}\n` });
      expect(gate(directory).status).toBe(0);

      edit(directory, 'packages/a/package.json', text =>
        text.replace('"version"', '"dependencies":{"left-pad":"1.3.0"},"version"'),
      );
      expect(gate(directory).status).toBe(1);

      edit(directory, 'packages/a/package.json', text => text.replace('"dependencies":{"left-pad":"1.3.0"},', ''));
      expect(gate(directory).status).toBe(0);

      edit(directory, 'vendor/vendored/index.js', () => 'module.exports = 2;\n');
      expect(gate(directory).status).toBe(1);
    },
    EVALUATION_MS * 2,
  );

  test(
    '--refresh takes the got: hash from the build and writes the file; the gate then passes',
    () => {
      const stale = '1'.repeat(64);
      const directory = checkout({ [stale]: `${HASH_B}\n` });
      const digest = currentDigest(directory);
      const result = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: fakeBuild(HASH_A) });
      expect(result.status).toBe(0);
      expect(recordedOf(directory)).toEqual([stale, digest].sort());
      expect(readFileSync(join(directory, HASHES, digest), 'utf8')).toBe(`${HASH_A}\n`);
      expect(readFileSync(join(directory, HASHES, stale), 'utf8')).toBe(`${HASH_B}\n`);
      expect(gate(directory)).toMatchObject({ status: 0 });
      // Nothing to refresh once the file is there: the build is not even run.
      const again = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: 'exit 99' });
      expect(again.status).toBe(0);
      expect(recordedOf(directory)).toHaveLength(2);
    },
    EVALUATION_MS * 2,
  );

  test(
    '--refresh prunes to the newest 50 files by commit age, keeping the current one',
    () => {
      const names = Array.from({ length: 60 }, (_, index) => index.toString(16).padStart(64, '0'));
      const directory = checkout({});
      const digest = currentDigest(directory);
      // 12 groups of 5, one commit (and one day) each: group 0 is the oldest. 60 stale + the current one = 61.
      commitInGroups(
        directory,
        Array.from({ length: 12 }, (_, group) => names.slice(group * 5, group * 5 + 5)),
      );
      expect(run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: fakeBuild(HASH_A) }).status).toBe(0);
      const kept = recordedOf(directory);
      expect(kept).toHaveLength(50);
      expect(kept).toContain(digest);
      // The 11 oldest go: groups 0 and 1 (names 0..9) and the first name of group 2 (10); 11 is the oldest kept.
      expect(kept).not.toContain(names[0] ?? '');
      expect(kept).not.toContain(names[10] ?? '');
      expect(kept).toContain(names[11] ?? '');
      expect(kept).toContain(names[59] ?? '');
    },
    EVALUATION_MS * 2,
  );

  test(
    '--refresh fails loudly when the build names no got: hash, and writes nothing',
    () => {
      const directory = checkout({});
      const result = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: 'echo "error: something else" >&2; exit 1' });
      expect(result.status).toBe(1);
      expect(result.err).toContain('got:');
      expect(existsSync(join(directory, HASHES))).toBe(false);
    },
    EVALUATION_MS,
  );
});

describe('nix/bun-deps.hashes.d: one file per digest, so parallel lockfile PRs never conflict', () => {
  const directory = 'nix/bun-deps.hashes.d';
  const attributes = readFileSync(join(repository, '.gitattributes'), 'utf8');
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);

  /** A throw-away repository with `base` committed on `main`, then each branch adding its own files. */
  function branches(adds: Readonly<Record<string, Readonly<Record<string, string>>>>, base: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'bun-deps-merge-'));
    scratch.push(dir);
    const git = (...args: string[]) => {
      const run = Bun.spawnSync(['git', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: '/nonexistent',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_SYSTEM: '/dev/null',
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.invalid',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.invalid',
        },
      });
      return { ok: run.exitCode === 0, out: `${run.stdout.toString()}${run.stderr.toString()}` };
    };
    const put = (files: Readonly<Record<string, string>>) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      git('add', '--all');
    };
    git('init', '-q', '-b', 'main', '.');
    put(base);
    git('commit', '-q', '-m', 'base');
    for (const [name, files] of Object.entries(adds)) {
      git('checkout', '-q', '-b', name, 'main');
      put(files);
      git('commit', '-q', '-m', name);
    }
    return git;
  }

  test('the repository holds one file per digest, each just a hash, and no single hashes file', () => {
    expect(existsSync(join(repository, 'nix/bun-deps.hashes'))).toBe(false);
    const files = readdirSync(join(repository, directory));
    expect(files.length).toBeGreaterThan(0);
    expect(files.length).toBeLessThanOrEqual(50);
    for (const file of files) {
      expect(file).toMatch(/^[0-9a-f]{64}$/u);
      expect(readFileSync(join(repository, directory, file), 'utf8')).toMatch(/^sha256-[A-Za-z0-9+/]{43}=\n$/u);
    }
  });

  test('no merge driver is needed: nothing in .gitattributes names the hashes', () => {
    expect(attributes).not.toContain('bun-deps.hashes');
  });

  test('two branches with different lock digests merge with no conflict, by merge-tree alone (as GitHub computes it)', () => {
    const git = branches(
      {
        a: { [`${directory}/${digestA}`]: `${HASH_A}\n` },
        b: { [`${directory}/${digestB}`]: `${HASH_B}\n` },
      },
      { [`${directory}/${'1'.repeat(64)}`]: `${HASH_B}\n` },
    );
    const merged = git('merge-tree', '--write-tree', 'a', 'b');
    expect({ ok: merged.ok, out: merged.out }).toMatchObject({ ok: true });
    const tree = merged.out.split('\n')[0] ?? '';
    const listing = git('ls-tree', '-r', '--name-only', tree).out.split('\n');
    expect(listing).toContain(`${directory}/${digestA}`);
    expect(listing).toContain(`${directory}/${digestB}`);
  });

  test('control: the old shape (two lines appended to one file) conflicts for merge-tree', () => {
    const base = `${HEADER}${'1'.repeat(64)} ${HASH_B}\n`;
    const git = branches(
      {
        a: { 'nix/bun-deps.hashes': `${base}${digestA} ${HASH_A}\n` },
        b: { 'nix/bun-deps.hashes': `${base}${digestB} ${HASH_B}\n` },
      },
      { 'nix/bun-deps.hashes': base },
    );
    expect(git('merge-tree', '--write-tree', 'a', 'b').ok).toBe(false);
  });
});
