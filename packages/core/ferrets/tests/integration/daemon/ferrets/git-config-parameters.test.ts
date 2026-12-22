import { expect, test } from 'bun:test';

/**
 * A pane-env `GIT_CONFIG_PARAMETERS` is appended to the login's by the launch (unit proof: launch-login-env.test.ts).
 * This is the other half, against real git: git applies the entries in order and the last one wins, so the part's entry
 * beats the login's while the login's other entries stay.
 */
test('git reads the part’s entry over the login’s in an appended GIT_CONFIG_PARAMETERS and keeps the login’s others', () => {
  const final = `'commit.gpgsign'='true' 'tag.gpgsign'='true' 'http.proxy'='http://login.example.test' 'commit.gpgsign'='false' 'tag.gpgsign'='false'`;
  const git = (name: string): string => {
    const run = Bun.spawnSync(['git', 'config', '--get', name], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: '/nonexistent-fy-home',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_PARAMETERS: final,
      },
    });
    return new TextDecoder().decode(run.stdout).trim();
  };
  expect(git('commit.gpgsign')).toBe('false');
  expect(git('tag.gpgsign')).toBe('false');
  expect(git('http.proxy')).toBe('http://login.example.test');
});
