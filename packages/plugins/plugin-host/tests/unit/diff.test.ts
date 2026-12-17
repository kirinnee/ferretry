import { describe, expect, test } from 'bun:test';
import { renderChanges, changeStat } from '../../daemon/lib/diff.ts';
import { files } from './support.ts';

describe('the diff the owner reads', () => {
  test('a first version shows every file in full', () => {
    const diff = renderChanges(undefined, files({ 'manifest.ts': 'one\ntwo\n' }));
    expect(diff).toContain('--- /dev/null');
    expect(diff).toContain('+++ b/manifest.ts');
    expect(diff).toContain('+one');
    expect(diff).toContain('+two');
  });

  test('a change shows its lines with three lines of context, and untouched files are left out', () => {
    const before = files({ a: 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n', b: 'same' });
    const after = files({ a: 'l1\nl2\nl3\nl4\nCHANGED\nl6\nl7\nl8\n', b: 'same' });
    const diff = renderChanges(before, after);
    expect(diff).toContain('-l5');
    expect(diff).toContain('+CHANGED');
    expect(diff).toContain(' l2');
    expect(diff).not.toContain('b/b');
    expect(diff).toContain('@@ -2,7 +2,7 @@');
  });

  test('two edits far apart are two hunks, and close ones are one', () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line${String(index)}`);
    const far = lines.map((line, index) => (index === 2 || index === 25 ? `${line}!` : line));
    expect(
      renderChanges(files({ a: `${lines.join('\n')}\n` }), files({ a: `${far.join('\n')}\n` })).split('@@ -').length -
        1,
    ).toBe(2);
    const near = lines.map((line, index) => (index === 2 || index === 4 ? `${line}!` : line));
    expect(
      renderChanges(files({ a: `${lines.join('\n')}\n` }), files({ a: `${near.join('\n')}\n` })).split('@@ -').length -
        1,
    ).toBe(1);
  });

  test('a removed file is named, a new file is shown, an unchanged folder is empty', () => {
    expect(renderChanges(files({ gone: 'x' }), files({}))).toContain('(file removed)');
    expect(renderChanges(files({ a: 'x' }), files({ a: 'x', b: 'new' }))).toContain('+new');
    expect(renderChanges(files({ a: 'x' }), files({ a: 'x' }))).toBe('');
  });

  test('a binary file is named with its size, never dumped', () => {
    const binary = new Map([['logo.png', new Uint8Array([0xff, 0xfe, 0x00, 0x80])]]);
    expect(renderChanges(undefined, binary)).toContain('(binary file, 4 bytes)');
    const changed = new Map([['logo.png', new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x81])]]);
    expect(renderChanges(binary, changed)).toContain('was 4 bytes');
  });

  test('a huge rewrite is one removal and one addition rather than a slow match', () => {
    const big = (tag: string) => `${Array.from({ length: 2500 }, (_, index) => `${tag}${String(index)}`).join('\n')}\n`;
    const diff = renderChanges(files({ a: big('x') }), files({ a: big('y') }));
    expect(diff).toContain('-x0');
    expect(diff).toContain('+y2499');
  });

  test('lines added at the end and an empty before work', () => {
    expect(renderChanges(files({ a: '' }), files({ a: 'x\n' }))).toContain('+x');
    expect(renderChanges(files({ a: 'x' }), files({ a: 'x\ny' }))).toContain('+y');
  });

  test('matches lines around an insertion and a deletion in the middle', () => {
    const diff = renderChanges(files({ a: 'a\nb\nc\nd\n' }), files({ a: 'a\nx\nc\n' }));
    expect(diff).toContain('-b');
    expect(diff).toContain('+x');
    expect(diff).toContain('-d');
  });
});

describe('the stat above the diff', () => {
  test('counts added and removed lines per changed file, in path order, and leaves unchanged files out', () => {
    const stat = changeStat(
      files({ a: 'x\ny\n', same: 's', gone: 'g\n' }),
      files({ a: 'x\nz\nw\n', same: 's', fresh: 'n1\nn2\n' }),
    );
    expect(stat).toEqual([
      { path: 'a', added: 2, removed: 1, binary: false },
      { path: 'fresh', added: 2, removed: 0, binary: false },
      { path: 'gone', added: 0, removed: 1, binary: false },
    ]);
    expect(changeStat(undefined, files({ only: 'one\n' }))).toEqual([
      { path: 'only', added: 1, removed: 0, binary: false },
    ]);
  });

  test('a binary file is named, not counted', () => {
    const png = new Map([['logo.png', new Uint8Array([0xff, 0xfe, 0x00, 0x80])]]);
    expect(changeStat(undefined, png)).toEqual([{ path: 'logo.png', added: 0, removed: 0, binary: true }]);
    expect(changeStat(png, files({ 'logo.png': 'now text' }))).toEqual([
      { path: 'logo.png', added: 0, removed: 0, binary: true },
    ]);
  });
});
