import { expect, test } from 'bun:test';

/**
 * The launch hands a ferret `GIT_CONFIG_PARAMETERS` with the login's entries first and the part's appended
 * (`tests/unit/daemon/ferrets/launch-login-env.test.ts` pins that string). What that string MEANS is git's: a later entry
 * wins and the earlier ones that are not repeated stay. That needs a real git, so it lives here, not in the unit tier.
 */
test('git reads the part’s appended entry over the login’s and keeps the login’s others', () => {
  const parameters = `'commit.gpgsign'='true' 'tag.gpgsign'='true' 'http.proxy'='http://login.example.test' 'commit.gpgsign'='false' 'tag.gpgsign'='false'`;
  const git = (name: string): string => {
    const run = Bun.spawnSync(['git', 'config', '--get', name], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: '/nonexistent-fy-home',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_PARAMETERS: parameters,
      },
    });
    return new TextDecoder().decode(run.stdout).trim();
  };
  expect(git('commit.gpgsign')).toBe('false');
  expect(git('tag.gpgsign')).toBe('false');
  expect(git('http.proxy')).toBe('http://login.example.test');
});
