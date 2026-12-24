import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const repository = join(import.meta.dir, '../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** Every `package.json` under packages/ except installed dependencies. */
function manifests(directory: string): string[] {
  return readdirSync(directory).flatMap(entry => {
    if (entry === 'node_modules') return [];
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return manifests(path);
    return entry === 'package.json' ? [path] : [];
  });
}

/** A throwaway git checkout holding only what the `homebrew-cask` contract reads. */
function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'homebrew-cask-v4-'));
  scratch.push(directory);
  const copy = (file: string) => {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    cpSync(join(repository, file), join(directory, file), { recursive: true });
  };
  for (const file of ['package.json', '.goreleaser.yaml', 'Casks', 'scripts/release', '.github/workflows/cd.yaml'])
    copy(file);
  for (const manifest of manifests(join(repository, 'packages'))) copy(relative(repository, manifest));
  // The fixture states its OWN fact and its OWN cask versions, never the committed ones, so the one-line switch 4 -> 5 and
  // the 5.x casks a release writes cannot turn these tests red (each test sets 5 itself where it means 5).
  writeFileSync(join(directory, 'scripts/release/everyone-major'), '4\n');
  for (const cask of ['Casks/ferretry.rb', 'Casks/ferretry@4.rb'])
    edit(join(directory, cask), /\n  version "[0-9.]+"/u, '\n  version "4.1.0"');
  const git = Bun.spawnSync(['git', 'init', '-q', '.'], { cwd: directory });
  if (git.exitCode !== 0) throw new Error(`git setup failed: ${git.stderr.toString()}`);
  mutate(file => join(directory, file));
  return directory;
}

function edit(file: string, from: string | RegExp, to: string): void {
  const before = readFileSync(file, 'utf8');
  const after = before.replace(from, to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

function gate(directory: string) {
  const result = Bun.spawnSync(['bash', join(repository, 'scripts/validate/cli-contracts.sh'), 'homebrew-cask'], {
    cwd: directory,
    env: process.env,
  });
  return { status: result.exitCode, err: result.stderr.toString() };
}

const SKIP_UPLOAD = /\n    skip_upload: '\{\{ if and \(eq \.Major 4\)[^\n]*'/u;

describe('the homebrew-cask contract keeps ferretry@4 safe from every other major', () => {
  test('this checkout passes', () => {
    expect(gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a ferretry@4 entry without skip_upload is refused, so a 5.x release could overwrite Casks/ferretry@4.rb', () => {
    expect(gate(checkout(p => edit(p('.goreleaser.yaml'), SKIP_UPLOAD, ''))).status).not.toBe(0);
  });

  test('a skip_upload that no longer gates on major 4 is refused', () => {
    expect(gate(checkout(p => edit(p('.goreleaser.yaml'), '(eq .Major 4)', '(eq .Major 5)'))).status).not.toBe(0);
  });

  test('a plain cask that does not conflict with ferretry@4 is refused', () => {
    expect(
      gate(checkout(p => edit(p('.goreleaser.yaml'), /    conflicts:\n      - cask: ferretry@4\n/u, ''))).status,
    ).not.toBe(0);
  });

  test('a ferretry@4 cask that does not conflict with the plain cask is refused', () => {
    expect(
      gate(checkout(p => edit(p('.goreleaser.yaml'), /    conflicts:\n      - cask: ferretry\n/u, ''))).status,
    ).not.toBe(0);
  });

  test('a committed plain cask that does not conflict with ferretry@4 is refused, one-line or array form', () => {
    expect(gate(checkout(p => edit(p('Casks/ferretry.rb'), '"ferretry@4"', '"ferretry@3"'))).status).not.toBe(0);
  });

  test('a committed ferretry@4 cask that does not conflict with the plain cask is refused', () => {
    expect(gate(checkout(p => edit(p('Casks/ferretry@4.rb'), /"ferretry",/u, '"ferretry-nightly",'))).status).not.toBe(
      0,
    );
  });

  test('a committed ferretry@4 cask that is not a v4 release is refused', () => {
    expect(
      gate(checkout(p => edit(p('Casks/ferretry@4.rb'), /\n  version "4\.[0-9.]+"/u, '\n  version "5.0.0"'))).status,
    ).not.toBe(0);
  });
});

describe('the held channels: a major above scripts/release/everyone-major reaches nobody by default', () => {
  const refused = (mutate: (path: (file: string) => string) => void) =>
    expect(gate(checkout(mutate)).status).not.toBe(0);

  test('a held release that would upload the plain cask is refused', () => {
    refused(p =>
      edit(
        p('.goreleaser.yaml'),
        /    skip_upload: '\{\{ if eq \.Env\.FY_RELEASE_HELD[^\n]*\n/u,
        '    skip_upload: auto\n',
      ),
    );
  });

  test('a plain cask that would commit a pre-release (a 4.x-rc) is refused', () => {
    refused(p => edit(p('.goreleaser.yaml'), '}}auto{{ else }}true{{ end }}', '}}false{{ else }}true{{ end }}'));
  });

  test("a held release that would be GitHub's latest is refused", () => {
    refused(p => edit(p('.goreleaser.yaml'), /  make_latest:[^\n]*\n/u, ''));
  });

  test('a held release that would push to Gemfury is refused', () => {
    refused(p => edit(p('.github/workflows/cd.yaml'), " && needs.goreleaser.outputs.held == 'false'", ''));
  });

  test('the goreleaser job that stops exporting its answer is refused', () => {
    refused(p => edit(p('.github/workflows/cd.yaml'), /    outputs:\n      held:[^\n]*\n/u, ''));
  });

  test('ferretry@5 written by a 4.x or a 6.x release, or by a pre-release, is refused', () => {
    refused(p => edit(p('.goreleaser.yaml'), '(eq .Major 5) (eq .Prerelease "")', '(eq .Major 5)'));
    refused(p => edit(p('.goreleaser.yaml'), '(eq .Major 5) (eq .Prerelease "")', '(ge .Major 5) (eq .Prerelease "")'));
  });

  test('ferretry@4 or ferretry@5 written by a release that a newer one has overtaken is refused', () => {
    const superseded = ' (eq .Env.FY_RELEASE_SUPERSEDED "false")';
    refused(p =>
      edit(
        p('.goreleaser.yaml'),
        `(eq .Major 4) (eq .Prerelease "")${superseded}`,
        '(eq .Major 4) (eq .Prerelease "")',
      ),
    );
    refused(p =>
      edit(
        p('.goreleaser.yaml'),
        `(eq .Major 5) (eq .Prerelease "")${superseded}`,
        '(eq .Major 5) (eq .Prerelease "")',
      ),
    );
  });

  test('the three casks must conflict with each other', () => {
    refused(p => edit(p('.goreleaser.yaml'), '      - cask: ferretry@5\n    ids: [archive]', '    ids: [archive]'));
  });

  test('a plain cask at 5.x while the fact says 4 is refused', () => {
    refused(p => edit(p('Casks/ferretry.rb'), /\n  version "4\.[0-9.]+"/u, '\n  version "5.0.0"'));
  });

  test('with the fact at 5 the same 5.x plain cask passes: the later switch is one line', () => {
    const directory = checkout(p => {
      edit(p('Casks/ferretry.rb'), /\n  version "4\.[0-9.]+"/u, '\n  version "5.0.0"');
      writeFileSync(p('scripts/release/everyone-major'), '5\n');
    });
    expect(gate(directory).status).toBe(0);
  });

  test('ferretry@4 written by a pre-release (a v4.x-rc) is refused', () => {
    refused(p => edit(p('.goreleaser.yaml'), '(eq .Major 4) (eq .Prerelease "")', '(eq .Major 4)'));
  });

  test('a missing Casks/ferretry@4.rb is refused: the way back to v4 must always be there', () => {
    refused(p => rmSync(p('Casks/ferretry@4.rb')));
  });

  test('a committed ferretry@5 that is not a 5.x release, or does not conflict with the plain cask, is refused', () => {
    const at = (version: string, conflict: string) => (p: (file: string) => string) =>
      writeFileSync(
        p('Casks/ferretry@5.rb'),
        `cask "ferretry@5" do\n  version "${version}"\n  conflicts_with cask: [\n      "${conflict}",\n    ]\nend\n`,
      );
    expect(gate(checkout(at('5.0.0', 'ferretry'))).status).toBe(0);
    refused(at('4.9.0', 'ferretry'));
    refused(at('5.0.0', 'ferretry-nightly'));
  });

  test('the one-line switch: with ONLY the fact changed to 5 the contract still passes', () => {
    expect(gate(checkout(p => writeFileSync(p('scripts/release/everyone-major'), '5\n'))).status).toBe(0);
  });

  test('the switch after a 5.x release wrote its casks (plain 5.x, ferretry@5 5.x, ferretry@4 still 4.x) passes', () => {
    const casks = (p: (file: string) => string) => {
      writeFileSync(p('scripts/release/everyone-major'), '5\n');
      edit(p('Casks/ferretry.rb'), /\n  version "[0-9.]+"/u, '\n  version "5.0.0"');
      writeFileSync(
        p('Casks/ferretry@5.rb'),
        'cask "ferretry@5" do\n  version "5.0.0"\n  conflicts_with cask: [\n      "ferretry",\n      "ferretry@4",\n    ]\nend\n',
      );
    };
    expect(gate(checkout(casks)).status).toBe(0);
  });

  test('a missing or odd fact is refused', () => {
    refused(p => rmSync(p('scripts/release/everyone-major')));
    refused(p => writeFileSync(p('scripts/release/everyone-major'), 'four\n'));
  });
});
