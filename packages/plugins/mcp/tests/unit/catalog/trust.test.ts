import { describe, expect, test } from 'bun:test';
import type { McpGrant, McpRepoIdentity } from '../../../contract/index.ts';
import {
  approveInto,
  coversOf,
  grantIdOf,
  idOfGrant,
  orgGrantId,
  scopesFor,
  serverCovered,
  TrustRefusal,
} from '../../../daemon/lib/catalog/trust.ts';

/** Which approvals cover a repository server (docs/mcp-scopes.md › Trust scopes). */

const NOW = '2026-12-17T00:00:00.000Z';
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

const clone = (branch?: string, repo = 'liftoff/app', common = '/w/app/.git'): McpRepoIdentity => ({
  key: `github.com/${repo}`,
  common,
  origin: `github.com/${repo}`,
  ...(branch === undefined ? {} : { branch }),
});
const local: McpRepoIdentity = { key: 'local:/w/scratch/.git', common: '/w/scratch/.git', branch: 'main' };

const approve = (
  grants: Record<string, McpGrant>,
  identity: McpRepoIdentity,
  scope: 'branch' | 'repo' | 'org',
  more: { rides?: boolean; name?: string; digest?: string } = {},
) =>
  approveInto(grants, {
    identity,
    scope,
    ...(scope === 'org' ? { org: 'Liftoff' } : {}),
    rides: more.rides ?? true,
    name: more.name ?? 'build',
    digest: more.digest ?? A,
    at: NOW,
  });

describe('which scopes a folder may be approved at', () => {
  test('branch needs a branch, organization needs a GitHub origin, the repository is always there', () => {
    expect(scopesFor(clone('main'))).toEqual(['branch', 'repo', 'org']);
    expect(scopesFor(clone())).toEqual(['repo', 'org']);
    expect(scopesFor(local)).toEqual(['branch', 'repo']);
    expect(scopesFor({ ...local, branch: undefined } as McpRepoIdentity)).toEqual(['repo']);
  });
});

describe('grant ids', () => {
  test('the same scope of the same repository is one grant; another branch or scope is another', () => {
    expect(grantIdOf('repo', clone('a'), true)).toBe(grantIdOf('repo', clone('b'), true));
    expect(grantIdOf('branch', clone('a'), true)).not.toBe(grantIdOf('branch', clone('b'), true));
    expect(grantIdOf('repo', clone('a'), true)).not.toBe(grantIdOf('branch', clone('a'), true));
    expect(grantIdOf('org', clone('a'), false, 'Liftoff')).toBe(orgGrantId('liftoff'));
    expect(grantIdOf('org', clone('a'), true)).toBe(orgGrantId(''));
  });

  test('an approval that does not ride is one place: another clone or branch is a grant of its own', () => {
    expect(grantIdOf('repo', clone('a'), false)).not.toBe(grantIdOf('repo', clone('a'), true));
    expect(grantIdOf('repo', clone('a'), false)).not.toBe(grantIdOf('repo', clone('b'), false));
    expect(grantIdOf('repo', clone('a'), false)).not.toBe(
      grantIdOf('repo', clone('a', 'liftoff/app', '/x/.git'), false),
    );
    expect(grantIdOf('repo', clone(), false)).toBe(grantIdOf('repo', clone(), false));
  });

  test('a grant is found under the id it is kept at', () => {
    for (const scope of ['branch', 'repo', 'org'] as const)
      for (const rides of [true, false]) {
        const made = approve({}, clone('main'), scope, { rides });
        expect(idOfGrant(made.grants[made.id] as McpGrant)).toBe(made.id);
      }
  });
});

describe('approving into a scope', () => {
  test('a branch grant, a repository grant and an organization grant each record what was approved', () => {
    const branch = approve({}, clone('main'), 'branch');
    expect(Object.values(branch.grants)).toEqual([
      {
        scope: 'branch',
        repo: 'github.com/liftoff/app',
        branch: 'main',
        rides: true,
        via: clone('main'),
        servers: { build: A },
        at: NOW,
      },
    ]);
    expect(branch.changed).toBe(true);

    const repo = approve({}, clone('main'), 'repo', { rides: false });
    expect(Object.values(repo.grants)[0]).toMatchObject({
      scope: 'repo',
      repo: 'github.com/liftoff/app',
      rides: false,
    });

    const org = approve({}, clone('main'), 'org');
    expect(org.id).toBe(orgGrantId('liftoff'));
    expect(Object.values(org.grants)[0]).toMatchObject({ scope: 'org', org: 'liftoff', servers: { build: A } });
  });

  test('approving again changes nothing; another server joins the grant, and the first place stays the grant’s place', () => {
    const first = approve({}, clone('main'), 'repo');
    expect(approve(first.grants, clone('main'), 'repo').changed).toBe(false);

    const second = approve(first.grants, clone('x'), 'repo', { name: 'lint', digest: B });
    expect(second.changed).toBe(true);
    expect(second.grants[second.id]).toMatchObject({ servers: { build: A, lint: B }, at: NOW, via: clone('main') });
  });

  test('a branch needs a branch, an organization needs a GitHub origin of that organization', () => {
    expect(() => approve({}, clone(), 'branch')).toThrow(TrustRefusal);
    expect(() => approve({}, local, 'org')).toThrow(TrustRefusal);
    expect(() => approve({}, clone('main', 'someone/else'), 'org')).toThrow('GitHub organization');
    try {
      approve({}, clone(), 'branch');
    } catch (error) {
      expect((error as TrustRefusal).code).toBe('mcp_trust_no_branch');
    }
  });
});

describe('what covers a repository', () => {
  const branchGrant = approve({}, clone('main'), 'branch').grants;
  const repoGrant = approve({}, clone('main'), 'repo').grants;

  test('a branch grant covers that branch of that repository and no other', () => {
    expect(coversOf(branchGrant, clone('main'), []).map(cover => cover.scope)).toEqual(['branch']);
    expect(coversOf(branchGrant, clone('other'), [])).toEqual([]);
    expect(coversOf(branchGrant, clone(), [])).toEqual([]);
  });

  test('a repository grant that rides covers every branch, a worktree (same origin and common directory) and a second clone, never a fork', () => {
    expect(coversOf(repoGrant, clone('other'), []).map(cover => cover.scope)).toEqual(['repo']);
    expect(coversOf(repoGrant, clone('main', 'liftoff/app', '/elsewhere/app/.git'), [])).toHaveLength(1);
    expect(coversOf(repoGrant, clone('main', 'someone/app'), [])).toEqual([]);
  });

  test('one that does not ride covers only the clone and branch it was made on', () => {
    const strict = approve({}, clone('main'), 'repo', { rides: false }).grants;
    expect(coversOf(strict, clone('main'), [])).toHaveLength(1);
    expect(coversOf(strict, clone('other'), [])).toEqual([]);
    expect(coversOf(strict, clone('main', 'liftoff/app', '/elsewhere/.git'), [])).toEqual([]);
  });

  test('a folder with no origin is covered only as the folder it is', () => {
    const grants = approve({}, local, 'repo').grants;
    expect(coversOf(grants, local, [])).toHaveLength(1);
    expect(coversOf(grants, { ...local, key: 'local:/w/other/.git' }, [])).toEqual([]);
    expect(coversOf(grants, clone('main'), ['local'])).toEqual([]);
  });

  test('an organization covers every repository it owns while it is listed, and nothing once it is not', () => {
    const grants = approve({}, clone('main'), 'org').grants;
    expect(coversOf(grants, clone('x', 'liftoff/other'), ['Liftoff']).map(cover => cover.scope)).toEqual(['org']);
    expect(coversOf(grants, clone('x', 'liftoff/other'), [])).toEqual([]);
    expect(coversOf(grants, clone('x', 'someone/other'), ['Liftoff'])).toEqual([]);
    expect(coversOf(grants, local, ['Liftoff'])).toEqual([]);
    // Listed by hand, nothing approved in it yet: it covers the repository, and no server.
    const bare = coversOf({}, clone('x', 'liftoff/other'), ['liftoff']);
    expect(bare).toHaveLength(1);
    expect(bare[0]?.servers).toEqual({});
  });

  test('the widest cover comes first', () => {
    const all = { ...branchGrant, ...repoGrant, ...approve({}, clone('main'), 'org').grants };
    expect(coversOf(all, clone('main'), ['liftoff']).map(cover => cover.scope)).toEqual(['org', 'repo', 'branch']);
  });
});

describe('whether a server is covered', () => {
  const covers = (rides: boolean) => coversOf(approve({}, clone('main'), 'repo', { rides }).grants, clone('main'), []);

  test('only the exact definition that was approved runs: a changed one asks, an added one asks, riding or not', () => {
    for (const rides of [true, false]) {
      expect(serverCovered(covers(rides), 'build', A)).toBe(true);
      expect(serverCovered(covers(rides), 'build', B)).toBe(false);
      expect(serverCovered(covers(rides), 'added', A)).toBe(false);
      // Renaming a changed server is no way round it: the name under which the digest was approved is the name it runs by.
      expect(serverCovered(covers(rides), 'build-renamed', B)).toBe(false);
    }
    expect(serverCovered([], 'build', A)).toBe(false);
  });
});
