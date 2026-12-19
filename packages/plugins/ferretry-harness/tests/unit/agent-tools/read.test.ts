// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/read.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

describe('read', () => {
  test('lines are numbered, with the path/type/content envelope', async () => {
    const rig = makeRig();
    const file = join(rig.cwd, 'a.txt');
    writeFileSync(file, 'one\ntwo\nthree\n');
    const out = await rig.call('read', { filePath: file });
    expect(out.ok).toBe(true);
    expect(out.text).toBe(
      `<path>${file}</path>\n<type>file</type>\n<content>\n1: one\n2: two\n3: three\n\n(End of file - total 3 lines)\n</content>`,
    );
  });

  test('offset and limit, with the continue hint', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'n.txt'), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n'));
    const out = await rig.call('read', { filePath: 'n.txt', offset: 3, limit: 2 });
    expect(out.text).toContain('3: l3\n4: l4\n');
    expect(out.text).not.toContain('5: l5');
    expect(out.text).toContain('(Showing lines 3-4 of 10. Use offset=5 to continue.)');
  });

  test('default is 2000 lines', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'big.txt'), Array.from({ length: 2500 }, (_, i) => `x${i + 1}`).join('\n'));
    const out = await rig.call('read', { filePath: 'big.txt' });
    expect(out.text).toContain('2000: x2000');
    expect(out.text).not.toContain('2001: x2001');
    expect(out.text).toContain('(Showing lines 1-2000 of 2500. Use offset=2001 to continue.)');
  });

  test('a line longer than 2000 characters is cut with the marker', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'long.txt'), `${'a'.repeat(2500)}\nshort\n`);
    const out = await rig.call('read', { filePath: 'long.txt' });
    expect(out.text).toContain(`1: ${'a'.repeat(2000)}... (line truncated to 2000 chars)`);
    expect(out.text).toContain('2: short');
  });

  test('output is capped at 50 KB', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'wide.txt'), Array.from({ length: 200 }, () => 'y'.repeat(1000)).join('\n'));
    const out = await rig.call('read', { filePath: 'wide.txt' });
    expect(out.text).toContain('(Output capped at 50 KB. Showing lines 1-');
    expect(Buffer.byteLength(out.text)).toBeLessThan(52 * 1024);
  });

  test('a directory lists sorted entries, folders with a slash', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'sub'));
    writeFileSync(join(rig.cwd, 'b.txt'), '');
    writeFileSync(join(rig.cwd, 'a.txt'), '');
    const out = await rig.call('read', { filePath: rig.cwd });
    expect(out.text).toBe(
      `<path>${rig.cwd}</path>\n<type>directory</type>\n<entries>\na.txt\nb.txt\nsub/\n\n(3 entries)\n</entries>`,
    );
    const part = await rig.call('read', { filePath: rig.cwd, limit: 1 });
    expect(part.text).toContain("(Showing 1 of 3 entries. Use 'offset' parameter to read beyond entry 2)");
  });

  test('a symlinked directory inside cwd is listed with a slash', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'real'));
    symlinkSync(join(rig.cwd, 'real'), join(rig.cwd, 'alias'));
    expect((await rig.call('read', { filePath: rig.cwd })).text).toContain('alias/\nreal/');
  });

  test('a missing file suggests near names', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'readme.md'), '');
    const out = await rig.call('read', { filePath: join(rig.cwd, 'readme') });
    expect(out.ok).toBe(false);
    expect(out.text).toContain('File not found');
    expect(out.text).toContain(join(rig.cwd, 'readme.md'));
  });

  test('offset beyond the end, binary files, empty files', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'two.txt'), 'a\nb\n');
    expect((await rig.call('read', { filePath: 'two.txt', offset: 9 })).text).toBe(
      'Offset 9 is out of range for this file (2 lines)',
    );
    writeFileSync(join(rig.cwd, 'x.bin'), Buffer.from([1, 2, 0, 3]));
    expect((await rig.call('read', { filePath: 'x.bin' })).text).toContain('Cannot read binary file');
    writeFileSync(join(rig.cwd, 'empty.txt'), '');
    expect((await rig.call('read', { filePath: 'empty.txt' })).text).toContain('(End of file - total 0 lines)');
  });

  test('CRLF files read as lines; an unterminated last line is kept', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'crlf.txt'), 'a\r\nb\r\nc');
    expect((await rig.call('read', { filePath: 'crlf.txt' })).text).toContain('1: a\n2: b\n3: c\n');
  });

  test('images and PDFs are named, not dumped', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    writeFileSync(join(rig.cwd, 'd.pdf'), '%PDF-1.4\n');
    expect((await rig.call('read', { filePath: 'p.png' })).text).toContain('Cannot read image file');
    expect((await rig.call('read', { filePath: 'd.pdf' })).text).toContain('Cannot read PDF file');
  });

  test('bad input is told what to fix', async () => {
    const rig = makeRig();
    const out = await rig.call('read', { filePath: 3 });
    expect(out.ok).toBe(false);
    expect(out.text).toContain('The read tool was called with invalid arguments: filePath');
    expect(out.text).toContain('Please rewrite the input so it satisfies the expected schema.');
  });
});
