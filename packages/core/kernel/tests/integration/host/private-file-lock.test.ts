import { afterEach, expect, test } from 'bun:test';
import { chmodSync, fstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockPrivateFile } from '../../../host/adapters/private-file-lock.ts';

const directories: string[] = [];
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-private-lock-'));
  directories.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('the OS lock excludes a second open and keeps the same private inode after release', () => {
  const dir = directory();
  const release = lockPrivateFile(dir)!;
  const before = statSync(join(dir, 'identity.rotation.lock'));
  expect(before.mode & 0o777).toBe(0o600);
  expect(lockPrivateFile(dir)).toBeUndefined();
  release();
  const next = lockPrivateFile(dir)!;
  expect(statSync(join(dir, 'identity.rotation.lock')).ino).toBe(before.ino);
  next();
});

test('an exposed lock is refused without taking ownership of another process’s file', () => {
  const dir = directory();
  const file = join(dir, '.update.lock');
  writeFileSync(file, '', { mode: 0o600 });
  chmodSync(file, 0o644);
  expect(() => lockPrivateFile(dir, '.update.lock', 'standalone update')).toThrow('private file');
});

test('native interruption retries; hard errors, exhaustion and initialization failure close the descriptor', () => {
  for (const mode of ['interrupted', 'error', 'exhausted', 'initialization'] as const) {
    const dir = directory();
    let calls = 0;
    let closed = 0;
    let descriptor = -1;
    const native = () => {
      if (mode === 'initialization') throw new Error('native library unavailable');
      return {
        lock: (fd: number) => {
          descriptor = fd;
          calls += 1;
          return mode === 'interrupted' && calls === 2 ? 0 : -1;
        },
        errno: () => (mode === 'error' ? constants.errno.EBADF : constants.errno.EINTR),
        close: () => {
          closed += 1;
        },
      };
    };
    if (mode === 'interrupted') {
      const release = lockPrivateFile(dir, '.update.lock', 'update', native);
      expect(calls).toBe(2);
      release!();
    } else if (mode === 'exhausted') {
      expect(lockPrivateFile(dir, '.update.lock', 'update', native)).toBeUndefined();
      expect(calls).toBe(100);
    } else expect(() => lockPrivateFile(dir, '.update.lock', 'update', native)).toThrow();
    expect(closed).toBe(mode === 'initialization' ? 0 : 1);
    if (descriptor !== -1) expect(() => fstatSync(descriptor)).toThrow();
  }
});
