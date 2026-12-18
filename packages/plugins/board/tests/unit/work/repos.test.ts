import { describe, expect, test } from 'bun:test';
import { isBranchName, parseRepos, reposProblem, specTemplate } from '../../../contract/index.ts';

const spec = (repos: string): string => `# Make spec\n\n## Goal\n\nx\n\n## Repos\n\n${repos}\n\n## Rollback\n\nundo\n`;

describe('parseRepos', () => {
  test('a "<repo> into <branch>" line names the branch the work merges into', () => {
    expect(parseRepos(spec('kirinnee/ferretry into feature/base'))).toEqual({
      ok: true,
      repos: [{ repo: 'kirinnee/ferretry', base: 'feature/base' }],
    });
  });

  test('a plain repo line merges into the integration branch, as an old spec always read', () => {
    expect(parseRepos(spec('kirinnee/ferretry'))).toEqual({
      ok: true,
      repos: [{ repo: 'kirinnee/ferretry', base: null }],
    });
  });

  test('one line per repo, in order, with or without a list mark, blank lines and comments ignored', () => {
    const read = parseRepos(spec('- a/one into base-1\n\n* b/two\n3. c/three into x.y\n<!-- a note -->\n  d/four  '));
    expect(read).toEqual({
      ok: true,
      repos: [
        { repo: 'a/one', base: 'base-1' },
        { repo: 'b/two', base: null },
        { repo: 'c/three', base: 'x.y' },
        { repo: 'd/four', base: null },
      ],
    });
  });

  test('a spec with no Repos section, or one holding only the template comment, names no repos', () => {
    expect(parseRepos('# Make spec\n\n## Goal\n\nx\n')).toEqual({ ok: true, repos: [] });
    expect(parseRepos(spec('<!-- every repo -->'))).toEqual({ ok: true, repos: [] });
    expect(parseRepos(specTemplate('make', 'full'))).toEqual({ ok: true, repos: [] });
  });

  test.each([
    ['prose', 'the daemon and the app'],
    ['no branch after into', 'a/one into'],
    ['two branches', 'a/one into x y'],
    ['into with no repo', 'into main'],
    ['a branch with ..', 'a/one into a..b'],
    ['a branch that starts with a dash', 'a/one into -x'],
    ['a branch ending in a slash', 'a/one into x/'],
    ['a branch ending in .lock', 'a/one into x.lock'],
    ['a branch ending in a dot', 'a/one into x.'],
    ['a branch with a double slash', 'a/one into x//y'],
    ['a repo that starts with a slash', '/one into x'],
    ['a repo word with a symbol', 'a/one$ into x'],
    ['a repo word over 255 characters', `${'a'.repeat(256)} into x`],
  ])('refuses a line that is %s, with a sentence naming the line', (_name, line) => {
    const read = parseRepos(spec(`good/repo\n${line}`));
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.problem).toContain(line.slice(0, 40));
      expect(read.problem).toContain('<repo> into <branch>');
    }
  });

  test('a refused line is shortened in the sentence, never echoed whole', () => {
    const read = parseRepos(spec('x '.repeat(200)));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.problem.length).toBeLessThan(300);
  });
});

describe('reposProblem', () => {
  test('is null for a readable section and the sentence for an unreadable one', () => {
    expect(reposProblem(spec('a/one into main'))).toBeNull();
    expect(reposProblem(spec('what is this'))).toContain('"what is this"');
  });
});

describe('isBranchName', () => {
  test('accepts the usual branch names and refuses the ones git refuses', () => {
    expect(['main', 'release/1.2', 'work/c65-e23', 'v1.0.0'].every(isBranchName)).toBe(true);
    expect(['', 'a b', '.x', 'a..b', 'a/', 'a.lock', 'a'.repeat(256)].some(isBranchName)).toBe(false);
  });
});

describe('the Repos hint', () => {
  test('the template tells a ferret the "into" form', () => {
    expect(specTemplate('make', 'full')).toContain('<repo> into <branch>');
  });
});
