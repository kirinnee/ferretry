/**
 * THE LINES PEOPLE PASTE run a script at ONE commit, and that script names a commit of the next one. Each named commit must be in the
 * history of this branch and hold the file, else a line gives only a 404: so the commits are never squashed or rebased away.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NIX_UPDATE_SCRIPT_COMMIT,
  nixBackToCopy,
  nixUpdateWithCopy,
  UPDATE_LINE,
  UPDATE_SCRIPT_COMMIT,
} from '../../../packages/std/src/install-lines.ts';

const root = join(import.meta.dir, '../../..');
const git = (...args: string[]) => {
  const ran = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  return { ok: ran.exitCode === 0, out: ran.stdout.toString() };
};
// A checkout of the last commit alone (or none) cannot answer for the history.
const whole = git('rev-parse', '--is-shallow-repository').out.trim() === 'false';
const nixIn = (script: string): string | undefined =>
  /^NIX_UPDATE="https:\/\/raw\.githubusercontent\.com\/kirinnee\/ferretry\/([0-9a-f]{40})\/scripts\/release\/nix-update\.sh"$/mu.exec(
    script,
  )?.[1];

test('update.sh names the commit of nix-update.sh that the Nix lines name', () => {
  expect(nixIn(readFileSync(join(root, 'scripts/release/update.sh'), 'utf8'))).toBe(NIX_UPDATE_SCRIPT_COMMIT);
});

test.skipIf(!whole)('each named commit is in the history of this branch and holds its script', () => {
  for (const [commit, file] of [
    [UPDATE_SCRIPT_COMMIT, 'update.sh'],
    [NIX_UPDATE_SCRIPT_COMMIT, 'nix-update.sh'],
  ] as const) {
    expect(git('merge-base', '--is-ancestor', commit, 'HEAD').ok, `${commit} is in the history`).toBe(true);
    expect(git('show', `${commit}:scripts/release/${file}`).out).toContain('main "$@"');
  }
  // The one line and the Nix line do the same on a Nix computer.
  expect(nixIn(git('show', `${UPDATE_SCRIPT_COMMIT}:scripts/release/update.sh`).out)).toBe(NIX_UPDATE_SCRIPT_COMMIT);
});

test('docs/updating.md gives exactly these lines', () => {
  const doc = readFileSync(join(root, 'docs/updating.md'), 'utf8').split('\n');
  for (const line of [UPDATE_LINE, `${UPDATE_LINE} back`, nixUpdateWithCopy('v5'), nixBackToCopy('v5')])
    expect(doc).toContain(line);
});

test('the helpers for large files are the same word for word in both update scripts', () => {
  const helpers = (name: string): string => {
    const script = readFileSync(join(root, 'scripts/release', name), 'utf8');
    const start = script.indexOf('# Large files a person sent and unfinished uploads never go into a copy');
    const end = script.indexOf('# Room for one more copy');
    expect(start, `${name} holds them`).toBeGreaterThan(-1);
    expect(end, `${name} asks for room after them`).toBeGreaterThan(start);
    return script.slice(start, end);
  };
  expect(helpers('update.sh')).toBe(helpers('nix-update.sh'));
});
