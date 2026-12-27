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
import { scriptFor, TOOL_INFO } from '../../../packages/plugins/onboarding/daemon/lib/tool-recipes.ts';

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

/**
 * EVERY tool of the app's table is accounted for here: handled by this installer, asked apart (tmux, the required one, has its own
 * logic), or left out ON PURPOSE (the extras). A tool the app adds that is in none of the three lists fails this test.
 */
const HANDLED = ['git', 'chrome', 'x11', 'fonts'] as const;
const ASKED_APART = ['tmux'] as const;
const LEFT_OUT_ON_PURPOSE = ['gh', 'jq', 'cloudflared'] as const;

describe('the installer knows every required and recommended tool of the app', () => {
  test('each tool of the table is handled, asked apart or left out on purpose, and no recommended one is left out', () => {
    const known: readonly string[] = [...HANDLED, ...ASKED_APART, ...LEFT_OUT_ON_PURPOSE];
    expect(Object.keys(TOOL_INFO).filter(id => !known.includes(id))).toEqual([]);
    for (const [id, info] of Object.entries(TOOL_INFO)) {
      if (info.need === 'extra') expect(LEFT_OUT_ON_PURPOSE as readonly string[], id).toContain(id);
      else expect([...HANDLED, ...ASKED_APART] as readonly string[], id).toContain(id);
    }
  });
});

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

describe('the root lock is held by the text alone, never by what the text starts', () => {
  /** The app's text for one tool, run by a real sh in a folder of its own: the lock folder and PATH point into it, apt-get is a stand-in. */
  const world = (aptGet: string, manager: 'apt' | 'dnf' = 'apt', tool: ToolId = 'git') => {
    const dir = mkdtempSync(join(tmpdir(), 'tools-lock-'));
    dirs.push(dir);
    const bin = join(dir, 'bin');
    Bun.spawnSync(['mkdir', '-p', bin]);
    writeFileSync(join(bin, manager === 'apt' ? 'apt-get' : 'dnf'), aptGet, { mode: 0o755 });
    const text = (scriptFor(manager, [tool]) ?? '')
      .replaceAll('/var/lib/ferretry', join(dir, 'lib'))
      .replace('PATH=/usr/sbin:/usr/bin:/sbin:/bin', `PATH=${bin}:/usr/sbin:/usr/bin:/sbin:/bin`);
    const run = (): string => {
      const out = Bun.spawnSync([SH, '-c', text], { stdin: 'ignore' });
      expect(out.exitCode).toBe(0);
      return out.stdout.toString();
    };
    return { run, text };
  };
  const HAS_FLOCK = Bun.which('flock') !== null;

  test.skipIf(!HAS_FLOCK)(
    'apt-get leaves a sleeping child behind (a package that starts its own service): the text ends, and a second run is NOT busy',
    () => {
      const w = world('#!/bin/sh\n(sleep 6 >/dev/null 2>&1 &)\nexit 0\n');
      expect(w.run()).toContain('@@ok git');
      const second = w.run();
      expect(second).not.toContain('@@busy');
      expect(second).toContain('@@ok git');
    },
  );

  test.skipIf(!HAS_FLOCK)('while the text itself still runs, a second run IS busy and changes nothing', () => {
    const w = world('#!/bin/sh\nsleep 3\nexit 0\n');
    const first = Bun.spawn([SH, '-c', w.text], { stdin: 'ignore', stdout: 'pipe' });
    Bun.sleepSync(1000);
    const out = Bun.spawnSync([SH, '-c', w.text], { stdin: 'ignore' });
    expect(out.stdout.toString()).toContain('@@busy');
    expect(out.stdout.toString()).not.toContain('@@start');
    return first.exited;
  });

  test('a computer with no flock at all goes on without the lock: never "busy", the install runs', () => {
    const w = world('#!/bin/sh\nexit 0\n');
    const noFlock = w.text.replace(/\bflock\b/g, 'flock-is-not-here-xyz');
    const out = Bun.spawnSync([SH, '-c', noFlock], { stdin: 'ignore' });
    expect(out.stdout.toString()).not.toContain('@@busy');
    expect(out.stdout.toString()).toContain('@@ok git');
  });
});
