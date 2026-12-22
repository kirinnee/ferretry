/**
 * A launch whose SSH key cannot be served hands git no identity, read by REAL git and ssh: after a login's own
 * `GIT_CONFIG_PARAMETERS` is merged in, real git still reads every signing key as off, `git tag -m` succeeds without a signer, and
 * the real ssh prints the no-identity command back as `identityagent none` and `/dev/null` as its only identity file. The pure
 * cases are tests/unit/launch.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noIdentityEnvironment } from '../../../daemon/features/launch/environment.ts';
import { account, launchWithKit, paneEnvOf, unavailableKit } from '../../support/launch-key-unavailable.ts';

describe('a key that cannot be served says so in the pane, and runs with no identity', () => {
  const launch = launchWithKit;
  const paneEnv = paneEnvOf;
  const unavailable = unavailableKit;

  // Git applies GIT_CONFIG_PARAMETERS AFTER GIT_CONFIG_COUNT, and a configured login may set it to keep signing on; core
  // ferrets APPENDS the part's value to the login's (pinned in core-ferrets launch-login-env.test.ts, with real git on the
  // merged env). So the part must end the parameters with signing off, and real git must read it that way.
  const mergedEnv = (part: Record<string, string>, login: string): Record<string, string> => ({
    PATH: process.env.PATH ?? '',
    HOME: '/nonexistent-fy-home',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...part,
    GIT_CONFIG_PARAMETERS: `${login} ${part.GIT_CONFIG_PARAMETERS ?? ''}`,
  });
  // EVERY git-config(1) key that makes git sign by default (spelled out here, not read from the code under test), each
  // enabled by a login in turn, after the core merge rule: real git must read it false.
  const SIGNING_ON: readonly (readonly [string, string])[] = [
    ['commit.gpgsign', 'true'],
    ['tag.gpgsign', 'true'],
    ['tag.forceSignAnnotated', 'true'],
    ['push.gpgSign', 'true'],
    ['push.gpgSign', 'if-asked'],
  ];

  test.each(SIGNING_ON)('a login enabling %s=%s: after the merge, real git reads it false', async (key, value) => {
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const out = Bun.spawnSync(['git', 'config', '--get', key], { env: mergedEnv(part, `'${key}'='${value}'`) });
    expect(new TextDecoder().decode(out.stdout).trim()).toBe('false');
  });

  test('a login that turns signing ON through GIT_CONFIG_PARAMETERS keeps its own other settings', async () => {
    const login = `'commit.gpgsign'='true' 'user.signingkey'='/login/key.pub' 'http.proxy'='http://login.example.test'`;
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const git = (name: string): string =>
      new TextDecoder()
        .decode(Bun.spawnSync(['git', 'config', '--get', name], { env: mergedEnv(part, login) }).stdout)
        .trim();
    expect(git('commit.gpgsign')).toBe('false');
    expect(git('http.proxy')).toBe('http://login.example.test');
  });

  test('a login with tag.forceSignAnnotated and an unusable gpg: real `git tag -m` still succeeds (unsigned)', async () => {
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const dir = mkdtempSync(join(tmpdir(), 'fy-sign-'));
    try {
      const login = `'tag.forceSignAnnotated'='true' 'user.signingkey'='/login/key.pub' 'gpg.format'='ssh' 'gpg.ssh.program'='/bin/false'`;
      const env = {
        ...mergedEnv(part, login),
        GIT_DIR: join(dir, '.git'),
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.test',
      };
      const run = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: dir, env });
      run('init', '-q');
      const commit = run(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.test',
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        'x',
      );
      expect(commit.exitCode).toBe(0);
      const tag = run('tag', '-m', 'msg', 'v1');
      expect(new TextDecoder().decode(tag.stderr)).toBe('');
      expect(tag.exitCode).toBe(0);
      expect(new TextDecoder().decode(run('cat-file', '-p', 'v1').stdout)).not.toContain('BEGIN SSH SIGNATURE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('git itself reads the no-identity command as: no agent, only /dev/null as an identity file, no default key', async () => {
    const ssh = Bun.which('ssh');
    if (ssh === null) return;
    const command = noIdentityEnvironment(account(1, 'alice')).GIT_SSH_COMMAND as string;
    const run = Bun.spawnSync([ssh, ...command.split(' ').slice(1), '-G', 'github.com'], {
      env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent-fy-home' },
    });
    const effective = new TextDecoder().decode(run.stdout);
    expect(effective).toContain('identityagent none');
    expect(effective).toContain('identitiesonly yes');
    expect(effective).toContain('identityfile /dev/null');
    expect(effective).not.toMatch(/identityfile .*id_(ed25519|rsa|ecdsa)/u);
  });
});
