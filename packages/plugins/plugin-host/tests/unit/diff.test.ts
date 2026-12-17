import { describe, expect, test } from 'bun:test';
import { diffFolders } from '../../daemon/lib/diff.ts';

const renderChanges = (before: Parameters<typeof diffFolders>[0], after: Parameters<typeof diffFolders>[1]): string =>
  diffFolders(before, after).text;
const changeStat = (before: Parameters<typeof diffFolders>[0], after: Parameters<typeof diffFolders>[1]) =>
  diffFolders(before, after).stat;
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

describe('the diff is bounded for the whole folder, not per file (it runs on the daemon main loop)', () => {
  test('the old per-file shape — eight files that each fill a table, twice over — cannot happen: total cells are capped', () => {
    const lines = (tag: string) =>
      Array.from({ length: 1000 }, (_, i) => (i % 2 === 0 && i > 0 ? `c${String(i)}` : `${tag}${String(i)}`)).join(
        '\n',
      );
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    for (let index = 0; index < 8; index += 1) {
      before[`f${String(index)}`] = lines('x');
      after[`f${String(index)}`] = lines('y');
    }
    const { stat } = diffFolders(files(before), files(after));
    // Only the first file could be matched; the other seven are shown whole.
    expect(stat.filter(file => file.added === 501)).toHaveLength(1);
    expect(stat.filter(file => file.added === 1000)).toHaveLength(7);
  });

  test('the cell budget is shared: the file after the budget is spent is shown whole, and every changed line is still there', () => {
    // Half the lines are shared, and the first and last differ, so nothing is trimmed: 1000 x 1000 = 1 M cells, all of the budget.
    const side = (tag: string) =>
      Array.from({ length: 1000 }, (_, index) =>
        index % 2 === 0 && index > 0 ? `c${String(index)}` : `${tag}${String(index)}`,
      ).join('\n');
    const before = files({ a: side('x'), b: side('x') });
    const after = files({ a: side('y'), b: side('y') });
    const { stat, text } = diffFolders(before, after);
    // `a` was matched by the longest common subsequence: only the lines that really differ.
    expect(stat[0]).toEqual({ path: 'a', added: 501, removed: 501, binary: false });
    // `b` came after the budget was spent: all of its old lines removed and all of its new lines added, none left out.
    expect(stat[1]).toEqual({ path: 'b', added: 1000, removed: 1000, binary: false });
    expect(text).toContain('-c998');
    expect(text).toContain('+c998');
    expect(text).toContain('+y999');
  });

  test('the stat is made from the same edit script as the diff', () => {
    const before = files({ a: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n' });
    const after = files({ a: 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nplus\n' });
    const { stat, text } = diffFolders(before, after);
    expect(stat).toEqual([{ path: 'a', added: 2, removed: 1, binary: false }]);
    expect(text.split('\n').filter(line => /^[-+][^-+]/u.test(line))).toHaveLength(3);
  });

  test('hunks carry line numbers, three lines of context, and a short gap joins two changes', () => {
    const lines = Array.from({ length: 30 }, (_, index) => `l${String(index + 1)}`);
    const edit = (...at: number[]) =>
      lines.map((line, index) => (at.includes(index + 1) ? `${line}!` : line)).join('\n');
    const joined = diffFolders(files({ a: lines.join('\n') }), files({ a: edit(10, 16) })).text;
    expect(joined.match(/^@@/gmu)).toHaveLength(1);
    expect(joined).toContain('@@ -7,13 +7,13 @@');
    const apart = diffFolders(files({ a: lines.join('\n') }), files({ a: edit(10, 18) })).text;
    expect(apart.match(/^@@/gmu)).toHaveLength(2);
    expect(apart).toContain('@@ -7,7 +7,7 @@');
    expect(apart).toContain('@@ -15,7 +15,7 @@');
  });
});

describe('what the owner reads shows what is hidden in it', () => {
  test('an invisible or direction-changing character is written out, in a line and in a file name', () => {
    const { text, stat } = diffFolders(undefined, files({ 'a‮b.ts': 'const access = "user‮ ⁦// ";\n' }));
    expect(text).toContain('\\u{202E}');
    expect(text).toContain('\\u{2066}');
    expect(text).not.toContain('‮');
    expect(stat[0]?.path).toBe('a\\u{202E}b.ts');
  });
});

describe('a removed file', () => {
  test('is counted by its lines, or named as binary when it was not text', () => {
    const png = new Map([['logo.png', new Uint8Array([0xff, 0xfe, 0x00, 0x80])]]);
    expect(diffFolders(png, files({})).stat).toEqual([{ path: 'logo.png', added: 0, removed: 0, binary: true }]);
    expect(diffFolders(files({ gone: 'a\nb\n' }), files({})).stat).toEqual([
      { path: 'gone', added: 0, removed: 2, binary: false },
    ]);
  });
});
