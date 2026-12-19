import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLinkLock, forgetLinkFile, linkFolderProblem, linkPathProblem, writeLinkFile } from './link-files.ts';

// A FIXED FAKE link: no test holds a real pairing code.
const LINK = 'https://try-pr-3100.ferretry-try.pages.dev/pair#v1;url=x;code=2222-3333;fp=y';
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A private folder of ours (mode 0700), the only kind a link may go into. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fy-link-'));
  chmodSync(dir, 0o700);
  made.push(dir);
  return dir;
}
const uid = process.getuid?.();

describe('writing the link file', () => {
  test('a new file holds exactly the link and a newline, mode 0600', () => {
    const dir = folder();
    expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: false })).toBeUndefined();
    expect(readFileSync(join(dir, 'link.txt'), 'utf8')).toBe(`${LINK}\n`);
    expect(lstatSync(join(dir, 'link.txt')).mode & 0o777).toBe(0o600);
  });

  test('a permissive umask never widens it', () => {
    const dir = folder();
    const before = process.umask(0);
    try {
      expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: false })).toBeUndefined();
    } finally {
      process.umask(before);
    }
    expect(lstatSync(join(dir, 'link.txt')).mode & 0o777).toBe(0o600);
  });

  test('an existing file is never overwritten without --replace (O_EXCL), and keeps its bytes', () => {
    const dir = folder();
    writeFileSync(join(dir, 'link.txt'), 'old');
    expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: false })).toContain('already exists');
    expect(readFileSync(join(dir, 'link.txt'), 'utf8')).toBe('old');
  });

  test('a link planted at the name is not followed: the write is refused and its target is untouched', () => {
    const dir = folder();
    const target = join(dir, 'precious');
    writeFileSync(target, 'precious');
    symlinkSync(target, join(dir, 'link.txt'));
    expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: false })).toBeDefined();
    expect(readFileSync(target, 'utf8')).toBe('precious');
    expect(lstatSync(join(dir, 'link.txt')).isSymbolicLink()).toBe(true);
  });

  test('--replace puts a fresh file over the name through a temp file, replacing a planted link and never following it', () => {
    const dir = folder();
    const target = join(dir, 'precious');
    writeFileSync(target, 'precious');
    symlinkSync(target, join(dir, 'link.txt'));
    expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: true })).toBeUndefined();
    expect(readFileSync(target, 'utf8')).toBe('precious');
    expect(lstatSync(join(dir, 'link.txt')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, 'link.txt'), 'utf8')).toBe(`${LINK}\n`);
    expect(lstatSync(join(dir, 'link.txt')).mode & 0o777).toBe(0o600);
    // no temp file is left behind
    expect(readdirSync(dir).sort()).toEqual(['link.txt', 'precious']);
  });

  test('--replace over a missing name just creates it', () => {
    const dir = folder();
    expect(writeLinkFile(join(dir, 'new.txt'), LINK, { replace: true })).toBeUndefined();
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe(`${LINK}\n`);
  });

  test('a replace that cannot rename (the name is a folder) leaves nothing behind', () => {
    const dir = folder();
    mkdirSync(join(dir, 'link.txt'));
    expect(writeLinkFile(join(dir, 'link.txt'), LINK, { replace: true })).toContain('could not be replaced');
    expect(readdirSync(dir)).toEqual(['link.txt']);
  });

  test('the folder must exist, be a real folder, belong to the caller and not be writable by others', () => {
    const dir = folder();
    expect(writeLinkFile(join(dir, 'nope', 'l'), LINK, { replace: false })).toContain('does not exist');
    const real = join(dir, 'real');
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(dir, 'viaLink'));
    expect(writeLinkFile(join(dir, 'viaLink', 'l'), LINK, { replace: false })).toContain('is a link');
    expect(existsSync(join(real, 'l'))).toBe(false);
    const open = join(dir, 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    expect(writeLinkFile(join(open, 'l'), LINK, { replace: false })).toContain('can be written by other users');
    const group = join(dir, 'group');
    mkdirSync(group);
    chmodSync(group, 0o770);
    expect(linkFolderProblem(group, uid)).toContain('other users');
    if (uid !== undefined) expect(linkFolderProblem(real, uid + 1)).toContain('not owned by you');
    expect(writeLinkFile(join(dir, 'file', 'l'), LINK, { replace: false })).toBeDefined();
    writeFileSync(join(dir, 'afile'), '');
    expect(writeLinkFile(join(dir, 'afile', 'l'), LINK, { replace: false })).toContain('not a folder');
  });

  test('a stdout-like path is refused: the link must never reach a terminal or a pipe', () => {
    for (const path of ['/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/fd/1', '/proc/self/fd/1', '/sys/x']) {
      expect(linkPathProblem(path)).toContain('never prints the link');
      expect(writeLinkFile(path, LINK, { replace: false })).toContain('never prints the link');
      expect(writeLinkFile(path, LINK, { replace: true })).toContain('never prints the link');
    }
  });

  test('a bad file name is refused', () => {
    expect(linkPathProblem('/tmp/..')).toBeDefined();
    expect(linkPathProblem('')).toBeDefined();
    expect(linkPathProblem('/tmp/a\u0001b')).toBeDefined();
    expect(linkPathProblem('/tmp/ok.txt')).toBeUndefined();
  });

  test('a relative path is taken from the working folder', () => {
    const dir = folder();
    expect(writeLinkFile('rel.txt', LINK, { replace: false, cwd: dir })).toBeUndefined();
    expect(readFileSync(join(dir, 'rel.txt'), 'utf8')).toBe(`${LINK}\n`);
  });
});

describe('forgetting the link file', () => {
  test('deletes a plain file of ours', () => {
    const dir = folder();
    writeFileSync(join(dir, 'l'), LINK);
    expect(forgetLinkFile(join(dir, 'l'))).toBeUndefined();
    expect(existsSync(join(dir, 'l'))).toBe(false);
  });

  test('never deletes through a link: the link is refused and its target survives', () => {
    const dir = folder();
    writeFileSync(join(dir, 'precious'), 'p');
    symlinkSync(join(dir, 'precious'), join(dir, 'l'));
    expect(forgetLinkFile(join(dir, 'l'))).toContain('not a plain file');
    expect(existsSync(join(dir, 'precious'))).toBe(true);
    expect(lstatSync(join(dir, 'l')).isSymbolicLink()).toBe(true);
  });

  test('refuses a folder, a hard-linked file, a missing file and a file that is not ours', () => {
    const dir = folder();
    mkdirSync(join(dir, 'd'));
    expect(forgetLinkFile(join(dir, 'd'))).toContain('not a plain file');
    writeFileSync(join(dir, 'a'), 'x');
    linkSync(join(dir, 'a'), join(dir, 'b'));
    expect(forgetLinkFile(join(dir, 'a'))).toContain('not a plain file');
    expect(existsSync(join(dir, 'a'))).toBe(true);
    expect(forgetLinkFile(join(dir, 'missing'))).toContain('does not exist');
    writeFileSync(join(dir, 'mine'), 'x');
    if (uid !== undefined) expect(forgetLinkFile(join(dir, 'mine'), { uid: uid + 1 })).toBeDefined();
    expect(existsSync(join(dir, 'mine'))).toBe(true);
  });
});

describe('one minter per instance', () => {
  test('a second take is refused while the first holds it, and is allowed after release', () => {
    const dir = folder();
    const path = join(dir, 'link.lock');
    const first = acquireLinkLock(path, 4242, () => true);
    expect(first.held).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('4242\n');
    const second = acquireLinkLock(path, 5555, () => true);
    expect(second).toEqual({ held: false, holder: 4242 });
    if (first.held) first.release();
    expect(existsSync(path)).toBe(false);
    expect(acquireLinkLock(path, 5555, () => true).held).toBe(true);
  });

  test('a lock whose process is gone is stale and is taken over', () => {
    const dir = folder();
    const path = join(dir, 'link.lock');
    writeFileSync(path, '4242\n');
    const taken = acquireLinkLock(path, 5555, pid => pid !== 4242);
    expect(taken.held).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('5555\n');
  });

  test('release removes only a lock this process holds', () => {
    const dir = folder();
    const path = join(dir, 'link.lock');
    const mine = acquireLinkLock(path, 1111, () => true);
    writeFileSync(path, '2222\n');
    if (mine.held) mine.release();
    expect(readFileSync(path, 'utf8')).toBe('2222\n');
  });

  test('a link planted where the lock goes is not followed', () => {
    const dir = folder();
    writeFileSync(join(dir, 'precious'), '1\n');
    symlinkSync(join(dir, 'precious'), join(dir, 'link.lock'));
    const attempt = acquireLinkLock(join(dir, 'link.lock'), 5555, () => false);
    expect(readFileSync(join(dir, 'precious'), 'utf8')).toBe('1\n');
    expect(attempt.held === true || attempt.held === false).toBe(true);
  });

  test('the real pid check sees this process as alive and a huge pid as gone', () => {
    const dir = folder();
    const path = join(dir, 'link.lock');
    writeFileSync(path, `${process.pid}\n`);
    expect(acquireLinkLock(path, 1)).toEqual({ held: false, holder: process.pid });
    writeFileSync(path, '2147483646\n');
    expect(acquireLinkLock(path, 1).held).toBe(true);
  });
});
