import { describe, expect, test } from 'bun:test';
import { githubOwner, normalizeOrigin, repoIdentity } from '../../../daemon/lib/catalog/repo-identity.ts';

/** Which repository a folder is (docs/mcp-scopes.md › Trust scopes › Which repository is this). */

describe('an origin address, normalized', () => {
  test('every spelling of one GitHub repository is one text: scheme, user, port, .git and letter case are stripped', () => {
    const spellings = [
      'https://github.com/Kirinnee/Ferretry.git',
      'https://github.com/kirinnee/ferretry',
      'https://user:placeholder@www.GitHub.com/kirinnee/ferretry/',
      'git@github.com:kirinnee/ferretry.git',
      'ssh://git@github.com:22/kirinnee/ferretry',
      'git://github.com/kirinnee/ferretry.git',
      '  https://github.com//kirinnee//ferretry.git  ',
    ];
    for (const spelling of spellings) expect(normalizeOrigin(spelling)).toBe('github.com/kirinnee/ferretry');
  });

  test('another host or a deeper path stays what it is, and a fork is another name', () => {
    expect(normalizeOrigin('https://gitlab.com/a/b/c.git')).toBe('gitlab.com/a/b/c');
    expect(normalizeOrigin('git@github.com:someone-else/ferretry.git')).toBe('github.com/someone-else/ferretry');
  });

  test('a local path, a file address, an empty path or text that is no address is no origin at all', () => {
    for (const text of [
      '/srv/git/repo.git',
      'file:///srv/git/repo.git',
      'https://github.com/',
      'https://',
      'not an address',
      'a@b:',
      'https://github.com/o/r with space',
      '',
    ])
      expect(normalizeOrigin(text)).toBeUndefined();
  });
});

describe('the GitHub owner of an origin', () => {
  test('only github.com/<owner>/<name> has one', () => {
    expect(githubOwner('github.com/liftoff/api')).toBe('liftoff');
    expect(githubOwner('github.com/liftoff/api/extra')).toBeUndefined();
    expect(githubOwner('gitlab.com/liftoff/api')).toBeUndefined();
    expect(githubOwner(undefined)).toBeUndefined();
  });
});

describe('a repository identity', () => {
  test('a clone is known by its origin, with the common directory and branch kept beside it', () => {
    expect(
      repoIdentity({ common: '/w/app/.git', origin: 'git@github.com:Liftoff/App.git', branch: 'feature/x' }),
    ).toEqual({
      key: 'github.com/liftoff/app',
      common: '/w/app/.git',
      origin: 'github.com/liftoff/app',
      branch: 'feature/x',
    });
  });

  test('a folder with no origin, or one that is not an address, is known by its common directory alone', () => {
    expect(repoIdentity({ common: '/w/app/.git' })).toEqual({ key: 'local:/w/app/.git', common: '/w/app/.git' });
    expect(repoIdentity({ common: '/w/app/.git', origin: '/srv/git/app.git', branch: '' })).toEqual({
      key: 'local:/w/app/.git',
      common: '/w/app/.git',
    });
  });
});
