/**
 * The person's own Claude sign-in file (`store: host`) is read through the kernel's REAL `harnessFile` handle, which
 * names ONE file and nothing beside it. Only its text reaches the status; every token below is fake.
 */
import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import {
  MAX_ACCOUNT_FILE_BYTES,
  MAX_SIGN_IN_FILE_BYTES,
  readHostClaudeAccount,
  readHostClaudeCredential,
} from '../../../daemon/adapters/credentials/host-claude-file.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function world(ownerHome?: (userHome: string) => string) {
  const root = await mkdtemp(join(tmpdir(), 'logins-host-claude-'));
  dirs.push(root);
  const fyHome = join(root, 'fy');
  const userHome = join(root, 'user');
  await mkdir(join(fyHome, 'state'), { recursive: true });
  await mkdir(join(userHome, '.claude'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    // Logins' real roots: `credentials` only. The files come from the kernel's pin, not a `harness-home` declaration.
    ['credentials'],
    () => undefined,
    { harnessFiles: ['.credentials.json', '.claude.json'], ownerHome: () => ownerHome?.(userHome) ?? userHome },
  );
  return { roots, userHome, file: join(userHome, '.claude', '.credentials.json') };
}

test("reads the person's Claude sign-in file as expiry and shape only: no token leaves the adapter", async () => {
  const { roots, userHome, file } = await world();
  await writeFile(
    file,
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'fake-access-token',
        refreshToken: 'fake-refresh-token',
        expiresAt: 1_786_000_000_000,
      },
    }),
    { mode: 0o600 },
  );
  const read = await readHostClaudeCredential(roots, userHome);
  expect(read).toEqual({
    outcome: 'found',
    facts: { shape: { kind: 'tokens', hasAccess: true, hasRefresh: true, expiresAt: 1_786_000_000_000 } },
    // Which sign-in it is, as sixteen hex characters of a digest: never a part of a token.
    signIn: expect.stringMatching(/^[0-9a-f]{32}$/u),
  });
  expect(JSON.stringify(read)).not.toContain('fake-');
});

test('an ended file is reduced to its ended facts, again without its tokens', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(
    file,
    JSON.stringify({
      claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit', note: 'fake-secret' },
    }),
    { mode: 0o600 },
  );
  const read = await readHostClaudeCredential(roots, userHome);
  expect(read).toMatchObject({ outcome: 'found', facts: { claude: { state: 'ended', reason: 'time_limit' } } });
  expect(JSON.stringify(read)).not.toContain('fake-');
});

test('a file that is half written (no JSON) is found, says nothing about the sign-in, and carries no digest', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(file, '{"claudeAiOauth":{"accessToken":"fake-half-writ', { mode: 0o600 });
  const read = await readHostClaudeCredential(roots, userHome);
  expect(read.outcome).toBe('found');
  // No digest: which sign-in it is cannot be told, so no number is tied to it and nothing is written for it.
  expect(read).not.toHaveProperty('signIn');
  expect(read).not.toMatchObject({ facts: { shape: { kind: 'tokens' } } });
  expect(JSON.stringify(read)).not.toContain('fake-');
});

test('a missing file is absent (macOS keeps the login in the keychain)', async () => {
  const { roots, userHome } = await world();
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({ outcome: 'absent' });
});

test('a link is never followed (it reads as absent), and a file past the size cap is unreadable without quoting anything', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(join(userHome, 'elsewhere.json'), '{}');
  await symlink(join(userHome, 'elsewhere.json'), file);
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({ outcome: 'absent' });
  await rm(file);
  await writeFile(file, 'x'.repeat(MAX_SIGN_IN_FILE_BYTES + 1), { mode: 0o600 });
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({
    outcome: 'unreadable',
    reason: 'the file is larger than a sign-in file can be',
  });
});

test('a .claude that is a link to another folder is refused (unreadable), never read through', async () => {
  const { roots, userHome } = await world();
  const elsewhere = join(userHome, '..', 'elsewhere');
  await mkdir(elsewhere, { recursive: true });
  await writeFile(
    join(elsewhere, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'fake-other' } }),
  );
  await rm(join(userHome, '.claude'), { recursive: true });
  await symlink(elsewhere, join(userHome, '.claude'));
  const read = await readHostClaudeCredential(roots, userHome);
  expect(read).toEqual({ outcome: 'unreadable', reason: 'the file could not be read' });
  expect(JSON.stringify(read)).not.toContain('fake-');
});

test('a home the kernel does not know (its stand-in is /) opens nothing, even when the file exists', async () => {
  const { roots, userHome, file } = await world(() => '/');
  await writeFile(file, JSON.stringify({ claudeAiOauth: { accessToken: 'fake-access', expiresAt: 1 } }), {
    mode: 0o600,
  });
  expect(await readHostClaudeCredential(roots, userHome)).toEqual({
    outcome: 'unreadable',
    reason: 'the file could not be read',
  });
});

test('a file the daemon may not open is unreadable', async () => {
  const { roots, userHome, file } = await world();
  await writeFile(file, '{}', { mode: 0o600 });
  await chmod(file, 0o000);
  const read = await readHostClaudeCredential(roots, userHome);
  // root can read anything: only a non-root run proves the refusal.
  if (process.getuid?.() !== 0) expect(read.outcome).toBe('unreadable');
});

test('a handle the kernel refuses (not declared) is unreadable, never thrown', async () => {
  const { userHome } = await world();
  const refused = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: join(userHome, '..', 'fy'), plugin: 'logins', worktrees: '/w' },
    ['credentials'],
    () => undefined,
  );
  expect(await readHostClaudeCredential(refused, userHome)).toMatchObject({ outcome: 'unreadable' });
});

const ACCOUNT = { accountUuid: 'acct-you', organizationUuid: 'org-you' };

test("reads the two ids of the person's own account beside ~/.claude, and nothing else of that file leaves the adapter", async () => {
  const { roots, userHome } = await world();
  const beside = join(userHome, '.claude.json');
  expect(await readHostClaudeAccount(roots, userHome)).toBeUndefined();
  await writeFile(
    beside,
    JSON.stringify({ oauthAccount: { ...ACCOUNT, emailAddress: 'a@example.test' }, primaryApiKey: 'fake-secret' }),
    { mode: 0o600 },
  );
  expect(await readHostClaudeAccount(roots, userHome)).toEqual(ACCOUNT);
  await writeFile(beside, '{"oauthAccount":');
  expect(await readHostClaudeAccount(roots, userHome)).toBeUndefined();
  await writeFile(beside, `${JSON.stringify({ oauthAccount: ACCOUNT })}${' '.repeat(MAX_ACCOUNT_FILE_BYTES)}`);
  expect(await readHostClaudeAccount(roots, userHome)).toBeUndefined();
});

test('the account file is found when the home itself is reached through a link, and a link AT the file is refused', async () => {
  const linked = await world(home => `${home}-link`);
  await symlink(linked.userHome, `${linked.userHome}-link`);
  await writeFile(join(linked.userHome, '.claude.json'), JSON.stringify({ oauthAccount: ACCOUNT }), { mode: 0o600 });
  expect(await readHostClaudeAccount(linked.roots, `${linked.userHome}-link`)).toEqual(ACCOUNT);

  const { roots, userHome } = await world();
  const elsewhere = join(userHome, 'elsewhere.json');
  await writeFile(elsewhere, JSON.stringify({ oauthAccount: ACCOUNT }), { mode: 0o600 });
  await symlink(elsewhere, join(userHome, '.claude.json'));
  expect(await readHostClaudeAccount(roots, userHome)).toBeUndefined();
});

test('an account file the kernel refuses to open names no account, never thrown', async () => {
  const { roots, userHome } = await world(() => '/');
  await writeFile(join(userHome, '.claude.json'), JSON.stringify({ oauthAccount: ACCOUNT }), { mode: 0o600 });
  expect(await readHostClaudeAccount(roots, userHome)).toBeUndefined();
});
