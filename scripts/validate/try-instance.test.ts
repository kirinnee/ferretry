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

/** A throwaway tree whose try and preview app workflows do NOT set the switch (no hosted app is a test build), plus any extra files. */
function tree(extra: Readonly<Record<string, string>> = {}, tryWorkflow = 'env:\n  OTHER: 1\n'): string {
  const root = mkdtempSync(join(tmpdir(), 'fy-try-instance-'));
  temporary.push(root);
  const files: Record<string, string> = {
    '.github/workflows/pwa-pages-try.yaml': tryWorkflow,
    '.github/workflows/pwa-pages-v5.yaml': 'env:\n  OTHER: 1\n',
    ...extra,
  };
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

test('a tree where only the owning script names the switch passes', () => {
  expect(run(tree({ 'scripts/ci/hosted-app-origin.sh': `# ${name}\n` })).code).toBe(0);
});

test.each([
  '.github/workflows/release.yaml',
  '.github/workflows/release-notes.yaml',
  '.github/workflows/cd.yaml',
  '.github/workflows/ci.yaml',
  '.github/workflows/pwa-pages.yaml',
  '.github/workflows/release-preview.yaml',
  'nix/modules/ferretry.nix',
  'nix/packages.nix',
  '.goreleaser.yaml',
  'Taskfile.yaml',
  'flake.nix',
  'package.json',
  'Casks/ferretry.rb',
  'scripts/release/compile.sh',
  'scripts/ci/sign-pwa-release.sh',
  'packages/core/kernel/host/fyd.ts',
  '.releaserc.yaml',
  'packages/app/vite.config.ts',
])('%s naming the switch fails the guard and is named', path => {
  const result = run(tree({ [path]: `x: ${name}\n` }));
  expect(result.code).toBe(1);
  expect(result.err).toContain(path);
});

test('the define itself is no more allowed than the environment name', () => {
  const result = run(tree({ 'scripts/release/compile.sh': '--define __FY_TRY_INSTANCE__=true\n' }));
  expect(result.code).toBe(1);
});

test('the nix test block may set the switch; the shared definesStep (the real -v5 build runs it), a release derivation or anything else in nix/ferretry.nix may not', () => {
  const block = `  tryInstanceStep = lib.optionalString testInstance ''\n    export ${name}=1\n      '';\n`;
  const shared = run(
    tree({
      'nix/ferretry.nix': `${block}  definesStep = lib.optionalString named ''\n    export ${name}=1\n      '';\n`,
    }),
  );
  expect(shared.code).toBe(1);
  expect(shared.err).toContain('nix/ferretry.nix');
  // a block that is never closed would swallow the rest of the file; a second block is another place to hide the switch
  const open = `  tryInstanceStep = lib.optionalString testInstance ''\n    export ${name}=1\n`;
  expect(run(tree({ 'nix/ferretry.nix': `${open}  other = x ${name};\n` })).code).toBe(1);
  expect(run(tree({ 'nix/ferretry.nix': `${open}      '';\n${open}      '';\n` })).code).toBe(1);
  // the block names the switch on exactly one line: a second mention inside it is refused
  expect(run(tree({ 'nix/ferretry.nix': `${open}    # ${name} again\n      '';\n` })).code).toBe(1);
  // the closing line may be indented any way
  expect(run(tree({ 'nix/ferretry.nix': `${open}  '';\n` })).code).toBe(0);
  expect(run(tree({ 'nix/ferretry.nix': block })).code).toBe(0);
  const outside = run(tree({ 'nix/ferretry.nix': `${block}  release = ''\n    export ${name}=1\n  '';\n` }));
  expect(outside.code).toBe(1);
  expect(outside.err).toContain('nix/ferretry.nix');
  expect(run(tree({ 'nix/ferretry.nix': `export ${name}=1\n` })).code).toBe(1);
});

test("NEITHER hosted-app workflow may set the switch: an app built with it would skip every machine's passkey", () => {
  for (const path of ['.github/workflows/pwa-pages-v5.yaml', '.github/workflows/pwa-pages-try.yaml']) {
    const result = run(tree({ [path]: `env:\n  ${name}: "1"\n` }));
    expect(result.code).toBe(1);
    expect(result.err).toContain(path);
  }
});

test('tests and docs may describe the switch', () => {
  const root = tree({
    'packages/core/kernel/tests/unit/x.test.ts': `${name}\n`,
    'docs/pairing.md': `${name}\n`,
    'scripts/local/try/lib.ts': `${name}\n`,
  });
  expect(run(root).code).toBe(0);
});
