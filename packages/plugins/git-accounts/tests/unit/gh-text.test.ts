/** `--body-file`: read on the ferret's side, sent as text. */
import { describe, expect, test } from 'bun:test';
import { withFileTexts } from '../../cli/gh-text.ts';
import { MAX_GH_ARG_LENGTH } from '../../contract/index.ts';

const files: Readonly<Record<string, string>> = {
  '/w/a.md': 'Apples',
  '-': 'typed',
  '/big': 'x'.repeat(MAX_GH_ARG_LENGTH + 1),
};
const ports = {
  isOwnFile: async (path: string) => path in files || path === '/closed',
  readText: async (path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error('closed');
    return text;
  },
};
const read = async (...argv: string[]) => await withFileTexts(argv, '/w', ports);

describe('a text from a file', () => {
  test('takes the place of its name, for the commands that have a text', async () => {
    const body = ['pr', 'create', '--body', 'Apples', '--title', 't'];
    for (const flag of [['--body-file', 'a.md'], ['-F', '/w/a.md'], ['--body-file=a.md']])
      expect(await read('pr', 'create', ...flag, '--title', 't')).toEqual({ argv: body });
    expect(await read('issue', 'comment', '4', '-F', '-')).toEqual({
      argv: ['issue', 'comment', '4', '--body', 'typed'],
    });
    expect(await read('release', 'edit', 'v1', '--notes-file', 'a.md')).toEqual({
      argv: ['release', 'edit', 'v1', '--notes', 'Apples'],
    });
  });

  test('gh api keeps its fields, and nothing else is read', async () => {
    for (const argv of [
      ['api', 'x', '-F', 'a=1'],
      ['pr', 'list'],
      ['pr', 'create', '--notes-file', 'a.md'],
    ])
      expect(await read(...argv)).toEqual({ argv });
  });

  test('no file, no name or a text GitHub does not take is said', async () => {
    expect(await read('pr', 'edit', '1', '-F')).toEqual({ refused: expect.stringContaining('needs a file') });
    expect(await read('pr', 'edit', '1', '--body-file=')).toEqual({ refused: expect.stringContaining('needs a file') });
    expect(await read('pr', 'edit', '1', '-F', 'none.md')).toEqual({
      refused: expect.stringContaining('no file of this'),
    });
    expect(await read('pr', 'edit', '1', '-F', '/closed')).toEqual({
      refused: expect.stringContaining('no readable file'),
    });
    expect(await read('pr', 'edit', '1', '-F', '/big')).toEqual({ refused: expect.stringContaining('longer than') });
  });
});
