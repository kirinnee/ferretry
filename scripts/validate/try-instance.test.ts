import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const guard = join(import.meta.dir, 'try-instance.sh');
const name = 'FY_TRY_INSTANCE';

/** A throwaway tree whose try workflow sets the switch, plus any extra files. */
function tree(extra: Readonly<Record<string, string>> = {}, tryWorkflow = `env:\n  ${name}: "1"\n`): string {
  const root = mkdtempSync(join(tmpdir(), 'fy-try-instance-'));
  temporary.push(root);
  const files: Record<string, string> = { '.github/workflows/pwa-pages-try.yaml': tryWorkflow, ...extra };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function run(root: string) {
  const result = spawnSync('bash', [guard, '--root', root], { encoding: 'utf8' });
  return { code: result.status, err: result.stderr };
}

test('the real repository passes (the guard first plants and catches each violation of itself)', () => {
  const result = spawnSync('bash', [guard], { encoding: 'utf8' });
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
});

test('a tree where only the try workflow and the owning script name the switch passes', () => {
  expect(run(tree({ 'scripts/ci/hosted-app-origin.sh': `# ${name}\n` })).code).toBe(0);
});

test.each([
  '.github/workflows/release.yaml',
  '.github/workflows/release-notes.yaml',
  '.github/workflows/cd.yaml',
  '.github/workflows/ci.yaml',
  '.github/workflows/pwa-pages.yaml',
  '.github/workflows/pwa-pages-v5.yaml',
  'nix/ferretry.nix',
  'scripts/release/compile.sh',
  'scripts/ci/sign-pwa-release.sh',
  'packages/core/kernel/host/fyd.ts',
  '.releaserc.yaml',
])('%s naming the switch fails the guard and is named', path => {
  const result = run(tree({ [path]: `x: ${name}\n` }));
  expect(result.code).toBe(1);
  expect(result.err).toContain(path);
});

test('the define itself is no more allowed than the environment name', () => {
  const result = run(tree({ 'scripts/release/compile.sh': '--define __FY_TRY_INSTANCE__=true\n' }));
  expect(result.code).toBe(1);
});

test('a try workflow that does not set the switch fails: the try app would have no banner', () => {
  const result = run(tree({}, 'env:\n  OTHER: 1\n'));
  expect(result.code).toBe(1);
  expect(result.err).toContain('pwa-pages-try.yaml');
});

test('tests and docs may describe the switch', () => {
  const root = tree({
    'packages/core/kernel/tests/unit/x.test.ts': `${name}\n`,
    'docs/pairing.md': `${name}\n`,
    'scripts/local/try/lib.ts': `${name}\n`,
  });
  expect(run(root).code).toBe(0);
});
