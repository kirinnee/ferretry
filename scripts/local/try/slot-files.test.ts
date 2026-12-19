import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { spawn } from 'bun';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

describe('walking by descriptor', () => {
  test('a login file inside a folder swapped for a link meanwhile is never read from outside (the race)', async () => {
    // The stand-in container swaps `config` (a real folder holding its own yaml) with `config-link` (a link to a folder of
    // the HOST's, outside the slot home, holding a login yaml of the same name) as fast as it can while the host reads.
    const outside = join(work, 'outside');
    mkdirSync(join(outside, 'logins'), { recursive: true });
    writeFileSync(join(outside, 'logins', 'x.yaml'), 'HOST-FILE-OUTSIDE\n');
    writeFileSync(join(home, 'config', 'logins', 'x.yaml'), 'harness: claude-code\nstore: host\n');
    symlinkSync(outside, join(home, 'config-link'));
    const swapper = spawn(
      ['bun', join(import.meta.dir, 'slot-swapper.ts'), join(home, 'config'), join(home, 'config-link')],
      {
        stdout: 'pipe',
        stderr: 'inherit',
      },
    );
    try {
      const reader = swapper.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('ready');
      const counts = { outside: 0, own: 0, refused: 0, missing: 0 };
      for (let index = 0; index < 4000; index += 1) {
        const read = readSlotLoginYaml(home, 'x');
        if (read.kind === 'ok') counts[read.text.includes('HOST-FILE-OUTSIDE') ? 'outside' : 'own'] += 1;
        else counts[read.kind] += 1;
      }
      expect(counts.outside).toBe(0);
      // Not vacuous: the swap really happened between reads (both a read of the container's own file and a refusal occurred).
      expect(counts.own).toBeGreaterThan(0);
      expect(counts.refused + counts.missing).toBeGreaterThan(0);
    } finally {
      swapper.kill();
      await swapper.exited;
    }
  }, 60_000);
  test('a missing slot home is missing, and a slot home that is a file is refused', () => {
    expect(readSlotLoginYaml(join(work, 'nowhere'), 'a')).toEqual({ kind: 'missing' });
    writeFileSync(join(work, 'file'), 'x');
    expect(readSlotLoginYaml(join(work, 'file'), 'a')).toMatchObject({ kind: 'refused' });
  });
  test('every descriptor is closed: thousands of reads, refused ones included, leak none', () => {
    writeFileSync(join(home, 'config', 'logins', 'a.yaml'), 'store: host\n');
    symlinkSync(join(work, 'nowhere'), join(home, 'config', 'logins', 'l.yaml'));
    mkdirSync(join(home, 'config', 'logins', 'd.yaml'));
    const open = () => readdirSync('/proc/self/fd').length;
    const before = open();
    for (let index = 0; index < 3000; index += 1) {
      for (const id of ['a', 'l', 'd', 'nope', '../x']) readSlotLoginYaml(home, id);
    }
    expect(open()).toBeLessThanOrEqual(before + 2);
  });
});
