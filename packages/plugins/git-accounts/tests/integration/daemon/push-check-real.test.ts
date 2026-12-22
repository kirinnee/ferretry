/**
 * REAL git, started with the managed environment a linked launch is handed (`gitEnvironment`), sends a nickname remote to the ssh
 * helper as GitHub: `git ls-remote` and `git push` reach the helper as `git@github.com` and the repository's upload or receive
 * pack, in every spelling of the nickname. The helper is a recorder script here, so no network is touched. The pure cases are
 * tests/unit/push-check.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { gitEnvironment } from '../../../daemon/features/launch/environment.ts';
import { account, gitSshCheck as check, kit, project } from '../../support/push-check-world.ts';

describe('real git with the managed environment sends a nickname remote to the helper as GitHub', () => {
  const root = mkdtempSync(`${tmpdir()}/p8-nickname-`);
  const recorder = `${root}/git-ssh`;
  const log = `${root}/argv`;
  writeFileSync(recorder, `#!/bin/sh\nfor word in "$@"; do printf '%s\\n' "$word"; done > ${log}\nexit 1\n`);
  chmodSync(recorder, 0o755);
  const nicknamed = {
    ...project,
    repos: [
      { path: 'a', remote: 'https://github.com/acme/app', via: 'GitHub-Work' },
      { path: 'b', remote: 'https://github.com/acme/web', via: 'github-work', viaPort: 22 },
    ],
  } as ProjectInfo;
  const nicknames = nicknamed.repos?.flatMap(repo =>
    repo.via === undefined ? [] : [{ name: repo.via, ...(repo.viaPort === undefined ? {} : { port: repo.viaPort }) }],
  );
  const own = {
    PATH: process.env.PATH ?? '',
    HOME: `${root}/home`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'x',
    GIT_AUTHOR_EMAIL: 'x@example.com',
    GIT_COMMITTER_NAME: 'x',
    GIT_COMMITTER_EMAIL: 'x@example.com',
  };
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env: own });
  spawnSync('git', ['commit', '--allow-empty', '-q', '-m', 'x'], { cwd: root, env: own });
  const git = (args: string[]) => {
    const env = gitEnvironment(account, kit, undefined, recorder, nicknames);
    rmSync(log, { force: true });
    spawnSync('git', args, { cwd: root, env: { ...own, ...env } });
    return readFileSync(log, 'utf8').trimEnd().split('\n');
  };
  for (const [remote, repository] of [
    ['GitHub-Work:acme/app.git', 'acme/app'],
    ['git@GitHub-Work:acme/app.git', 'acme/app'],
    ['ssh://GitHub-Work/acme/app.git', 'acme/app'],
    ['ssh://github-work:22/acme/web.git', 'acme/web'],
    ['ssh://git@github-work:22/acme/web.git', 'acme/web'],
    ['github-work:acme/web.git', 'acme/web'],
  ] as const)
    test(`${remote}`, async () => {
      const argv = git(['ls-remote', remote]);
      expect(argv.at(-2)).toBe('git@github.com');
      expect(argv.at(-1)).toMatch(new RegExp(`^git-upload-pack '/?${repository}\\.git'$`, 'u'));
      expect(await check([nicknamed]).check('mine', { argv })).toHaveProperty('argv');
      const push = git(['push', remote, 'HEAD:refs/heads/x']);
      expect(push.at(-2)).toBe('git@github.com');
      expect(push.at(-1)).toMatch(new RegExp(`^git-receive-pack '/?${repository}\\.git'$`, 'u'));
      expect(await check([nicknamed]).check('mine', { argv: push })).toHaveProperty('argv');
    });
  test('cleanup', () => rmSync(root, { recursive: true, force: true }));
});
