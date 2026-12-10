import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SLOT_YAML_MAX_BYTES } from './login-files.ts';
import { ENTRY_NAME_MAX_BYTES, entryNameProblem, readSlotFile, readSlotLoginYaml } from './slot-files.ts';

let work: string;
let home: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-try-slot-files-'));
  home = join(work, 'home');
  mkdirSync(join(home, 'config', 'logins'), { recursive: true });
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** A file of the owner's outside the slot home, with the shape of a login yaml, that must never be read. */
const outsideLogins = () => {
  const dir = join(work, 'outside-logins');
  mkdirSync(dir);
  writeFileSync(join(dir, 'a.yaml'), 'harness: claude-code\nstore: host\n');
  return dir;
};

describe('a name taken from a container', () => {
  test.each([
    ['../x', 'slash'],
    ['a/b', 'slash'],
    ['a\\b', 'slash'],
    ['..', 'dot'],
    ['.', 'dot'],
    ['a\0b', 'control'],
    ['a\nb', 'control'],
    ['a\x1bb', 'control'],
    ['a\x7fb', 'control'],
    ['', 'empty'],
    ['x'.repeat(ENTRY_NAME_MAX_BYTES + 72), 'over'],
    ['é'.repeat(65), 'over'],
  ])('%j is refused', (name, word) => {
    expect(entryNameProblem(name)).toContain(word);
  });
  test('a value that is not a string is refused', () => {
    for (const value of [undefined, null, 7, {}, ['a']]) expect(entryNameProblem(value)).toBeDefined();
  });
  test('ordinary names pass, 128 bytes included', () => {
    for (const name of ['claude-code', 'host_login.2', 'x'.repeat(128), 'é'.repeat(64), '.hidden', '..a']) {
      expect(entryNameProblem(name)).toBeUndefined();
    }
  });
  test.each(['../x', 'a/b', '..', '.', 'a\0b', 'a\x01b', '', 'x'.repeat(200)])(
    'a login id of %j is refused and nothing is read',
    id => {
      outsideLogins();
      expect(readSlotLoginYaml(home, id).kind).toBe('refused');
    },
  );
  test('without the check, ../x would have reached a real file (the test is not vacuous)', () => {
    writeFileSync(join(home, 'config', 'x.yaml'), 'harness: claude-code\nstore: host\n');
    expect(existsSync(join(home, 'config', 'logins', '../x.yaml'))).toBe(true);
    expect(readSlotLoginYaml(home, '../x')).toMatchObject({ kind: 'refused' });
  });
});

describe('reading under the slot home', () => {
  test('a normal layout is read', () => {
    writeFileSync(join(home, 'config', 'logins', 'host-claude.yaml'), 'harness: claude-code\nstore: host\n');
    expect(readSlotLoginYaml(home, 'host-claude')).toEqual({ kind: 'ok', text: 'harness: claude-code\nstore: host\n' });
  });
  test('a missing login file is missing, and so is a missing config folder', () => {
    expect(readSlotLoginYaml(home, 'nope')).toEqual({ kind: 'missing' });
    rmSync(join(home, 'config'), { recursive: true });
    expect(readSlotLoginYaml(home, 'nope')).toEqual({ kind: 'missing' });
  });
  test('a symlinked config folder is refused without reading through it', () => {
    const dir = outsideLogins();
    rmSync(join(home, 'config'), { recursive: true });
    mkdirSync(join(work, 'outside-config'));
    symlinkSync(dir, join(work, 'outside-config', 'logins'));
    symlinkSync(join(work, 'outside-config'), join(home, 'config'));
    const read = readSlotLoginYaml(home, 'a');
    expect(read.kind).toBe('refused');
  });
  test('a symlinked logins folder is refused without reading through it', () => {
    const dir = outsideLogins();
    rmSync(join(home, 'config', 'logins'), { recursive: true });
    symlinkSync(dir, join(home, 'config', 'logins'));
    expect(readSlotLoginYaml(home, 'a')).toMatchObject({ kind: 'refused' });
  });
  test('a symlinked slot home itself is refused', () => {
    const real = join(work, 'real-home');
    mkdirSync(join(real, 'config', 'logins'), { recursive: true });
    writeFileSync(join(real, 'config', 'logins', 'a.yaml'), 'store: host\n');
    const link = join(work, 'linked-home');
    symlinkSync(real, link);
    expect(readSlotLoginYaml(link, 'a')).toMatchObject({ kind: 'refused' });
  });
  test('a symlinked leaf is refused and its target is not read', () => {
    const dir = outsideLogins();
    symlinkSync(join(dir, 'a.yaml'), join(home, 'config', 'logins', 'a.yaml'));
    expect(readSlotLoginYaml(home, 'a')).toMatchObject({ kind: 'refused' });
  });
  test('a dangling symlinked leaf is refused', () => {
    symlinkSync(join(work, 'nowhere'), join(home, 'config', 'logins', 'a.yaml'));
    expect(readSlotLoginYaml(home, 'a')).toMatchObject({ kind: 'refused' });
  });
  test('a FIFO leaf is refused at once; a hard-linked leaf is refused', () => {
    const fifo = join(home, 'config', 'logins', 'f.yaml');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const started = Date.now();
    expect(readSlotLoginYaml(home, 'f')).toMatchObject({ kind: 'refused' });
    expect(Date.now() - started).toBeLessThan(1000);
    const owner = join(work, 'owner.txt');
    writeFileSync(owner, 'owner data');
    linkSync(owner, join(home, 'config', 'logins', 'h.yaml'));
    expect(readSlotLoginYaml(home, 'h')).toMatchObject({ kind: 'refused' });
  });
  test('a folder where the file should be is refused', () => {
    mkdirSync(join(home, 'config', 'logins', 'd.yaml'));
    expect(readSlotLoginYaml(home, 'd')).toMatchObject({ kind: 'refused' });
  });
  test('an oversized yaml says "too large" and is not read', () => {
    writeFileSync(join(home, 'config', 'logins', 'big.yaml'), 'x'.repeat(SLOT_YAML_MAX_BYTES + 1));
    const read = readSlotLoginYaml(home, 'big');
    expect(read).toMatchObject({ kind: 'refused' });
    expect(JSON.stringify(read)).toContain('too large');
  });
  test('a folder not owned by the caller is refused', () => {
    const me = process.getuid?.() ?? 0;
    writeFileSync(join(home, 'config', 'logins', 'a.yaml'), 'store: host\n');
    expect(readSlotFile(home, ['config', 'logins'], 'a.yaml', undefined, me + 1)).toMatchObject({ kind: 'refused' });
    expect(readSlotFile(home, ['config', 'logins'], 'a.yaml', undefined, me).kind).toBe('ok');
  });
});
