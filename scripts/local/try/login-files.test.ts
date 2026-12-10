import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLoginDir, ensureDir, placeCredential, safeReadFile, safeReadJson, withStaging } from './login-files.ts';

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-try-login-files-'));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const victim = () => {
  const path = join(work, 'victim');
  writeFileSync(path, 'owner data');
  return path;
};

describe('reading a file a container wrote', () => {
  test('a plain file is read; a missing one is missing', () => {
    const file = join(work, 'a.json');
    writeFileSync(file, '{"x":1}');
    expect(safeReadFile(file)).toEqual({ kind: 'ok', text: '{"x":1}' });
    expect(safeReadFile(join(work, 'nope'))).toEqual({ kind: 'missing' });
    expect(safeReadJson(file)).toEqual({ tampered: false, value: { x: 1 } });
    writeFileSync(file, 'not json');
    expect(safeReadJson(file)).toEqual({ tampered: false, value: undefined });
  });
  test('a symlink is tampered and its target is never read', () => {
    const target = join(work, 'secret.json');
    writeFileSync(target, '{"email":"x"}');
    const link = join(work, 'auth.json');
    symlinkSync(target, link);
    expect(safeReadFile(link)).toEqual({ kind: 'tampered' });
    expect(safeReadJson(link)).toEqual({ tampered: true });
    // a link to nothing is tampered too, not "missing"
    const dangling = join(work, 'dangling.json');
    symlinkSync(join(work, 'nowhere'), dangling);
    expect(safeReadFile(dangling)).toEqual({ kind: 'tampered' });
  });
  test('a FIFO, a folder and a hard-linked file are tampered, and a FIFO does not hang', () => {
    const fifo = join(work, 'fifo');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    expect(safeReadFile(fifo)).toEqual({ kind: 'tampered' });
    const dir = join(work, 'dir');
    mkdirSync(dir);
    expect(safeReadFile(dir)).toEqual({ kind: 'tampered' });
    const one = join(work, 'one');
    writeFileSync(one, 'x');
    linkSync(one, join(work, 'two'));
    expect(safeReadFile(one)).toEqual({ kind: 'tampered' });
  });
});

describe('placing a credential', () => {
  const staged = () => {
    const file = join(work, 'staging-auth.json');
    writeFileSync(file, '{"tokens":"new"}');
    return file;
  };
  const folder = () => {
    const dir = join(work, 'codex');
    mkdirSync(dir, { mode: 0o700 });
    return dir;
  };

  test('puts the file in as a 0600 regular file and leaves no temp behind', () => {
    const dir = folder();
    expect(placeCredential(staged(), dir, 'auth.json')).toBeUndefined();
    expect(readFileSync(join(dir, 'auth.json'), 'utf8')).toBe('{"tokens":"new"}');
    expect(statSync(join(dir, 'auth.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['auth.json']);
  });
  test('a symlink planted at the destination is replaced, and its target is untouched', () => {
    const dir = folder();
    const target = victim();
    symlinkSync(target, join(dir, 'auth.json'));
    expect(placeCredential(staged(), dir, 'auth.json')).toBeUndefined();
    expect(lstatSync(join(dir, 'auth.json')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, 'auth.json'), 'utf8')).toBe('{"tokens":"new"}');
    expect(readFileSync(target, 'utf8')).toBe('owner data');
  });
  test('a planted link whose target is a file of the owner (the measured attack) is never written through', () => {
    const dir = folder();
    const target = join(work, 'dot-claude.json');
    writeFileSync(target, '{"owner":"config"}');
    symlinkSync(target, join(dir, 'auth.json'));
    placeCredential(staged(), dir, 'auth.json');
    expect(readFileSync(target, 'utf8')).toBe('{"owner":"config"}');
  });
  test('a symlinked destination folder is refused and nothing is written through it', () => {
    const real = join(work, 'real-folder');
    mkdirSync(real, { mode: 0o700 });
    const link = join(work, 'logins-codex');
    symlinkSync(real, link);
    const problem = placeCredential(staged(), link, 'auth.json');
    expect(problem).toContain('not a real folder');
    expect(readdirSync(real)).toEqual([]);
  });
  test('a destination folder with loose permissions is fixed to 0700', () => {
    const dir = folder();
    chmodSync(dir, 0o755);
    expect(checkLoginDir(dir)).toBeUndefined();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
  test('a folder owned by someone else is refused', () => {
    const dir = folder();
    const me = process.getuid?.() ?? 0;
    expect(checkLoginDir(dir, me + 1)).toContain('not owned by this user');
  });
  test('a staged file that is a link, or missing, is refused', () => {
    const dir = folder();
    const target = victim();
    const link = join(work, 'staged-link');
    symlinkSync(target, link);
    expect(placeCredential(link, dir, 'auth.json')).toContain('not a plain file');
    expect(placeCredential(join(work, 'absent'), dir, 'auth.json')).toContain('did not write');
    expect(readdirSync(dir)).toEqual([]);
  });
  test('a failed placement removes its temp file', () => {
    const dir = folder();
    // a folder at the destination name: rename onto it fails
    mkdirSync(join(dir, 'auth.json'));
    expect(placeCredential(staged(), dir, 'auth.json')).toContain('could not place');
    expect(readdirSync(dir)).toEqual(['auth.json']);
  });
});

describe('staging folders', () => {
  test('ensureDir makes a 0700 folder, nested, whatever the umask', () => {
    const dir = join(work, 'a', 'b');
    ensureDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
  test('each call gets a fresh 0700 folder, and it is removed afterwards', () => {
    const root = join(work, 'staging');
    let first = '';
    let second = '';
    withStaging(root, 'codex', dir => {
      first = dir;
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(root).mode & 0o777).toBe(0o700);
      writeFileSync(join(dir, 'auth.json'), 'token');
    });
    withStaging(root, 'codex', dir => {
      second = dir;
      expect(readdirSync(dir)).toEqual([]);
    });
    expect(first).not.toBe(second);
    expect(readdirSync(root)).toEqual([]);
  });
  test('it is removed when the sign-in throws', () => {
    const root = join(work, 'staging');
    expect(() =>
      withStaging(root, 'claude', dir => {
        writeFileSync(join(dir, 'x'), 'y');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(readdirSync(root)).toEqual([]);
  });
});
