/**
 * The commit semantic-release makes is the one a version's tag points at, and GitHub starts NO workflow for a push whose newest
 * commit carries a skip marker. So its message holds the version and nothing that can quote another commit. The changelog of a
 * release with a hand-written page is that page. Real scripts, small real git repositories.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

const REPO = join(import.meta.dir, '..', '..', '..');
const marker = (message: string) => {
  const run = Bun.spawnSync([join(REPO, 'scripts/release/skip-marker.sh')], { stdin: Buffer.from(message) });
  return { code: run.exitCode, out: run.stdout.toString().trim() };
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Plugin {
  readonly name: string;
  readonly options: Readonly<Record<string, unknown>>;
}
const plugins: readonly Plugin[] = (
  Bun.YAML.parse(readFileSync(join(REPO, '.releaserc.yaml'), 'utf8')) as {
    plugins: [string, Record<string, unknown>][];
  }
).plugins.map(([name, options]) => ({ name, options }));

describe('the release commit', () => {
  test('says the version and nothing else, so no quoted commit can stop the release', () => {
    const message = plugins.find(plugin => plugin.name === '@semantic-release/git')?.options['message'];
    expect(message).toBe('release: ${nextRelease.version}');
    expect(marker('release: 5.0.0\n').code).toBe(1);
  });

  test('the notes that used to be in it would have carried a marker (the commit that is really in the history)', () => {
    const quoted =
      '* **relay:** do not count a dial refused only for the count [skip ci] ([fae57bf](https://example.invalid))';
    expect(marker(`release: 5.0.0\n\n### Fixes\n\n${quoted}\n`)).toEqual({ code: 0, out: '[skip ci]' });
  });

  test('every marker GitHub knows is found, whatever its case and wherever it stands; words about it are not', () => {
    for (const text of ['[skip ci]', '[ci skip]', '[no ci]', '[skip actions]', '[actions skip]', '[Skip CI]'])
      expect(marker(`fix: a\n\nbody ${text} more\n`)).toEqual({ code: 0, out: text });
    expect(marker('fix: a\n\nskip-checks: true\n').code).toBe(0);
    expect(marker('fix: a\r\n\r\nskip-checks: true\r\n').code).toBe(0);
    for (const text of ['skip ci', 'we do not skip ci here', '[skip]', 'x-skip-checks: true and more', ''])
      expect(marker(`fix: a\n\n${text}\n`).code).toBe(1);
  });
});

describe('the changelog of a release with a hand-written page', () => {
  const BEFORE =
    '## [4.9.0](https://example.invalid/compare/v4.8.0...v4.9.0) (2026-12-01)\n\n### Fixes\n\n* **a:** older\n';
  const HEADING = '## [5.0.0](https://example.invalid/compare/v4.9.0...v5.0.0) (2026-12-28)';
  function run(options: { page?: string; top?: string; version?: string; noBackup?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'changelog-page-'));
    dirs.push(dir);
    Bun.spawnSync(['git', 'init', '-q', dir]);
    mkdirSync(join(dir, 'docs/release-notes'), { recursive: true });
    copyFileSync(join(REPO, 'scripts/release/changelog-page.sh'), join(dir, 'changelog-page.sh'));
    if (options.page !== undefined) writeFileSync(join(dir, 'docs/release-notes/5.0.0.md'), options.page);
    if (options.noBackup !== true) writeFileSync(join(dir, 'Changelog.old.md'), BEFORE);
    const generated = `${options.top ?? HEADING}\n\n### Features\n\n* **b:** one of 9000 [skip ci]\n\n${BEFORE}`;
    writeFileSync(join(dir, 'Changelog.md'), generated);
    const result = Bun.spawnSync(['bash', 'changelog-page.sh', options.version ?? '5.0.0'], { cwd: dir });
    return { code: result.exitCode, text: readFileSync(join(dir, 'Changelog.md'), 'utf8'), generated };
  }

  test('is the heading, the page and what stood before; nothing of the generated list', () => {
    expect(run({ page: 'A new start.\n' })).toMatchObject({ code: 0, text: `${HEADING}\n\nA new start.\n\n${BEFORE}` });
  });

  test('with the real page of 5.0.0', () => {
    const page = readFileSync(join(REPO, 'docs/release-notes/5.0.0.md'), 'utf8');
    const { code, text } = run({ page });
    expect(code).toBe(0);
    expect(text).toContain(page);
    expect(text.match(/^## /gmu)).toHaveLength(2);
  });

  test('a release without a page keeps its generated section, byte for byte', () => {
    const { code, text, generated } = run({});
    expect({ code, text }).toEqual({ code: 0, text: generated });
  });

  test('refuses, and changes nothing: another version on top, a page with a second release heading or `* ` lines, no backup', () => {
    for (const bad of [
      { page: 'x\n', top: HEADING.replace('5.0.0]', '5.0.1]') },
      { page: 'x\n\n## [9.0.0] (2026-01-01)\n' },
      { page: 'x\n\n* a line of a list\n' },
      { page: 'x\n', noBackup: true },
    ]) {
      const { code, text, generated } = run(bad);
      expect(code).not.toBe(0);
      expect(text).toBe(generated);
    }
  });

  test('runs after the changelog plugin wrote the list and before the commit takes the file', () => {
    const at = (match: (plugin: Plugin) => boolean) => plugins.findIndex(match);
    const page = at(
      plugin => plugin.options['prepareCmd'] === './scripts/release/changelog-page.sh ${nextRelease.version}',
    );
    expect(page).toBeGreaterThan(at(plugin => plugin.name === '@semantic-release/changelog'));
    expect(page).toBeLessThan(at(plugin => plugin.name === '@semantic-release/git'));
  });
});
