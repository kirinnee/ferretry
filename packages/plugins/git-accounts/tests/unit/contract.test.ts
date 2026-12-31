import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import {
  GIT_PROVIDERS,
  GitAccountIdSchema,
  gitAccountIdOf,
  GitHostUserIdSchema,
  GitPlacementSchema,
  GitProviderSchema,
  GitAccountListSchema,
  GitAccountRemovedSchema,
  GitAccountSchema,
  GitAccountsConfigSchema,
  GitDeviceFlowSchema,
  GitDeviceFlowStatusSchema,
  gitAccountsLoosens,
  GITHUB_API_QUERY,
  GITHUB_API_RULES,
  GITHUB_CONSENT,
  GITHUB_DEVICE_CLIENT_ID,
  GITHUB_SCOPES,
  NO_SECRET_FIELDS,
  type GitAccount,
  type GitDeviceFlow,
  type GitDeviceFlowStatus,
} from '../../contract/index.ts';
import { GIT_PROVIDERS as STD_GIT_PROVIDERS } from '@ferretry/std';
import { ProjectRepoSchema } from '@ferretry/plugin-projects/contract';
import manifest from '../../manifest.ts';

/** Every key of a zod schema's object shape, through unions and arrays. */
function keysOf(schema: z.ZodType): string[] {
  const def = (
    schema as unknown as {
      def: {
        type: string;
        shape?: Record<string, z.ZodType>;
        options?: z.ZodType[];
        element?: z.ZodType;
        innerType?: z.ZodType;
      };
    }
  ).def;
  switch (def.type) {
    case 'object':
      return Object.entries(def.shape ?? {}).flatMap(([key, value]) => [key, ...keysOf(value)]);
    case 'union':
      return (def.options ?? []).flatMap(keysOf);
    case 'array':
      return def.element === undefined ? [] : keysOf(def.element);
    case 'optional':
    case 'default':
      return def.innerType === undefined ? [] : keysOf(def.innerType);
    default:
      return [];
  }
}

// Compile-time: none of these shapes has a token-like key (a typed field would break the build here).
type Forbidden = 'token' | 'accessToken' | 'secret' | 'deviceCode' | 'device_code' | 'password' | 'privateKey';
type NoSecret<T> = Extract<keyof T, Forbidden> extends never ? true : never;
const accountIsClean: NoSecret<GitAccount> = true;
const flowIsClean: NoSecret<GitDeviceFlow> = true;
const statusIsClean: NoSecret<Extract<GitDeviceFlowStatus, { status: 'done' }>> = true;

describe('git-accounts contract', () => {
  test('no wire shape has a field that could carry a token, a device code or key material', () => {
    expect([accountIsClean, flowIsClean, statusIsClean]).toEqual([true, true, true]);
    for (const schema of [
      GitAccountSchema,
      GitAccountListSchema,
      GitDeviceFlowSchema,
      GitDeviceFlowStatusSchema,
      GitAccountRemovedSchema,
    ])
      for (const key of keysOf(schema)) expect(NO_SECRET_FIELDS.test(key)).toBe(false);
  });

  test('wire objects are strict: an extra field (a smuggled token) does not parse', () => {
    const account = {
      id: 'github-1',
      provider: 'github',
      host: 'github.com',
      hostUserId: '1',
      login: 'a',
      scopes: [],
      keys: {},
      createdAt: '2026-11-19T00:00:00.000Z',
    };
    expect(GitAccountSchema.safeParse(account).success).toBe(true);
    expect(GitAccountSchema.safeParse({ ...account, token: 'gho_x' }).success).toBe(false);
    expect(
      GitDeviceFlowStatusSchema.safeParse({ status: 'done', accountId: 'github-1', login: 'a', token: 'x' }).success,
    ).toBe(false);
  });

  test('the provider is a closed union with room for GitLab later', () => {
    expect(GIT_PROVIDERS).toEqual(['github']);
  });

  test('the provider list has ONE owner (std): Git accounts re-exports that array, and Projects reads the same members', () => {
    expect(GIT_PROVIDERS).toBe(STD_GIT_PROVIDERS);
    expect(GitProviderSchema.options).toEqual([...STD_GIT_PROVIDERS]);
    const repo = { path: '.', remote: 'https://github.com/o/r' };
    for (const provider of STD_GIT_PROVIDERS)
      expect(ProjectRepoSchema.safeParse({ ...repo, provider }).success).toBe(true);
    expect(ProjectRepoSchema.safeParse({ ...repo, provider: 'gitlab' }).success).toBe(false);
  });

  test('an account id is <provider>-<host user id>, safe in a file or socket name', () => {
    expect(gitAccountIdOf('github', '15990242')).toBe('github-15990242');
    for (const good of ['github-15990242', 'gitlab-7', 'bitbucket-abc_DEF'])
      expect(GitAccountIdSchema.safeParse(good).success).toBe(true);
    for (const bad of [
      'gha_1',
      'github_1',
      'github-',
      '-1',
      'GitHub-1',
      'github-1/2',
      'github-a.b',
      'github-1:2',
      'github-'.padEnd(40, '9'),
    ])
      expect(GitAccountIdSchema.safeParse(bad).success).toBe(false);
    expect(GitHostUserIdSchema.safeParse('15990242').success).toBe(true);
    expect(GitHostUserIdSchema.safeParse('1 2').success).toBe(false);
  });

  test('an account keeps its host and its host user id as text; the old github-only fields do not parse', () => {
    const account = {
      id: 'github-1',
      provider: 'github',
      host: 'github.com',
      hostUserId: '1',
      login: 'a',
      scopes: [],
      keys: { signing: { hostKeyId: '42', title: 'k' } },
      createdAt: '2026-11-19T00:00:00.000Z',
    };
    expect(GitAccountSchema.safeParse(account).success).toBe(true);
    expect(GitAccountSchema.safeParse({ ...account, hostUserId: 1 }).success).toBe(false);
    expect(GitAccountSchema.safeParse({ ...account, provider: 'gitlab' }).success).toBe(false);
  });

  test('the config default names the GitHub app under providers.github; a changed client id is held for the owner', () => {
    expect(GitAccountsConfigSchema.parse({})).toEqual({
      providers: { github: { clientId: GITHUB_DEVICE_CLIENT_ID } },
      acts: {},
    });
    const changed = GitAccountsConfigSchema.parse({ providers: { github: { clientId: 'Ov23other' } } });
    expect(gitAccountsLoosens(undefined, changed)).toHaveLength(1);
    expect(gitAccountsLoosens(undefined, GitAccountsConfigSchema.parse({}))).toEqual([]);
    expect(GitAccountsConfigSchema.safeParse({ github: { clientId: 'Ov23x' } }).success).toBe(false);
  });

  test('the connect-time scopes are one constant, with repo and read:org but never workflow', () => {
    expect([...GITHUB_SCOPES]).toEqual([
      'read:user',
      'user:email',
      'write:public_key',
      'write:ssh_signing_key',
      'repo',
      'read:org',
    ]);
    expect((GITHUB_SCOPES as readonly string[]).includes('workflow')).toBe(false);
  });

  test('the consent text says plainly that repo means every repository, private ones included', () => {
    const text = GITHUB_CONSENT.join(' ');
    expect(text).toContain('read and write EVERY repository');
    expect(text).toContain('private ones included');
    expect(text).toContain('workflow');
    expect(text).toContain('sealed');
  });

  test('the client id is the owner’s public app id, and no client secret is a field of the config', () => {
    expect(GITHUB_DEVICE_CLIENT_ID).toBe('Ov23liHZjkFulWlicHXd');
    expect(GitAccountsConfigSchema.parse({}).providers.github.clientId).toBe(GITHUB_DEVICE_CLIENT_ID);
  });

  test('the API rules: REST reads and writes, GraphQL by POST, and DELETE only for the two key kinds', () => {
    const allowed = (method: keyof typeof GITHUB_API_RULES, path: string): boolean =>
      GITHUB_API_RULES[method].some(rule => rule.test(path));
    for (const path of ['/user', '/repos/o/r/pulls', '/repos/o/r/commits/abc/check-runs', '/notifications'])
      expect(allowed('GET', path)).toBe(true);
    for (const method of ['POST', 'PATCH'] as const) expect(allowed(method, '/repos/o/r/issues/3/comments')).toBe(true);
    expect(allowed('POST', '/graphql')).toBe(true);
    for (const method of ['GET', 'PATCH', 'DELETE'] as const) expect(allowed(method, '/graphql')).toBe(false);
    expect(allowed('DELETE', '/user/keys/12')).toBe(true);
    expect(allowed('DELETE', '/user/ssh_signing_keys/9')).toBe(true);
    for (const path of ['/repos/o/r', '/user/keys', '/user/keys/abc', '/user/repos'])
      expect(allowed('DELETE', path)).toBe(false);
    for (const path of ['', '/', 'user', 'https://evil.example/user', '/user keys'])
      for (const method of ['GET', 'POST', 'PATCH'] as const) expect(allowed(method, path)).toBe(false);
    expect(GITHUB_API_QUERY.test('?per_page=100&page=2')).toBe(true);
    for (const query of ['?', '?a=b c', '#x', '?a=<script>', '?a=b\n'])
      expect(GITHUB_API_QUERY.test(query)).toBe(false);
  });

  test('changing the OAuth client id is a loosening held for the owner; leaving it is not', () => {
    const a = GitAccountsConfigSchema.parse({ providers: { github: { clientId: 'Ov23a' } } });
    const b = GitAccountsConfigSchema.parse({ providers: { github: { clientId: 'Ov23b' } } });
    expect(gitAccountsLoosens(a, a)).toEqual([]);
    expect(gitAccountsLoosens(a, b)).toHaveLength(1);
    expect(GitAccountsConfigSchema.safeParse({ providers: { github: { clientId: 'has space' } } }).success).toBe(false);
    expect(
      GitAccountsConfigSchema.safeParse({ providers: { github: { clientId: 'x', clientSecret: 'no' } } }).success,
    ).toBe(false);
  });
});

describe('git-accounts manifest', () => {
  const byKey = new Map<string, (typeof manifest.actions.routes)[number]>(
    manifest.actions.routes.map(route => [route.key, route]),
  );
  test('declares its routes, each governed by an existing capability (no new one)', () => {
    expect([...byKey.keys()].sort()).toEqual([
      'DELETE /v1/git-accounts/:id',
      'DELETE /v1/git-accounts/:id/keys/:purpose',
      'DELETE /v1/git-accounts/:id/repositories/copy/:job',
      'DELETE /v1/git-accounts/gh-leaves/:ask',
      'DELETE /v1/git-accounts/merge-grants/:ferret',
      'GET /v1/git-accounts',
      'GET /v1/git-accounts/:id/backup',
      'GET /v1/git-accounts/:id/backup/restore',
      'GET /v1/git-accounts/:id/repositories',
      'GET /v1/git-accounts/:id/repositories/copy-state/:project',
      'GET /v1/git-accounts/:provider/device/:flowId',
      'GET /v1/git-accounts/gh-acts',
      'GET /v1/git-accounts/gh-leaves',
      'GET /v1/git-accounts/gh-program',
      'GET /v1/git-accounts/merge-consent/:project',
      'GET /v1/git-accounts/merge-grants',
      'GET /v1/git-accounts/project-keys',
      'PATCH /v1/git-accounts/gh-acts',
      'POST /v1/git-accounts/:id/backup/restore',
      'POST /v1/git-accounts/:id/keys',
      'POST /v1/git-accounts/:id/repositories/copy',
      'POST /v1/git-accounts/:id/repositories/placement',
      'POST /v1/git-accounts/:id/repositories/refresh',
      'POST /v1/git-accounts/:id/repositories/search',
      'POST /v1/git-accounts/:provider/device',
      'POST /v1/git-accounts/:provider/token',
      'POST /v1/git-accounts/gh-program',
      'POST /v1/git-accounts/gh/let',
      'POST /v1/git-accounts/gh/run',
      'POST /v1/git-accounts/ssh/ask',
      'POST /v1/git-accounts/ssh/check',
      'POST /v1/git-accounts/ssh/let',
      'POST /v1/git-accounts/ssh/pushed',
      'PUT /v1/git-accounts/:id/backup/:owner',
      'PUT /v1/git-accounts/merge-grants/:ferret',
    ]);
    for (const route of byKey.values()) expect(route.capability?.axis).toBeDefined();
    // Ferretry's gh (B9): a ferret calls it on its own credential; a paired device needs secrets.use.
    expect([
      byKey.get('POST /v1/git-accounts/gh/run')?.capability?.axis,
      byKey.get('POST /v1/git-accounts/gh/run')?.caller,
    ]).toEqual(['use', 'any']);
    // The yes to a refused command or push (docs/bypass.md) is a person's alone.
    for (const key of ['POST /v1/git-accounts/gh/let', 'POST /v1/git-accounts/ssh/let'])
      expect([byKey.get(key)?.capability?.axis, byKey.get(key)?.caller]).toEqual(['configure', 'person']);
    expect(byKey.get('GET /v1/git-accounts')?.capability?.axis).toBe('use');
    // What stands allowed for a while: a person's to read and to take back.
    for (const key of ['GET /v1/git-accounts/gh-leaves', 'DELETE /v1/git-accounts/gh-leaves/:ask'])
      expect([byKey.get(key)?.capability?.axis, byKey.get(key)?.caller]).toEqual(['use', 'person']);
    // The page "GitHub": both are a person's; the press is configure (a ferret and a warden are refused before the body is read).
    expect([
      byKey.get('GET /v1/git-accounts/gh-acts')?.capability?.axis,
      byKey.get('GET /v1/git-accounts/gh-acts')?.caller,
    ]).toEqual(['use', 'person']);
    expect([
      byKey.get('PATCH /v1/git-accounts/gh-acts')?.capability?.axis,
      byKey.get('PATCH /v1/git-accounts/gh-acts')?.caller,
    ]).toEqual(['configure', 'person']);
    for (const key of [
      'DELETE /v1/git-accounts/:id',
      'DELETE /v1/git-accounts/:id/keys/:purpose',
      'POST /v1/git-accounts/:id/keys',
      'POST /v1/git-accounts/:provider/device',
      'GET /v1/git-accounts/:provider/device/:flowId',
      'POST /v1/git-accounts/:provider/token',
    ])
      expect([byKey.get(key)?.capability?.axis, byKey.get(key)?.caller]).toEqual(['configure', 'person']);
    // The backup (owner Q6): a person's switch is fleet.configure; a restore holds filesystem.configure (the demand of the
    // projects routes that register a project and link its accounts) and the handler adds fleet.configure; the reads are secrets.use.
    expect([
      byKey.get('PUT /v1/git-accounts/:id/backup/:owner')?.capability,
      byKey.get('PUT /v1/git-accounts/:id/backup/:owner')?.caller,
    ]).toEqual([{ capability: 'fleet', axis: 'configure' } as never, 'person']);
    expect([
      byKey.get('POST /v1/git-accounts/:id/backup/restore')?.capability,
      byKey.get('POST /v1/git-accounts/:id/backup/restore')?.caller,
    ]).toEqual([{ capability: 'filesystem', axis: 'configure' } as never, 'person']);
    expect(byKey.get('PUT /v1/git-accounts/:id/backup/:owner')?.capability?.capability).not.toBe(
      byKey.get('GET /v1/git-accounts')?.capability?.capability,
    );
    for (const key of ['GET /v1/git-accounts/:id/backup', 'GET /v1/git-accounts/:id/backup/restore'])
      expect([byKey.get(key)?.capability?.axis, byKey.get(key)?.caller]).toEqual(['use', 'person']);
    // The merge consent a project page shows (owner, Q4): a read, a person's, and the same `use` axis as the account list.
    expect([
      byKey.get('GET /v1/git-accounts/merge-consent/:project')?.capability?.axis,
      byKey.get('GET /v1/git-accounts/merge-consent/:project')?.caller,
    ]).toEqual(['use', 'person']);
    // The owner's merge grants (point 21): person only, and a write is the same `secrets.configure` as the merge itself.
    for (const key of ['PUT /v1/git-accounts/merge-grants/:ferret', 'DELETE /v1/git-accounts/merge-grants/:ferret'])
      expect([byKey.get(key)?.capability, byKey.get(key)?.caller]).toEqual([
        { capability: 'secrets', axis: 'configure' } as never,
        'person',
      ]);
    expect([
      byKey.get('GET /v1/git-accounts/merge-grants')?.capability?.axis,
      byKey.get('GET /v1/git-accounts/merge-grants')?.caller,
    ]).toEqual(['use', 'person']);
  });
  test('the CLI verbs are `fy git account add|ls|rm`, and Ferretry’s `fy gh` with its pane check (B10)', () => {
    expect(manifest.actions.cli.map(verb => verb.verb)).toEqual([
      'git-ssh',
      'gh',
      'gh-doctor',
      'merge grant',
      'merge revoke',
      'merge grants',
      'git account add',
      'git account ls',
      'git account rm',
    ]);
  });
  test('only GitHub and its Actions log hosts are reached, the tokens and keys files are private, and no secret is named', () => {
    expect(manifest.permissions?.network).toEqual([
      'github.com',
      'api.github.com',
      '*.actions.githubusercontent.com',
      '*.blob.core.windows.net',
      // Ferretry's own gh: the two file hosts of GitHub's release page.
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
    ]);
    expect(manifest.privacy?.private).toEqual([
      'tokens.json',
      'keys.json',
      'merge-claims',
      'merge-requests',
      'merge-grants',
      'gh-asks',
    ]);
    expect(Object.keys(manifest.permissions ?? {}).sort()).toEqual([
      'checkDirectory',
      'cliEnvReads',
      'hostFacts',
      'network',
      'roots',
      'setMode',
      'spawn',
      'which',
      'writePins',
    ]);
    // `fy gh-doctor` reads these NAMES from a pane to warn about them; no value is ever printed, and no `FY_*` is among them.
    // The first two say where the home and the temp folder are, for a `--body-file` (cli/own-file.ts).
    expect(manifest.permissions?.cliEnvReads).toEqual([
      'HOME',
      'TMPDIR',
      'PATH',
      'GH_CONFIG_DIR',
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
    ]);
  });
});

describe('the placement answer', () => {
  const answer = (taken: string[]) => ({
    base: '/home/anna/work',
    mode: 'own-folder',
    facts: { taken, inProject: [], onComputer: [] },
    rows: [],
    key: { present: false, linked: false },
  });
  test('a folder name of the longest length a disk allows (255) is a name, one more is not', () => {
    expect(GitPlacementSchema.safeParse(answer(['a'.repeat(255)])).success).toBe(true);
    expect(GitPlacementSchema.safeParse(answer(['a'.repeat(256)])).success).toBe(false);
  });
});
