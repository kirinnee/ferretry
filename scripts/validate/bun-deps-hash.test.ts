import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTwoAdds } from '../gen/tests/merge-safe.ts';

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
const HEADER = '# header: one line per install digest\n';

/**
 * A throwaway git checkout holding the real flake and `nix/` (so the gate evaluates the real
 * `installDigest`) around a tiny workspace: a lockfile, a root manifest that vendors one package by
 * `file:` path, and one workspace package. `entries` is the body of nix/bun-deps.hashes.
 */
function checkout(entries: readonly string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'bun-deps-hash-'));
  scratch.push(directory);
  cpSync(join(repository, 'flake.nix'), join(directory, 'flake.nix'));
  cpSync(join(repository, 'flake.lock'), join(directory, 'flake.lock'));
  cpSync(join(repository, 'nix'), join(directory, 'nix'), { recursive: true });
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
    'nix/bun-deps.hashes': `${HEADER}${entries.map(line => `${line}\n`).join('')}`,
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

const hashesOf = (directory: string): string[] =>
  readFileSync(join(directory, 'nix/bun-deps.hashes'), 'utf8')
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('#'));

/** The digest the gate reports as current, read from a checkout that records nothing. */
function currentDigest(directory: string): string {
  const match = /([0-9a-f]{64}) sha256-<outputHash>/.exec(gate(directory).err);
  if (match?.[1] === undefined) throw new Error(`the gate printed no current digest: ${gate(directory).err}`);
  return match[1];
}

/** A stand-in for the Nix build: what a mismatching fixed-output derivation prints. */
const fakeBuild = (hash: string): string =>
  `echo "error: hash mismatch in fixed-output derivation '/nix/store/x.drv':" >&2; echo "         got:    ${hash}" >&2; exit 1`;

describe('scripts/validate/bun-deps-hash.sh', () => {
  test(
    'this checkout passes',
    () => {
      expect(Bun.spawnSync(['bash', script]).exitCode).toBe(0);
    },
    EVALUATION_MS,
  );

  test(
    'a missing entry fails naming the line, the command, and that a lockfile merge makes this expected',
    () => {
      const directory = checkout([]);
      const digest = currentDigest(directory);
      const result = gate(directory);
      expect(result.status).toBe(1);
      expect(result.err).toContain('nix/bun-deps.hashes has no entry for the current Bun install inputs');
      expect(result.err).toContain(`${digest} sha256-<outputHash>`);
      expect(result.err).toContain('scripts/validate/bun-deps-hash.sh --refresh');
      expect(result.err).toContain('expected after a merge');
    },
    EVALUATION_MS,
  );

  test(
    'an entry for the current digest passes, however many stale, duplicate or malformed lines surround it',
    () => {
      const digest = currentDigest(checkout([]));
      const line = `${digest} ${HASH_A}`;
      const stale = `${'1'.repeat(64)} ${HASH_B}`;
      const directory = checkout([stale, line, stale, line, 'not an entry', `${digest} short`]);
      expect(gate(directory)).toMatchObject({ status: 0 });
    },
    EVALUATION_MS,
  );

  test(
    'a changed lockfile fails; a changed manifest version alone passes',
    () => {
      const digest = currentDigest(checkout([]));
      const directory = checkout([`${digest} ${HASH_A}`]);
      expect(gate(directory)).toMatchObject({ status: 0 });

      // The release commit restamps `version` in every manifest; it never reaches node_modules.
      edit(directory, 'package.json', text => text.replace('"version":"1.0.0"', '"version":"2.0.0"'));
      edit(directory, 'packages/a/package.json', text => text.replace('"version":"1.0.0"', '"version":"2.0.0"'));
      expect(gate(directory)).toMatchObject({ status: 0 });

      edit(directory, 'bun.lock', text => text.replace('"lockfileVersion":1', '"lockfileVersion":1,"packages":{}'));
      const stale = gate(directory);
      expect(stale.status).toBe(1);
      expect(stale.err).toContain('nix/bun-deps.hashes has no entry for the current Bun install inputs');
    },
    EVALUATION_MS * 2,
  );

  test(
    'a changed dependency in a workspace manifest or a vendored file fails',
    () => {
      const digest = currentDigest(checkout([]));
      const directory = checkout([`${digest} ${HASH_A}`]);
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
    '--refresh takes the got: hash from the build and appends the entry; the gate then passes',
    () => {
      const directory = checkout([`${'1'.repeat(64)} ${HASH_B}`]);
      const digest = currentDigest(directory);
      const result = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: fakeBuild(HASH_A) });
      expect(result.status).toBe(0);
      expect(hashesOf(directory)).toEqual([`${'1'.repeat(64)} ${HASH_B}`, `${digest} ${HASH_A}`]);
      expect(readFileSync(join(directory, 'nix/bun-deps.hashes'), 'utf8').startsWith(HEADER)).toBe(true);
      expect(gate(directory)).toMatchObject({ status: 0 });
      // Nothing to refresh once the entry is there: the build is not even run.
      const again = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: 'exit 99' });
      expect(again.status).toBe(0);
      expect(hashesOf(directory)).toHaveLength(2);
    },
    EVALUATION_MS * 2,
  );

  test(
    '--refresh prunes to the newest 50 entries and drops duplicates, keeping the current one',
    () => {
      const stale = Array.from({ length: 60 }, (_, index) => `${index.toString(16).padStart(64, '0')} ${HASH_B}`);
      const directory = checkout([...stale, stale[59] ?? '', stale[3] ?? '']);
      const digest = currentDigest(directory);
      expect(run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: fakeBuild(HASH_A) }).status).toBe(0);
      const entries = hashesOf(directory);
      expect(entries).toHaveLength(50);
      expect(entries.at(-1)).toBe(`${digest} ${HASH_A}`);
      expect(new Set(entries.map(line => line.split(' ')[0])).size).toBe(50);
      // Order is by last occurrence (0,1,2,4..58,59,3), so the 11 oldest (0,1,2,4..11) go and 12 is the first kept.
      expect(entries[0]).toBe(stale[12]);
      expect(entries.at(-2)).toBe(stale[3]);
    },
    EVALUATION_MS * 2,
  );

  test(
    '--refresh fails loudly when the build names no got: hash, and writes nothing',
    () => {
      const directory = checkout([]);
      const before = readFileSync(join(directory, 'nix/bun-deps.hashes'), 'utf8');
      const result = run(directory, ['--refresh'], { FY_BUN_DEPS_BUILD: 'echo "error: something else" >&2; exit 1' });
      expect(result.status).toBe(1);
      expect(result.err).toContain('got:');
      expect(readFileSync(join(directory, 'nix/bun-deps.hashes'), 'utf8')).toBe(before);
    },
    EVALUATION_MS,
  );
});

describe('nix/bun-deps.hashes merges without a hash conflict', () => {
  const attributes = readFileSync(join(repository, '.gitattributes'), 'utf8');
  const file = 'nix/bun-deps.hashes';
  const base = `${HEADER}${'1'.repeat(64)} ${HASH_B}\n`;
  const lineA = `${'a'.repeat(64)} ${HASH_A}`;
  const lineB = `${'b'.repeat(64)} ${HASH_B}`;
  const spec = {
    base: { [file]: base },
    a: { [file]: `${base}${lineA}\n` },
    b: { [file]: `${base}${lineB}\n` },
    both: { [file]: `${base}${lineA}\n${lineB}\n` },
  };

  test('the repository marks it merge=union', () => {
    expect(attributes).toMatch(/^nix\/bun-deps\.hashes\s+merge=union$/mu);
  });

  test('two branches that each record their own digest merge and rebase clean, keeping both lines', () => {
    const results = runTwoAdds({ ...spec, attributes });
    for (const [name, result] of Object.entries(results)) {
      expect({ name, ok: result.ok, out: result.out }).toMatchObject({ name, ok: true });
      const text = result.files[file] ?? '';
      expect(text).not.toContain('<'.repeat(7));
      expect(text.split('\n')).toContain(lineA);
      expect(text.split('\n')).toContain(lineB);
    }
  });

  test('control: without the attribute the same two adds conflict', () => {
    const plain = runTwoAdds(spec);
    expect([plain.mergeAB.ok, plain.mergeBA.ok, plain.rebase.ok]).toEqual([false, false, false]);
  });
});
