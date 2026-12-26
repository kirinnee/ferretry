/**
 * The text the installer runs for git, Chrome, a sign-in window and fonts is the text the app's Computer tools page runs for the same tools:
 * ONE table (`tool-recipes.ts`), spelled again in `install.sh` because that is plain `sh` and cannot import it. This file runs the
 * installer's `tools_script`, manager by manager and for every set of tools, and requires exactly the table's text.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolId } from '../../../packages/plugins/onboarding/contract/index.ts';
import { scriptFor } from '../../../packages/plugins/onboarding/daemon/lib/tool-recipes.ts';

const SCRIPT = join(import.meta.dir, '..', 'install.sh');
const SH = Bun.which('dash') ?? '/bin/sh';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const library = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'tools-script-'));
  dirs.push(dir);
  const lines = readFileSync(SCRIPT, 'utf8').trimEnd().split('\n');
  expect(lines.at(-1)).toBe('main "$@"');
  const file = join(dir, 'install-functions.sh');
  writeFileSync(file, `${lines.slice(0, -1).join('\n')}\n`);
  return file;
};

const installerText = (file: string, manager: string, ids: readonly string[]): string => {
  const run = Bun.spawnSync([SH, '-c', `. "${file}"; trap - EXIT; tools_script ${manager} "${ids.join(' ')}"`]);
  expect(run.exitCode).toBe(0);
  return run.stdout.toString();
};

const SETS: readonly (readonly ToolId[])[] = [
  ['git'],
  ['chrome'],
  ['x11'],
  ['git', 'chrome'],
  ['git', 'x11'],
  ['chrome', 'x11'],
  ['git', 'chrome', 'x11'],
  ['fonts'],
  ['x11', 'fonts'],
  ['git', 'chrome', 'x11', 'fonts'],
];

describe('the installer runs the daemon’s own text for git, Chrome and a sign-in window', () => {
  for (const [manager, key] of [
    ['apt', 'apt'],
    ['dnf', 'dnf'],
    ['brew', 'brew'],
  ] as const) {
    for (const ids of SETS) {
      if (manager === 'brew' && (ids.includes('x11') || ids.includes('fonts'))) continue;
      test(`${manager}: ${ids.join(' + ')}`, () => {
        expect(installerText(library(), key, ids)).toBe(scriptFor(manager, ids) ?? 'NO-SCRIPT');
      });
    }
  }

  test('Chrome comes from Google’s signed package source only: no downloaded package is run and nothing is piped into a shell', () => {
    for (const manager of ['apt', 'dnf'] as const) {
      const text = installerText(library(), manager, ['chrome']);
      expect(text).toContain('https://dl.google.com/linux/');
      expect(text).not.toMatch(/\.deb\b|\.rpm\b|curl|wget|\| *(ba)?sh/);
    }
  });
});
