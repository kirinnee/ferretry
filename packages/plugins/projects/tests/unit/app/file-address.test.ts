import { describe, expect, it } from 'bun:test';
import { fileAddressOf, fileHref, isFilePath } from '../../../app/features/file-reader/file-address.ts';
import { askWords } from '../../../app/features/file-reader/ask-words.ts';

describe('the address of an open project file', () => {
  it('names the file and the marked lines, and writes them back the same way', () => {
    expect(fileAddressOf('?tab=files&file=src%2Fa.ts')).toEqual({ path: 'src/a.ts' });
    expect(fileAddressOf('?tab=files&file=src%2Fa.ts&lines=12-14')).toEqual({
      path: 'src/a.ts',
      selection: { line: 12, endLine: 14 },
    });
    expect(fileAddressOf('?file=a.ts&lines=7')).toEqual({ path: 'a.ts', selection: { line: 7 } });
    expect(fileHref('/d/m/projects/p', 'src/a.ts', { line: 12, endLine: 14 })).toBe(
      '/d/m/projects/p?tab=files&file=src%2Fa.ts&lines=12-14',
    );
  });

  it('carries the finder search the file was opened from, so Back returns to that list', () => {
    expect(fileHref('/d/m/projects/p', 'src/a.ts', undefined, 'entry')).toBe(
      '/d/m/projects/p?tab=files&file=src%2Fa.ts&find=entry',
    );
    expect(fileAddressOf('?tab=files&file=src%2Fa.ts&find=entry')).toEqual({ path: 'src/a.ts', find: 'entry' });
    expect(fileAddressOf('?file=a.ts&find=')).toEqual({ path: 'a.ts' });
  });

  it('names no file for a path the daemon would refuse, and ignores a bad range', () => {
    for (const bad of ['', '/etc/passwd', '../x', 'a/./b', 'a//b', 'a/', 'a\\b', 'a%0Ab'])
      expect(fileAddressOf(`?file=${bad.includes('%') ? bad : encodeURIComponent(bad)}`)).toBeUndefined();
    expect(isFilePath('src/a.ts')).toBe(true);
    expect(fileAddressOf('?file=a.ts&lines=9-3')).toEqual({ path: 'a.ts' });
    expect(fileAddressOf('?file=a.ts&lines=0')).toEqual({ path: 'a.ts' });
  });
});

describe('the words "Ask a ferret about this" puts in a box', () => {
  it('names the path and lines, then quotes the text as "> " lines, and leaves room to write', () => {
    expect(askWords({ path: 'src/a.ts', text: 'one\ntwo', selection: { line: 2, endLine: 3 } })).toBe(
      'src/a.ts:2-3\n\n> one\n> two\n\n',
    );
    expect(askWords({ path: 'src/a.ts', text: '' })).toBe('src/a.ts\n\n');
  });
});
