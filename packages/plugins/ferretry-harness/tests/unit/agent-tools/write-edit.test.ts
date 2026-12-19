// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/{write,edit}.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

describe('write', () => {
  test('creates, then overwrites', async () => {
    const rig = makeRig();
    const file = join(rig.cwd, 'new.txt');
    expect(await rig.call('write', { filePath: file, content: 'a' })).toEqual({
      ok: true,
      text: 'Wrote file successfully.',
    });
    await rig.call('write', { filePath: file, content: 'b' });
    expect(readFileSync(file, 'utf8')).toBe('b');
  });

  test('keeps an existing BOM', async () => {
    const rig = makeRig();
    const file = join(rig.cwd, 'bom.txt');
    writeFileSync(file, '﻿old');
    await rig.call('write', { filePath: file, content: 'new' });
    expect(readFileSync(file, 'utf8')).toBe('﻿new');
  });

  test('a directory is refused; missing content is a schema error', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'd'));
    expect((await rig.call('write', { filePath: 'd', content: 'x' })).ok).toBe(false);
    expect((await rig.call('write', { filePath: 'f.txt' })).text).toContain('invalid arguments');
  });

  test('two writes to one file never interleave', async () => {
    const rig = makeRig();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => rig.call('write', { filePath: 'race.txt', content: `v${i}` })),
    );
    expect(readFileSync(join(rig.cwd, 'race.txt'), 'utf8')).toMatch(/^v\d+$/);
  });
});

describe('edit', () => {
  test('replaces one exact occurrence', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'f.txt'), 'hello world\n');
    expect(await rig.call('edit', { filePath: 'f.txt', oldString: 'world', newString: 'there' })).toEqual({
      ok: true,
      text: 'Edit applied successfully.',
    });
    expect(readFileSync(join(rig.cwd, 'f.txt'), 'utf8')).toBe('hello there\n');
  });

  test('ambiguous without replaceAll; replaceAll replaces every one', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'f.txt'), 'a b a\n');
    const ambiguous = await rig.call('edit', { filePath: 'f.txt', oldString: 'a', newString: 'z' });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.text).toContain('Found multiple matches');
    await rig.call('edit', { filePath: 'f.txt', oldString: 'a', newString: 'z', replaceAll: true });
    expect(readFileSync(join(rig.cwd, 'f.txt'), 'utf8')).toBe('z b z\n');
  });

  test('empty oldString creates a new file, refuses an existing one', async () => {
    const rig = makeRig();
    expect((await rig.call('edit', { filePath: 'made/new.txt', oldString: '', newString: 'fresh' })).ok).toBe(true);
    expect(readFileSync(join(rig.cwd, 'made/new.txt'), 'utf8')).toBe('fresh');
    const again = await rig.call('edit', { filePath: 'made/new.txt', oldString: '', newString: 'x' });
    expect(again.text).toContain('oldString cannot be empty when editing an existing file');
  });

  test('identical strings, missing files and directories are refused', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'd'));
    expect((await rig.call('edit', { filePath: 'x', oldString: 'a', newString: 'a' })).text).toContain(
      'No changes to apply',
    );
    expect((await rig.call('edit', { filePath: 'missing.txt', oldString: 'a', newString: 'b' })).text).toContain(
      'not found',
    );
    expect((await rig.call('edit', { filePath: 'd', oldString: 'a', newString: 'b' })).text).toContain(
      'is a directory',
    );
  });

  test('CRLF files keep CRLF; a BOM is kept', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'crlf.txt'), '﻿one\r\ntwo\r\nthree\r\n');
    await rig.call('edit', { filePath: 'crlf.txt', oldString: 'one\ntwo', newString: 'uno\ndos' });
    expect(readFileSync(join(rig.cwd, 'crlf.txt'), 'utf8')).toBe('﻿uno\r\ndos\r\nthree\r\n');
  });

  test('the fuzzy chain: an indentation mismatch from the model still lands', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'code.ts'), 'function f() {\n\t\treturn 1;\n}\n');
    const out = await rig.call('edit', {
      filePath: 'code.ts',
      oldString: 'function f() {\n  return 1;\n}',
      newString: 'function f() {\n  return 2;\n}',
    });
    expect(out.ok).toBe(true);
    expect(readFileSync(join(rig.cwd, 'code.ts'), 'utf8')).toBe('function f() {\n  return 2;\n}\n');
  });

  test('concurrent edits of one file both land', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'c.txt'), 'AAA\nBBB\n');
    const [a, b] = await Promise.all([
      rig.call('edit', { filePath: 'c.txt', oldString: 'AAA', newString: 'aaa' }),
      rig.call('edit', { filePath: 'c.txt', oldString: 'BBB', newString: 'bbb' }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(readFileSync(join(rig.cwd, 'c.txt'), 'utf8')).toBe('aaa\nbbb\n');
  });
});
