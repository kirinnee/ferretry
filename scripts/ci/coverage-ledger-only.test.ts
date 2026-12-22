import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// coverage-ledger.sh with FY_LEDGER_ONLY (the preflight): a tiny repository with three int adapters, two groups' reports.
const REAL_SCRIPTS = join(import.meta.dir, '..');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const A = 'packages/plugins/x/daemon/adapters/a.ts';
const B = 'packages/plugins/x/daemon/adapters/b.ts';
const C = 'packages/plugins/x/daemon/adapters/c.ts';
const record = (root: string, rel: string, found: number, hit: number): string =>
  `SF:${join(root, rel)}\nLF:${found}\nLH:${hit}\nend_of_record\n`;

const setup = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-only-'));
  dirs.push(root);
  for (const rel of [A, B, C]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), 'export const value = 1;\n');
  }
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  symlinkSync(REAL_SCRIPTS, join(root, 'scripts'));
  // group g1 hits a fully and b partly; group g2 hits b partly in a different way; c is in no report at all.
  for (const [group, text] of [
    ['g1', record(root, A, 4, 4) + record(root, B, 5, 3)],
    ['g2', record(root, B, 5, 4)],
  ] as const) {
    mkdirSync(join(root, 'coverage/int/groups', group), { recursive: true });
    writeFileSync(join(root, 'coverage/int/groups', group, 'lcov.info'), text);
  }
  return root;
};

const run = (root: string, only: readonly string[]) => {
  writeFileSync(join(root, 'only.txt'), `${only.join('\n')}\n`);
  const result = spawnSync(
    'bash',
    ['./scripts/ci/coverage-ledger.sh', 'int', 'coverage/int/groups/g1/lcov.info', 'coverage/int/groups/g2/lcov.info'],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, FY_LEDGER_ONLY: join(root, 'only.txt'), GITHUB_STEP_SUMMARY: '/dev/null' },
    },
  );
  return { status: result.status, text: `${result.stdout}${result.stderr}` };
};

test('a named file at 100% in one group passes, the others being partial is no matter, and it never says the complete-ledger sentence', () => {
  const { status, text } = run(setup(), [A]);
  expect(status).toBe(0);
  expect(text).toContain('PREFLIGHT ledger: 1 named file(s)');
  expect(text).not.toContain('matches the complete');
  expect(text).not.toContain(B);
});

test('a named file that no single group covers fails by the real rule and names the groups, and only that file', () => {
  const { status, text } = run(setup(), [A, B]);
  expect(status).toBe(1);
  expect(text).toContain(`${B} reaches 100% in no single test group`);
  expect(text).toContain('g1 3/5');
  expect(text).toContain('g2 4/5');
  expect(text).not.toContain(`${A} reaches`);
});

test('a named file that is in no report is missing from the ledger', () => {
  const { status, text } = run(setup(), [A, C]);
  expect(status).toBe(1);
  expect(text).toContain(`source file missing from coverage ledger: ${C}`);
});

test('an empty only-list is an error, never a pass', () => {
  const root = setup();
  writeFileSync(join(root, 'only.txt'), '');
  const result = spawnSync('bash', ['./scripts/ci/coverage-ledger.sh', 'int', 'coverage/int/groups/g1/lcov.info'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, FY_LEDGER_ONLY: join(root, 'only.txt') },
  });
  expect(result.status).toBe(1);
});

test('a named file that only declares types is in no ledger: it is left out, and a diff of nothing else passes instead of failing', () => {
  const root = setup();
  const types = 'packages/plugins/x/daemon/adapters/types-only.ts';
  writeFileSync(join(root, types), 'export interface Shape {\n  readonly id: string;\n}\n');
  const alone = run(root, [types]);
  expect(alone.status).toBe(0);
  expect(alone.text).toContain('nothing to judge');
  expect(alone.text).not.toContain('matches the complete');
  // Beside a real source it is simply not judged, and the real one still is.
  const both = run(root, [types, B]);
  expect(both.status).toBe(1);
  expect(both.text).toContain(`${B} reaches 100% in no single test group`);
});

test('a named file the pattern misses but a report counts (a partial record) is still judged; a named path that does not exist is an error', () => {
  const root = setup();
  const odd = 'packages/plugins/x/daemon/adapters/odd.ts';
  writeFileSync(join(root, odd), 'export abstract class Odd {\n  run(): void {}\n}\n');
  writeFileSync(
    join(root, 'coverage/int/groups/g1/lcov.info'),
    `${record(root, A, 4, 4)}${record(root, B, 5, 3)}${record(root, odd, 5, 2)}`,
  );
  const partial = run(root, [odd]);
  expect(partial.status).toBe(1);
  expect(partial.text).toContain(`${odd} reaches 100% in no single test group`);
  const missing = run(root, ['packages/plugins/x/daemon/adapters/not-there.ts']);
  expect(missing.status).toBe(1);
  expect(missing.text).toContain('does not exist here');
});
