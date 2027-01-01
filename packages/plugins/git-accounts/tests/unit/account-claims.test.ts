import { describe, expect, test } from 'bun:test';
import { type LaunchPart, type LaunchSpec, LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { decideAccountForFolder } from '../../daemon/lib/account-for-folder.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';

const AT = '2026-12-21T00:00:00.000Z' as ProjectInfo['createdAt'];
const HOME = '/home/me';
const CHECKOUT = `${HOME}/work/app`;
const COMMON = `${CHECKOUT}/.git`;

const account = (id: number, login: string): GitAccount => ({
  id: `github-${String(id)}` as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: String(id),
  login,
  scopes: [],
  keys: {},
  createdAt: AT,
});
const project = (id: string, path: string, rest: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({ id, name: id, path, source: 'existing-folder', createdAt: AT, ...rest }) as ProjectInfo;

/** The confirmed home project: not itself a repository, and its scan lists the checkout two folders down. */
const home = (rest: Partial<ProjectInfo> = {}) =>
  project('home', HOME, { accounts: ['github-1'], repos: [{ path: 'work/app' }], ...rest });
/** A configured child project rooted at a folder that is not a repository, and whose scan lists the same checkout. */
const child = (id = 'child', path = `${HOME}/work`, rest: Partial<ProjectInfo> = {}) =>
  project(id, path, { accounts: ['github-2'], repos: [{ path: 'app' }], ...rest });

const ofCheckout = async () => COMMON;
const exists = () => true;

describe('the project that owns the checkout is chosen before the account', () => {
  test('a confirmed home project and a child project that both scan the checkout: the child (the deeper folder) owns it, in either listing order', async () => {
    for (const projects of [
      [home(), child()],
      [child(), home()],
    ])
      expect(await decideAccountForFolder(CHECKOUT, projects, exists, ofCheckout)).toMatchObject({
        project: 'child',
        account: 'github-2',
      });
  });

  test('two configured children the rule cannot tell apart are a conflict that names both, not a folder no project knows', async () => {
    const one = child('one', `${HOME}/aa`, { repos: [{ path: 'x', commonDirectories: [COMMON] }] });
    const two = child('two', `${HOME}/bb`, { repos: [{ path: 'y', commonDirectories: [COMMON] }] });
    for (const projects of [
      [one, two],
      [two, one],
    ])
      expect(await decideAccountForFolder(CHECKOUT, projects, exists, ofCheckout)).toEqual({
        conflict: projects.map(each => each.name),
      });
  });

  test('two accounts on one project’s rows for one checkout are a conflict too, naming the project', async () => {
    const split = child('split', `${HOME}/work`, {
      repos: [
        { path: 'app', account: 'github-2' },
        { path: 'again', account: 'github-3', commonDirectories: [COMMON] },
      ],
    });
    expect(await decideAccountForFolder(CHECKOUT, [split], exists, ofCheckout)).toEqual({ conflict: ['split'] });
  });

  describe('a work tree made by hand under the home project, of a repository another project’s scan lists', () => {
    const TREE = `${HOME}/wt/app-fix`;
    const BOX_COMMON = `${HOME}/box/app/.git`;
    const ofTree = async () => BOX_COMMON;
    // A non-Git container whose scan row names the repository; the home project has no row for it.
    const box = project('box', `${HOME}/box`, {
      accounts: ['github-2'],
      repos: [{ path: 'app', commonDirectories: [BOX_COMMON] }],
    });

    test('is the container’s, whichever order they are listed in', async () => {
      for (const projects of [
        [home(), box],
        [box, home()],
      ])
        expect(await decideAccountForFolder(TREE, projects, exists, ofTree)).toMatchObject({
          project: 'box',
          account: 'github-2',
        });
    });

    test('is still the container’s when the home project also lists the checkout (the deeper folder owns it)', async () => {
      const listing = home({ repos: [{ path: 'wt/app-fix', commonDirectories: [BOX_COMMON] }] });
      for (const projects of [
        [listing, box],
        [box, listing],
      ])
        expect(await decideAccountForFolder(TREE, projects, exists, ofTree)).toMatchObject({
          project: 'box',
          account: 'github-2',
        });
    });

    test('the scan that holds the main checkout beats the home scan that only lists a work tree of it, in either order', async () => {
      const OUT = '/srv/w/app/.git';
      const listing = home({ repos: [{ path: 'wt/app-fix', commonDirectories: [OUT] }] });
      const container = project('srv', '/srv/w', {
        accounts: ['github-2'],
        repos: [{ path: 'app', commonDirectories: [OUT] }],
      });
      for (const projects of [
        [listing, container],
        [container, listing],
      ])
        expect(await decideAccountForFolder(TREE, projects, exists, async () => OUT)).toMatchObject({
          project: 'srv',
          account: 'github-2',
        });
    });

    test('the scan that holds the main checkout owns it even with no linked account: the folder gets none, never the home project’s', async () => {
      const OUT = '/srv/w/app/.git';
      const listing = home({ repos: [{ path: 'wt/app-fix', commonDirectories: [OUT] }] });
      const unlinked = project('srv', '/srv/w', { repos: [{ path: 'app', commonDirectories: [OUT] }] });
      for (const projects of [
        [listing, unlinked],
        [unlinked, listing],
      ])
        expect(await decideAccountForFolder(TREE, projects, exists, async () => OUT)).toBeUndefined();
    });

    test('a plain checkout in the home project itself still answers with the home project', async () => {
      expect(await decideAccountForFolder(CHECKOUT, [home(), box], exists, ofCheckout)).toMatchObject({
        project: 'home',
        account: 'github-1',
      });
    });
  });
});

describe('a launch in a checkout that configured projects still claim', () => {
  const spec = { folder: CHECKOUT, harness: 'claude-code' } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>;
  const KIT = {
    socket: '/run/fy/github-1.sock',
    publicKeyFile: '/run/fy/github-1.pub',
    knownHosts: '/run/fy/known_hosts',
    auth: true,
    signing: false,
  };
  const source = (projects: readonly ProjectInfo[], sshHelper?: () => Promise<string | undefined>) =>
    accountLaunchParts({
      commonDirectory: ofCheckout,
      projects: async () => projects,
      accounts: async () => [account(1, 'alice'), account(2, 'bob'), account(3, 'cy')],
      kit: async () => KIT,
      ...(sshHelper === undefined ? {} : { sshHelper }),
    });
  const entries = (parts: readonly LaunchPart[]) => {
    const env = parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
    return Array.from({ length: Number(env['GIT_CONFIG_COUNT']) }, (_, at) => [
      env[`GIT_CONFIG_KEY_${String(at)}`],
      env[`GIT_CONFIG_VALUE_${String(at)}`],
    ]);
  };

  test('is refused with a sentence naming both projects, never started on the host’s Git identity', async () => {
    const one = child('Alpha', `${HOME}/aa`, { repos: [{ path: 'x', commonDirectories: [COMMON] }] });
    const two = child('Beta', `${HOME}/bb`, { repos: [{ path: 'y', commonDirectories: [COMMON] }] });
    const refusal = await source([one, two])
      .parts(spec)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refusal).toBeInstanceOf(LaunchRefusal);
    expect((refusal as Error).message).toContain('“Alpha” and “Beta”');
    expect((refusal as Error).message).toContain('Git identity');
  });

  test('the source is REQUIRED, so the launch collector stops the launch with that sentence instead of dropping it', async () => {
    // The collector (core ferrets `collectLaunchParts`, tested in launch-parts-required.test.ts) drops an OPTIONAL source's refusal and
    // stops the launch on a REQUIRED one. A Package may not import another's internals, so what is pinned here is that this source is
    // required and that its refusal is a LaunchRefusal carrying the sentence the collector hands the owner.
    const one = child('Alpha', `${HOME}/aa`, { repos: [{ path: 'x', commonDirectories: [COMMON] }] });
    const two = child('Beta', `${HOME}/bb`, { repos: [{ path: 'y', commonDirectories: [COMMON] }] });
    const registered = source([one, two]);
    expect(registered.required).toBe(true);
    const refusal = await registered.parts(spec).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(LaunchRefusal);
    expect((refusal as Error).message).toContain('“Alpha” and “Beta”');
    // A checkout nobody claims is nothing to add: it launches, and an ordinary empty answer is not a refusal.
    expect(await source([child('far', '/srv/far', { repos: [{ path: 'zz' }] })]).parts(spec)).toEqual([]);
  });

  test('the home scan no longer hides the child’s checkout: it starts as the child project’s account', async () => {
    const parts = await source([home(), child()]).parts(spec);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'pane-env', plugin: 'git-accounts' });
    expect(entries(parts)).toContainEqual(['user.name', 'bob']);
  });

  test('a checkout no project claims still launches exactly as it did', async () => {
    expect(await source([child('far', '/srv/far', { repos: [{ path: 'zz' }] })]).parts(spec)).toEqual([]);
  });

  test('the nickname an ATTACHED repository was written with is rewritten for the helper too', async () => {
    const attached = project('app', '/srv/app', {
      accounts: ['github-1'],
      repos: [{ path: '.', remote: 'https://github.com/acme/app', via: 'scan-nick' }],
      extraRepos: [
        {
          path: CHECKOUT,
          commonDirectory: COMMON,
          addedAt: AT,
          remote: 'https://github.com/acme/lib',
          via: 'attach-nick',
          viaPort: 2222,
        },
      ],
    });
    const settings = entries(await source([attached], async () => '/managed/git-ssh').parts(spec));
    for (const prefix of ['git@scan-nick:', 'scan-nick:'])
      expect(settings).toContainEqual(['url.git@github.com:.insteadOf', prefix]);
    for (const prefix of ['git@attach-nick:', 'attach-nick:'])
      expect(settings).toContainEqual(['url.git@github.com:.insteadOf', prefix]);
    expect(settings).toContainEqual(['url.ssh://git@github.com/.insteadOf', 'ssh://attach-nick:2222/']);
  });
});
