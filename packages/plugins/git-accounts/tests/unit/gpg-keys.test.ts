/**
 * The GPG signing key of a Git account (ledger W-45): what git is told and what the routes answer. The commit made with
 * exactly the launch environment that `git verify-commit` accepts (a real gpg, curl and git) is
 * tests/integration/daemon/gpg-keys-real.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import { GitGpgKeyResultSchema, GitKeyRequestSchema, type GitAccount, NO_SECRET_FIELDS } from '../../contract/index.ts';
import { type AccountKit, gitEnvironment, noIdentityEnvironment } from '../../daemon/features/launch/environment.ts';
import type { GpgKit } from '../../daemon/features/gpg-keys/signer.ts';

const ACCOUNT = 'github-4242';
const EMAIL = '4242+octo-fake@users.noreply.github.com';

const account = (extra: Partial<GitAccount> = {}): GitAccount => ({
  id: ACCOUNT as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: '4242',
  login: 'octo-fake',
  name: 'Octo Fake',
  scopes: [],
  keys: {},
  createdAt: '2026-11-19T00:00:00.000Z',
  ...extra,
});

const GPG_KIT: GpgKit = {
  home: '/run/fy/github-4242.gpg-public',
  fingerprint: 'A'.repeat(40),
  program: '/run/fy/github-4242.gpg-sign',
};
const SSH_KIT: AccountKit = {
  socket: '/run/fy/github-4242.sock',
  publicKeyFile: '/run/fy/github-4242.pub',
  knownHosts: '/run/fy/known_hosts',
  auth: true,
  signing: false,
};

/** The git-config pairs a launch environment spells, in order. */
function settingsOf(env: Readonly<Record<string, string>>): Array<[string, string]> {
  const count = Number(env['GIT_CONFIG_COUNT'] ?? '0');
  return Array.from({ length: count }, (_, i) => [
    env[`GIT_CONFIG_KEY_${String(i)}`] as string,
    env[`GIT_CONFIG_VALUE_${String(i)}`] as string,
  ]);
}

describe('what git is told for a GPG key (the launch environment)', () => {
  test('signs through the memory signer shim, with a public-only GNUPGHOME', () => {
    const env = gitEnvironment(account(), undefined, GPG_KIT);
    const settings = new Map(settingsOf(env));
    expect(settings.get('gpg.format')).toBe('openpgp');
    expect(settings.get('user.signingkey')).toBe(GPG_KIT.fingerprint);
    expect(settings.get('gpg.program')).toBe(GPG_KIT.program);
    expect(settings.get('commit.gpgsign')).toBe('true');
    expect(settings.get('tag.gpgsign')).toBe('true');
    expect(settings.get('user.email')).toBe(EMAIL);
    expect(env['GNUPGHOME']).toBe(GPG_KIT.home);
    // No ssh side was asked for, so no ssh socket and no ssh settings ride along.
    expect(env['SSH_AUTH_SOCK']).toBeUndefined();
    expect(
      [...settings.keys()].filter(key => key.startsWith('core.ssh') || key === 'url.git@github.com:.insteadOf'),
    ).toEqual([]);
  });

  test('a push key and a GPG signing key together: ssh pushes, gpg signs, and gpg.format is never ssh', () => {
    const env = gitEnvironment(account(), SSH_KIT, GPG_KIT);
    const settings = new Map(settingsOf(env));
    expect(settings.get('gpg.format')).toBe('openpgp');
    expect(settings.get('core.sshCommand')).toContain('IdentityAgent=/run/fy/github-4242.sock');
    expect(env['SSH_AUTH_SOCK']).toBe(SSH_KIT.socket);
    expect(env['GNUPGHOME']).toBe(GPG_KIT.home);
  });

  test('the environment is paths, a fingerprint and words: no key material', () => {
    expect(JSON.stringify(gitEnvironment(account(), SSH_KIT, GPG_KIT))).not.toMatch(/PRIVATE|BEGIN PGP/u);
  });

  test('a recorded GPG key that cannot be served switches signing off (never the machine’s own signing)', () => {
    const none = noIdentityEnvironment(
      account({
        keys: { signing: { title: 't', format: 'gpg', openpgpFingerprint: 'A'.repeat(40), source: 'generated' } },
      }),
    );
    const settings = new Map(settingsOf(none));
    expect(settings.get('commit.gpgsign')).toBe('false');
    expect(settings.get('tag.gpgsign')).toBe('false');
    expect(none['GIT_CONFIG_PARAMETERS']).toContain("'commit.gpgsign'='false'");
    // An imported key is Ferretry's to speak for too.
    expect(
      Object.keys(
        noIdentityEnvironment(
          account({
            keys: { signing: { title: 't', format: 'gpg', openpgpFingerprint: 'A'.repeat(40), source: 'imported' } },
          }),
        ),
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe('the GPG request and answer', () => {
  test('a GPG request is a signing request: no ssh public key, and a key block needs format gpg', () => {
    const block = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nAAAA\n-----END PGP PRIVATE KEY BLOCK-----\n';
    expect(GitKeyRequestSchema.safeParse({ purpose: 'signing', format: 'gpg' }).success).toBe(true);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'signing', format: 'gpg', keyBlock: block }).success).toBe(true);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'both', format: 'gpg' }).success).toBe(false);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'auth', format: 'gpg' }).success).toBe(false);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'signing', keyBlock: block }).success).toBe(false);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'signing', format: 'gpg', keyBlock: 'not a key' }).success).toBe(
      false,
    );
    // An SSH request is no request any more: every project makes its own key.
    expect(GitKeyRequestSchema.safeParse({ purpose: 'both' }).success).toBe(false);
    expect(GitKeyRequestSchema.safeParse({ purpose: 'auth', publicKey: 'ssh-ed25519 AAAA' }).success).toBe(false);
  });

  test('no field of the GPG answer is named like a secret', () => {
    expect(Object.keys(GitGpgKeyResultSchema.shape).filter(name => NO_SECRET_FIELDS.test(name))).toEqual([]);
  });
});

// ─── a real gpg, a real git ─────────────────────────────────────────────────────────────────────────────────────────
