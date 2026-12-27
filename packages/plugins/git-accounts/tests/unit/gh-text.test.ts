/** `--body-file`: read on the ferret's side, sent as text. */
import { describe, expect, test } from 'bun:test';
import { withFileTexts } from '../../cli/gh-text.ts';
import { MAX_GH_ARG_LENGTH, START_RULES } from '../../contract/index.ts';
import { judgeGh } from '../../daemon/features/gh-run/gh-policy.ts';
import { ghWriteRefusal } from '../../daemon/features/push-check/gh-write.ts';
import { checkGhArgs } from '../../daemon/lib/gh-guard.ts';
import { account, project } from '../support/push-check-world.ts';

const files: Readonly<Record<string, string>> = {
  '/w/a.md': 'Apples',
  '-': 'typed',
  '/big': 'x'.repeat(MAX_GH_ARG_LENGTH + 1),
};
const ports = {
  ownFile: async (path: string) => (path in files || path === '/closed' ? path : undefined),
  readText: async (path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error('closed');
    return text;
  },
};
const read = async (...argv: string[]) => await withFileTexts(argv, '/w', ports);

test('with no home folder known only standard input is read', async () => {
  const blind = { ...ports, ownFile: undefined };
  expect(await withFileTexts(['pr', 'create', '--body-file', 'a.md'], '/w', blind)).toEqual({
    refused:
      '--body-file: HOME is not set here, so fy cannot tell this repository from a home folder. Set HOME, or use -.',
  });
  expect(await withFileTexts(['pr', 'create', '-F', '-'], '/w', blind)).toEqual({
    argv: ['pr', 'create', '--body=typed'],
  });
});

describe('a text from a file', () => {
  test('takes the place of its name, for the commands that have a text', async () => {
    const body = ['pr', 'create', '--body=Apples', '--title', 't'];
    for (const flag of [['--body-file', 'a.md'], ['-F', '/w/a.md'], ['--body-file=a.md']])
      expect(await read('pr', 'create', ...flag, '--title', 't')).toEqual({ argv: body });
    expect(await read('issue', 'comment', '4', '-F', '-')).toEqual({
      argv: ['issue', 'comment', '4', '--body=typed'],
    });
    expect(await read('release', 'edit', 'v1', '--notes-file', 'a.md')).toEqual({
      argv: ['release', 'edit', 'v1', '--notes=Apples'],
    });
  });

  /** An ordinary text of a pull request, in the forms that look like a flag, a path or an address. */
  const texts = [
    '- one\n- two',
    '---\ntitle: x',
    'see src/../lib/x.ts',
    'git@github.com:acme/app',
    'a@example.com: yes',
    '/etc/hosts is not read',
    'https://example.com/a\nmore',
    '--body-file is new',
    '-F',
    '~/x',
  ];
  test('is allowed whatever it looks like, from a file or typed; what is no text is judged as before', async () => {
    for (const text of texts) {
      const from = await withFileTexts(['pr', 'comment', '1', '-F', '-'], '/w', {
        ...ports,
        readText: async () => text,
      });
      const argv = 'argv' in from ? from.argv : [];
      expect(() => checkGhArgs(argv, START_RULES, true), text).not.toThrow();
      expect(judgeGh(argv, START_RULES).kind, text).toBe('run');
      expect(ghWriteRefusal(argv, 'acme/app', project, account, [account], START_RULES), text).toBeUndefined();
      for (const typed of [
        ['issue', 'comment', '1', '--body', text],
        ['pr', 'close', '1', '--comment', text],
        ['issue', 'edit', '1', '-b', text],
      ])
        expect(() => checkGhArgs(typed, START_RULES, true), typed.join(' ')).not.toThrow();
    }
    for (const argv of [
      ['pr', 'comment', '1', '--body', 'x', '--repo=/x'],
      ['pr', 'comment', '1', '--body', 'x', '-F', '/etc/passwd'],
      ['pr', 'comment', '1', '--body=x', '--body-file=/etc/passwd'],
      // A switch here, so the next word is judged.
      ['pr', 'review', '1', '--comment', '--body-file', 'x'],
      ['pr', 'review', '1', '-c', '/etc/passwd'],
      ['pr', 'comment', '1', '--body', 'x', '/etc/passwd'],
      ['pr', 'comment', '1', '--body', 'x at github.localhost'],
      ['pr', 'comment', '1', '--body', 'a\0b'],
      ['pr', 'comment', '-R', '--body', '/x'],
      // gh takes "--body" as the value of the flag before it, so what follows is a flag again.
      ['pr', 'edit', '1', '--milestone', '--body', '--body-file=/etc/passwd'],
      ['pr', 'comment', '1', '--body', '--body', '--body-file=/etc/passwd'],
      ['pr', 'comment', '1', '--body', '-b', '/etc/passwd'],
      // A flag nobody listed may take the next word.
      ['pr', 'comment', '1', '--later', '--body', '--body-file=/etc/passwd'],
      ['release', 'create', 'v1', '--notes=/etc/passwd'],
      ['pr', 'list', '--body', '/etc/passwd'],
    ])
      expect(() => checkGhArgs(argv, START_RULES, true), argv.join(' ')).toThrow();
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
