/**
 * The hash of a plugin's client half as a release compiled it (docs/code-plugins.md): over every file under `app/`, so the
 * daemon's signed plugin list and the app's own copy name the same bytes.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientHalfHash } from '../lib/client-hashes.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function plugin(files: Readonly<Record<string, string>>): WorkspacePackage {
  const dir = mkdtempSync(join(tmpdir(), 'fy-client-hash-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return { dir, rel: 'packages/plugins/x', name: '@ferretry/plugin-x', kind: 'plugin', exports: {}, dependencies: {} };
}

describe('clientHalfHash', () => {
  test('is undefined for a plugin with no client half', () => {
    expect(clientHalfHash(plugin({ 'daemon/index.ts': 'x' }))).toBeUndefined();
  });

  test('is a SHA-256 that is the same for the same files and moves with any byte, path or file', () => {
    const base = clientHalfHash(plugin({ 'app/index.ts': 'a', 'app/lib/b.ts': 'b' }));
    expect(base).toMatch(/^[0-9a-f]{64}$/u);
    expect(clientHalfHash(plugin({ 'app/lib/b.ts': 'b', 'app/index.ts': 'a' }))).toBe(base);
    expect(clientHalfHash(plugin({ 'app/index.ts': 'a2', 'app/lib/b.ts': 'b' }))).not.toBe(base);
    expect(clientHalfHash(plugin({ 'app/index.ts': 'a', 'app/lib/c.ts': 'b' }))).not.toBe(base);
    expect(clientHalfHash(plugin({ 'app/index.ts': 'a', 'app/lib/b.ts': 'b', 'app/more.ts': '' }))).not.toBe(base);
  });

  test('ignores what is not the client half: other halves and a nested node_modules', () => {
    const base = clientHalfHash(plugin({ 'app/index.ts': 'a' }));
    expect(clientHalfHash(plugin({ 'app/index.ts': 'a', 'daemon/index.ts': 'd', 'contract/x.ts': 'c' }))).toBe(base);
    expect(clientHalfHash(plugin({ 'app/index.ts': 'a', 'app/node_modules/dep/index.js': 'x' }))).toBe(base);
  });

  test('frames path and bytes, so a byte cannot move between a name and its content', () => {
    expect(clientHalfHash(plugin({ 'app/a': 'bc' }))).not.toBe(clientHalfHash(plugin({ 'app/ab': 'c' })));
  });
});
