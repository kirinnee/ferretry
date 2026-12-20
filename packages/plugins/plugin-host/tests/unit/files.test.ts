import { describe, expect, test } from 'bun:test';
import {
  contentHash,
  countedPaths,
  FOLDER_LIMITS,
  overLimit,
  plainRelativePath,
  toHex,
} from '../../daemon/lib/files.ts';
import { files, sha256 } from './support.ts';

describe('the content hash', () => {
  test('is the same for the same files in any order, and moves with any byte', async () => {
    const a = await contentHash(files({ 'manifest.ts': 'm', 'daemon/index.ts': 'd' }), sha256);
    const b = await contentHash(files({ 'daemon/index.ts': 'd', 'manifest.ts': 'm' }), sha256);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/u);
    expect(await contentHash(files({ 'manifest.ts': 'm', 'daemon/index.ts': 'D' }), sha256)).not.toBe(a);
    expect(await contentHash(files({ 'manifest.ts': 'm2', 'daemon/index.ts': 'd' }), sha256)).not.toBe(a);
  });

  test('frames each file, so moving a byte between two files is a different folder', async () => {
    const one = await contentHash(files({ a: 'xy', b: 'z' }), sha256);
    const two = await contentHash(files({ a: 'x', b: 'yz' }), sha256);
    expect(one).not.toBe(two);
  });

  test('leaves out the generated listing, so writing it never looks like a change', async () => {
    const plain = files({ 'manifest.ts': 'm' });
    const listed = files({ 'manifest.ts': 'm', 'plugin.yaml': 'generated' });
    expect(await contentHash(listed, sha256)).toBe(await contentHash(plain, sha256));
    expect(countedPaths(listed)).toEqual(['manifest.ts']);
  });

  test('toHex writes two digits a byte', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
  });
});

describe('the folder limits', () => {
  test('say what is too much, and nothing when it fits', () => {
    expect(overLimit(1, 1, 1)).toBeUndefined();
    expect(overLimit(FOLDER_LIMITS.files + 1, 1, 1)).toContain('more than');
    expect(overLimit(1, FOLDER_LIMITS.fileBytes + 1, 1)).toContain('KiB');
    expect(overLimit(1, 1, FOLDER_LIMITS.totalBytes + 1)).toContain('MiB');
  });

  test('a path is plain segments only', () => {
    expect(plainRelativePath('daemon/index.ts')).toBe(true);
    for (const bad of ['', '/etc/passwd', 'a/../b', 'a//b', './a', 'a\\b', 'a\0b'])
      expect(plainRelativePath(bad)).toBe(false);
  });
});
