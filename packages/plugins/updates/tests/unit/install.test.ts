import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InstantSchema } from '@ferretry/std';
import should from 'should';
import * as update from '../../contract/index.ts';
import {
  classifyInstallMethod,
  describeInstallMethod,
  INSTALL_METHOD_LABELS,
  type InstallFacts,
  type InstallMethod,
  isNewerMajorVersion,
  isPrereleaseVersion,
  isUpdateAvailable,
  knownLatestRelease,
  latestReleaseApiUrl,
  parseGitHubLatestRelease,
  parseGitHubNewestRelease,
  parseGitHubNewestTag,
  parseGitHubStableReleases,
  planUpdate,
  releaseDownloadBase,
  RELEASE_OWNER,
  RELEASE_REPO,
  RELEASE_SLUG,
  releaseFlakeReference,
  releasesApiUrl,
  releaseTagsApiUrl,
  releaseTapName,
  releaseTapUrl,
} from '../../contract/index.ts';
import { assertCoversEverySchema, assertRejects, assertRoundTrips, type SchemaCase } from './schema-cases.ts';

const STORE = '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-ferretry-4.28.0';
const HOME = '/home/kirin';

const facts = (overrides: Partial<InstallFacts>): InstallFacts => ({
  product: 'ferretry',
  compiled: true,
  launchedPath: '/home/kirin/.local/bin/fyd',
  resolvedPath: '/home/kirin/.local/bin/fyd',
  homeDirectory: HOME,
  platform: 'linux',
  ...overrides,
});

const latest = { version: '4.29.0', url: 'https://github.com/kirinnee/ferretry/releases/tag/v4.29.0' };
const report = {
  from: '4.28.0',
  target: '4.29.0',
  outcome: 'succeeded',
  message: 'Updated to 4.29.0.',
  finishedAt: '2026-10-18T10:00:00.000Z',
} as const;
const view = {
  current: '4.28.0',
  method: { kind: 'nix-profile', element: 'ferretry' },
  plan: planUpdate({ kind: 'nix-profile', element: 'ferretry' }, { product: 'ferretry', clientName: 'fy' }),
  check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest },
  available: true,
  midTurn: 0,
  autoInstall: false,
  job: null,
} as const;

const cases: SchemaCase[] = [
  { name: 'system package manager', schema: update.SystemPackageManagerSchema, value: 'dnf' },
  { name: 'nix module manager', schema: update.NixModuleManagerSchema, value: 'nix-darwin' },
  { name: 'nix system manager', schema: update.NixSystemManagerSchema, value: 'nixos' },
  { name: 'install method', schema: update.InstallMethodSchema, value: { kind: 'homebrew', cask: 'ferretry' } },
  { name: 'step', schema: update.UpdateStepSchema, value: { command: 'fy daemon restart', note: 'now' } },
  { name: 'plan', schema: update.UpdatePlanSchema, value: view.plan },
  { name: 'latest release', schema: update.LatestReleaseSchema, value: latest },
  { name: 'check', schema: update.UpdateCheckSchema, value: view.check },
  { name: 'outcome', schema: update.UpdateOutcomeSchema, value: 'rolled-back' },
  { name: 'report', schema: update.UpdateReportSchema, value: report },
  { name: 'job', schema: update.UpdateJobSchema, value: { state: 'finished', report } },
  { name: 'view', schema: update.DaemonUpdateViewSchema, value: view },
  {
    name: 'start request',
    schema: update.DaemonUpdateStartRequestSchema,
    value: { target: '4.29.0', when: 'now' },
  },
  { name: 'version', schema: update.VersionSchema, value: '5.0.0' },
  {
    name: 'status',
    schema: update.UpdateStatusSchema,
    value: { current: '5.0.0', available: false, autoInstall: false, midTurn: 0 },
  },
  {
    name: 'settings held',
    schema: update.DaemonUpdateSettingsHeldSchema,
    value: { held: ['updates install automatically when idle'], view },
  },
  { name: 'config', schema: update.UpdatesConfigSchema, value: { autoInstall: false } },
  { name: 'settings patch', schema: update.DaemonUpdateSettingsPatchSchema, value: { autoInstall: true } },
  { name: 'restart answer', schema: update.DaemonRestartAnswerSchema, value: { restarting: true } },
];

describe('daemon update schemas', () => {
  it('covers every exported schema', () => assertCoversEverySchema(update, cases));
  it('round-trips every case', () => assertRoundTrips(cases));
  it('refuses what the contract does not allow', () =>
    assertRejects([
      { name: 'extra key', schema: update.DaemonUpdateSettingsPatchSchema, value: { autoInstall: true, x: 1 } },
      { name: 'bad target', schema: update.DaemonUpdateStartRequestSchema, value: { target: 'latest', when: 'now' } },
      { name: 'not restarting', schema: update.DaemonRestartAnswerSchema, value: { restarting: false } },
      {
        name: 'empty self plan',
        schema: update.UpdatePlanSchema,
        value: { kind: 'self', steps: [], rollback: 'none' },
      },
    ]));
});

describe('classifyInstallMethod', () => {
  const classify = (overrides: Partial<InstallFacts>): InstallMethod => classifyInstallMethod(facts(overrides));

  it('calls a source run a development build', () => {
    should(classify({ compiled: false }).kind).equal('unknown');
  });

  it('recognises the pinned v4 Homebrew cask and preserves its full name', () => {
    should(classify({ resolvedPath: '/opt/homebrew/Caskroom/ferretry@4/4.291.10/fyd' })).deepEqual({
      kind: 'homebrew',
      cask: 'kirinnee/ferretry/ferretry@4',
    });
  });

  it('names the pinned @4 cask in full for a 5.x daemon too, so --check and the @4-to-plain swap say it right', () => {
    should(classify({ resolvedPath: '/usr/local/Caskroom/ferretry@4/5.0.0/fyd' })).deepEqual({
      kind: 'homebrew',
      cask: 'kirinnee/ferretry/ferretry@4',
    });
    should(classify({ resolvedPath: '/opt/homebrew/Caskroom/ferretry@40/4.0.0/fyd' }).kind).equal('standalone');
  });

  it('recognises a Homebrew cask by its Caskroom', () => {
    should(
      classify({
        platform: 'darwin',
        launchedPath: '/opt/homebrew/bin/fyd',
        resolvedPath: '/opt/homebrew/Caskroom/ferretry/4.28.0/fyd',
      }),
    ).deepEqual({ kind: 'homebrew', cask: 'kirinnee/ferretry/ferretry' });
  });

  it('recognises a file a system package manager owns', () => {
    should(classify({ launchedPath: '/usr/bin/fyd', resolvedPath: '/usr/bin/fyd', systemPackage: 'apt' })).deepEqual({
      kind: 'system-package',
      manager: 'apt',
    });
  });

  it('calls a launched store path an ephemeral nix shell', () => {
    should(classify({ launchedPath: `${STORE}/bin/fyd`, resolvedPath: `${STORE}/bin/fyd` })).deepEqual({
      kind: 'nix-shell',
      storePath: STORE,
    });
  });

  it('calls a system profile a module of the platform’s system manager', () => {
    should(
      classify({
        launchedPath: '/run/current-system/sw/bin/fyd',
        resolvedPath: `${STORE}/bin/fyd`,
        platform: 'darwin',
      }),
    ).deepEqual({ kind: 'nix-module', manager: 'nix-darwin' });
    should(
      classify({ launchedPath: '/etc/profiles/per-user/kirin/bin/fyd', resolvedPath: `${STORE}/bin/fyd` }),
    ).deepEqual({ kind: 'nix-module', manager: 'nixos' });
  });

  it('calls a per-user system profile home-manager when home-manager built it', () => {
    const perUser = { launchedPath: '/etc/profiles/per-user/kirin/bin/fyd', resolvedPath: `${STORE}/bin/fyd` };
    should(classify({ ...perUser, platform: 'darwin', viaHomeManagerPath: true })).deepEqual({
      kind: 'nix-module',
      manager: 'home-manager',
      via: 'nix-darwin',
    });
    should(classify({ ...perUser, viaHomeManagerPath: true })).deepEqual({
      kind: 'nix-module',
      manager: 'home-manager',
      via: 'nixos',
    });
    should(classify({ ...perUser, platform: 'darwin', viaHomeManagerPath: false })).deepEqual({
      kind: 'nix-module',
      manager: 'nix-darwin',
    });
    // The user's own nix profile having a home-manager element says nothing about a system profile.
    should(classify({ ...perUser, homeManagerProfile: true })).deepEqual({ kind: 'nix-module', manager: 'nixos' });
  });

  it('decides a user profile path by what holds it', () => {
    const viaProfile = { launchedPath: `${HOME}/.nix-profile/bin/fyd`, resolvedPath: `${STORE}/bin/fyd` };
    should(classify({ ...viaProfile, nixProfileElement: 'ferretry' })).deepEqual({
      kind: 'nix-profile',
      element: 'ferretry',
    });
    should(classify({ ...viaProfile, homeManagerProfile: true })).deepEqual({
      kind: 'nix-module',
      manager: 'home-manager',
    });
    should(classify({ ...viaProfile, viaHomeManagerPath: true })).deepEqual({
      kind: 'nix-module',
      manager: 'home-manager',
    });
    should(classify(viaProfile).kind).equal('unknown');
    should(
      classify({
        ...viaProfile,
        homeDirectory: `${HOME}/`,
        launchedPath: `${HOME}/.local/state/nix/profiles/profile/bin/fyd`,
      }),
    ).deepEqual({ kind: 'unknown', reason: 'this nix profile has no element for it; it may have come from nix-env' });
  });

  it('refuses to guess at a store path reached some other way', () => {
    should(classify({ launchedPath: '/usr/local/bin/fyd', resolvedPath: `${STORE}/bin/fyd` }).kind).equal('unknown');
  });

  it('calls anything else a standalone binary in its directory', () => {
    should(classify({})).deepEqual({ kind: 'standalone', directory: '/home/kirin/.local/bin' });
    should(classify({ launchedPath: '/fyd', resolvedPath: '/fyd' })).deepEqual({ kind: 'standalone', directory: '/' });
  });
});

describe('planUpdate', () => {
  const context = { product: 'ferretry', clientName: 'fy' };
  const plan = (method: InstallMethod) => planUpdate(method, context);

  it('self-updates only what needs no sudo and changes no configuration', () => {
    const kinds = (
      [
        { kind: 'homebrew', cask: 'ferretry' },
        { kind: 'nix-profile', element: 'ferretry' },
        { kind: 'nix-shell', storePath: STORE },
        { kind: 'nix-module', manager: 'home-manager' },
        { kind: 'nix-module', manager: 'nix-darwin' },
        { kind: 'nix-module', manager: 'nixos' },
        { kind: 'nix-module', manager: 'home-manager', via: 'nix-darwin' },
        { kind: 'system-package', manager: 'apt' },
        { kind: 'system-package', manager: 'dnf' },
        { kind: 'standalone', directory: '/opt/fy' },
        { kind: 'unknown', reason: 'x' },
      ] satisfies InstallMethod[]
    ).map(method => [method.kind, plan(method).kind]);
    should(kinds).deepEqual([
      ['homebrew', 'self'],
      ['nix-profile', 'self'],
      ['nix-shell', 'switch'],
      ['nix-module', 'manual'],
      ['nix-module', 'manual'],
      ['nix-module', 'manual'],
      ['nix-module', 'manual'],
      ['system-package', 'manual'],
      ['system-package', 'manual'],
      ['standalone', 'self'],
      ['unknown', 'manual'],
    ]);
  });

  it('names the exact commands', () => {
    const commands = (method: InstallMethod) => plan(method).steps.map(step => step.command);
    should(commands({ kind: 'homebrew', cask: 'ferretry' })).deepEqual([
      'brew upgrade --cask ferretry',
      'fy daemon restart',
    ]);
    should(plan({ kind: 'homebrew', cask: 'ferretry' })).have.property('rollback', 'none');
    should(commands({ kind: 'nix-profile', element: 'ferretry' })[0]).equal('nix profile upgrade ferretry');
    should(commands({ kind: 'nix-shell', storePath: STORE })).deepEqual([
      'nix profile install github:kirinnee/ferretry',
      'fy daemon install',
    ]);
    should(commands({ kind: 'nix-module', manager: 'home-manager' })[1]).equal('home-manager switch --flake .');
    should(commands({ kind: 'nix-module', manager: 'nix-darwin' })[1]).equal('darwin-rebuild switch --flake .');
    should(commands({ kind: 'nix-module', manager: 'nixos' })[1]).equal('sudo nixos-rebuild switch --flake .');
    should(commands({ kind: 'nix-module', manager: 'home-manager', via: 'nix-darwin' })).deepEqual([
      'nix flake update ferretry',
      'darwin-rebuild switch --flake .',
      'fy daemon restart',
    ]);
    should(commands({ kind: 'nix-module', manager: 'home-manager', via: 'nixos' })[1]).equal(
      'sudo nixos-rebuild switch --flake .',
    );
    should(commands({ kind: 'system-package', manager: 'apt' })[0]).equal(
      'sudo apt-get update && sudo apt-get install --only-upgrade fy',
    );
    should(commands({ kind: 'system-package', manager: 'yum' })[0]).equal('sudo yum upgrade fy');
    should(commands({ kind: 'standalone', directory: '/opt/fy' })).deepEqual(['fy update']);
    should(commands({ kind: 'unknown', reason: 'x' })).deepEqual([]);
  });
  it('says which system manager applies a home-manager install, in the step text', () => {
    const inside = plan({ kind: 'nix-module', manager: 'home-manager', via: 'nix-darwin' });
    should(inside)
      .have.property('explanation')
      .match(/home-manager configuration, which nix-darwin applies/u);
    should(inside.steps.map(step => step.note)).deepEqual([
      'in the flake that holds your home-manager configuration; the input may have another name',
      'home-manager is applied by this nix-darwin rebuild; there is no separate home-manager switch',
      undefined,
    ]);
    const standalone = plan({ kind: 'nix-module', manager: 'home-manager' });
    should(standalone)
      .have.property('explanation')
      .match(/from your home-manager configuration, which pins/u);
    should(plan({ kind: 'nix-module', manager: 'nixos' }))
      .have.property('explanation')
      .match(/your nixos configuration/u);
  });
});

describe('descriptions', () => {
  it('labels and describes every method', () => {
    const methods: InstallMethod[] = [
      { kind: 'homebrew', cask: 'ferretry' },
      { kind: 'nix-profile', element: 'ferretry' },
      { kind: 'nix-shell', storePath: STORE },
      { kind: 'nix-module', manager: 'nixos' },
      { kind: 'nix-module', manager: 'home-manager', via: 'nix-darwin' },
      { kind: 'system-package', manager: 'apt' },
      { kind: 'standalone', directory: '/opt/fy' },
      { kind: 'unknown', reason: 'a dev build' },
    ];
    should(methods.map(describeInstallMethod)).deepEqual([
      'Homebrew cask ferretry',
      'nix profile element ferretry',
      `nix shell store path ${STORE}`,
      'nixos module',
      'home-manager (via nix-darwin) module',
      'apt package',
      'standalone binary in /opt/fy',
      'unrecognised install (a dev build)',
    ]);
    should(Object.keys(INSTALL_METHOD_LABELS).sort()).deepEqual(
      [...new Set(methods.map(method => method.kind))].sort(),
    );
  });

  it('names the release repository from the root package.json, which is NOT the product name', () => {
    const { repository } = JSON.parse(readFileSync(join(import.meta.dir, '../../../../../package.json'), 'utf8'));
    should(repository).equal(`github:${RELEASE_OWNER}/${RELEASE_REPO}`);
    should(RELEASE_SLUG).equal(repository.replace(/^github:/u, ''));
    // Every address is built from the repository, and none takes a product: a repository moved to a name other than the
    // product's cannot leave updates and downloads pointing at the old one.
    should(releaseFlakeReference()).equal(`github:${RELEASE_SLUG}`);
    should(releaseTapName()).equal(RELEASE_SLUG);
    should(releaseTapUrl()).equal(`https://github.com/${RELEASE_SLUG}`);
    should(releaseDownloadBase('4.29.0')).startWith(`https://github.com/${RELEASE_SLUG}/releases/download/`);
    should(latestReleaseApiUrl()).equal(`https://api.github.com/repos/${RELEASE_SLUG}/releases/latest`);
    should(releaseTagsApiUrl()).startWith(`https://api.github.com/repos/${RELEASE_SLUG}/tags`);
    should(parseGitHubNewestTag([{ name: 'v4.30.1' }])?.url).equal(
      `https://github.com/${RELEASE_SLUG}/releases/tag/v4.30.1`,
    );
  });

  it('builds the release addresses from the repository', () => {
    should(releaseFlakeReference()).equal('github:kirinnee/ferretry');
    should(releaseTapName()).equal('kirinnee/ferretry');
    should(releaseTapUrl()).equal('https://github.com/kirinnee/ferretry');
    should(latestReleaseApiUrl()).equal('https://api.github.com/repos/kirinnee/ferretry/releases/latest');
    should(releaseDownloadBase('4.29.0')).equal('https://github.com/kirinnee/ferretry/releases/download/v4.29.0');
  });
});

describe('latest release', () => {
  const answer = {
    tag_name: 'v4.29.0',
    html_url: 'https://github.com/kirinnee/ferretry/releases/tag/v4.29.0',
    draft: false,
    prerelease: false,
    published_at: '2026-10-18T08:00:00Z',
    assets: [],
  };

  it('reads a published release', () => {
    should(parseGitHubLatestRelease(answer)).deepEqual({
      version: '4.29.0',
      url: answer.html_url,
      publishedAt: '2026-10-18T08:00:00.000Z',
    });
    should(parseGitHubLatestRelease({ ...answer, published_at: null })).deepEqual({
      version: '4.29.0',
      url: answer.html_url,
    });
  });

  it('refuses anything that is not a published semver release over https', () => {
    should(parseGitHubLatestRelease('nope')).be.undefined();
    should(parseGitHubLatestRelease({ ...answer, draft: true })).be.undefined();
    should(parseGitHubLatestRelease({ ...answer, prerelease: true })).be.undefined();
    should(parseGitHubLatestRelease({ ...answer, tag_name: 'nightly' })).be.undefined();
    should(parseGitHubLatestRelease({ ...answer, html_url: 'http://example.com/x' })).be.undefined();
  });

  it('reads the highest stable tag, ignoring pre-releases and names that are not versions', () => {
    should(releaseTagsApiUrl()).equal('https://api.github.com/repos/kirinnee/ferretry/tags?per_page=30');
    const names = (...list: string[]) => list.map(name => ({ name }));
    should(parseGitHubNewestTag(names('v4.29.0', 'v4.30.1', 'v4.30.0', 'v5.0.0-rc.1', 'nightly', '4.31.0'))).deepEqual({
      version: '4.30.1',
      url: 'https://github.com/kirinnee/ferretry/releases/tag/v4.30.1',
    });
    should(parseGitHubNewestTag(names('nightly', 'v5.0.0-rc.1'))).be.undefined();
    should(parseGitHubNewestTag('nope')).be.undefined();
  });

  it('compares versions, and never calls an unparseable one newer', () => {
    should(isUpdateAvailable('4.28.0', latest)).be.true();
    should(isUpdateAvailable('4.29.0', latest)).be.false();
    should(isUpdateAvailable('4.30.0', latest)).be.false();
    should(isUpdateAvailable('dev', latest)).be.false();
    should(isUpdateAvailable('4.28.0', undefined)).be.false();
  });

  it('never offers a lower version to a pre-release, and offers the final release over its own pre-release', () => {
    // A 5.0 pre-release runs while GitHub's latest stable release is still 4.x (a pre-release is never "latest").
    should(isUpdateAvailable('5.0.0-rc.1', { ...latest, version: '4.296.2' })).be.false();
    should(isUpdateAvailable('5.0.0-rc.1', { ...latest, version: '4.999.999' })).be.false();
    should(isUpdateAvailable('5.0.0-rc.2', { ...latest, version: '5.0.0-rc.1' })).be.false();
    should(isUpdateAvailable('5.0.0-rc.1', { ...latest, version: '5.0.0' })).be.true();
    should(isUpdateAvailable('5.0.0-rc.1', { ...latest, version: '5.0.1' })).be.true();
  });

  it('offers only updates within the installed major version', () => {
    should(isUpdateAvailable('4.291.9', { ...latest, version: '5.0.0' })).be.false();
    should(isUpdateAvailable('4.291.9', { ...latest, version: '5.0.0-rc.1' })).be.false();
    should(isUpdateAvailable('4.291.9', { ...latest, version: '4.291.10' })).be.true();
    should(isUpdateAvailable('4.291.9', { ...latest, version: '4.292.0' })).be.true();
  });

  it('never offers the next major as a plain update: 5.x does not see 6.x', () => {
    should(isUpdateAvailable('5.0.3', { ...latest, version: '6.0.0' })).be.false();
    should(isUpdateAvailable('5.0.3', { ...latest, version: '6.0.0-rc.1' })).be.false();
    should(isUpdateAvailable('5.0.3', { ...latest, version: '5.0.4' })).be.true();
    should(isUpdateAvailable('5.0.3', { ...latest, version: '5.1.0' })).be.true();
    should(isUpdateAvailable('5.0.3', { ...latest, version: '5.0.3' })).be.false();
  });

  it('knows a newer major from a patch, a minor, an older release and an unparseable one', () => {
    should(isNewerMajorVersion('5.0.3', '6.0.0')).be.true();
    should(isNewerMajorVersion('5.0.3', '6.0.0-rc.1')).be.true();
    should(isNewerMajorVersion('5.0.3', '5.9.9')).be.false();
    should(isNewerMajorVersion('5.0.3', '4.291.10')).be.false();
    should(isNewerMajorVersion('dev', '6.0.0')).be.false();
    should(isNewerMajorVersion('5.0.3', 'latest')).be.false();
  });

  it('keeps the last good answer through a failed check', () => {
    should(knownLatestRelease({ state: 'never' })).be.undefined();
    const check = update.UpdateCheckSchema.parse(view.check);
    should(knownLatestRelease(check)).deepEqual(latest);
    const failedAt = InstantSchema.parse('2026-10-18T10:00:00.000Z');
    should(knownLatestRelease({ state: 'failed', checkedAt: failedAt, reason: 'offline' })).be.undefined();
    should(
      knownLatestRelease({
        state: 'failed',
        checkedAt: failedAt,
        reason: 'offline',
        lastKnown: { checkedAt: InstantSchema.parse(view.check.checkedAt), latest },
      }),
    ).deepEqual(latest);
  });
});

describe('parseNixProfileList', () => {
  const daemon = `${STORE}/bin/fyd`;

  it('names the version-3 element holding the executable', () => {
    should(
      update.parseNixProfileList(
        { version: 3, elements: { ripgrep: { storePaths: ['/nix/store/x-rg'] }, ferretry: { storePaths: [STORE] } } },
        [daemon],
      ),
    ).deepEqual({ element: 'ferretry', homeManager: false });
  });

  it('names a version-2 element by its index', () => {
    should(update.parseNixProfileList({ version: 2, elements: [{}, { storePaths: [STORE] }] }, [daemon])).deepEqual({
      element: '1',
      homeManager: false,
    });
  });

  it('recognises a home-manager generation', () => {
    should(
      update.parseNixProfileList(
        { elements: { 'home-manager-path': { storePaths: ['/nix/store/y-home-manager-path'] } } },
        [daemon],
      ),
    ).deepEqual({ element: undefined, homeManager: true });
    should(
      update.parseNixProfileList({ elements: [{ storePaths: ['/nix/store/y-home-manager-path'] }] }, [daemon]),
    ).have.property('homeManager', true);
  });

  it('answers no element for anything else', () => {
    should(update.parseNixProfileList('garbage', [daemon])).deepEqual({ homeManager: false });
    should(update.parseNixProfileList({ elements: { other: { storePaths: [`${STORE}-other`] } } }, [daemon])).deepEqual(
      {
        element: undefined,
        homeManager: false,
      },
    );
  });
});

describe('parseNixProfileList hands on where the entry came from', () => {
  const MINE = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-ferretry-5.0.0';
  const OTHER = '/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-ferretry-5.0.0';
  const PREVIEW = 'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview';

  it('finds the entry by its store path among several, whatever it is called', () => {
    for (const name of ['v5', 'ferretry', 'my-fy']) {
      const list = {
        version: 3,
        elements: {
          other: { storePaths: [OTHER], originalUrl: 'github:someone/else' },
          [name]: { storePaths: [MINE], originalUrl: PREVIEW },
        },
      };
      should(update.parseNixProfileList(list, [`${MINE}/bin/fyd`])).deepEqual({
        element: name,
        originalUrl: PREVIEW,
        homeManager: false,
      });
    }
  });

  it('with two Ferretry entries takes the one that holds the program, and its own address', () => {
    const list = {
      elements: {
        old: { storePaths: [OTHER], originalUrl: 'github:kirinnee/ferretry' },
        v5: { storePaths: [MINE], originalUrl: PREVIEW },
      },
    };
    should(update.parseNixProfileList(list, [`${MINE}/bin/fyd`])).match({ element: 'v5', originalUrl: PREVIEW });
    should(update.parseNixProfileList(list, [`${OTHER}/bin/fyd`])).match({
      element: 'old',
      originalUrl: 'github:kirinnee/ferretry',
    });
  });

  it('gives none, never a guess, when the list has no originalUrl, a bad one, or the older array shape', () => {
    should(update.parseNixProfileList({ elements: { v5: { storePaths: [MINE] } } }, [MINE])).deepEqual({
      element: 'v5',
      homeManager: false,
    });
    should(update.parseNixProfileList({ elements: { v5: { storePaths: [MINE], originalUrl: 7 } } }, [MINE])).deepEqual({
      element: 'v5',
      homeManager: false,
    });
    should(update.parseNixProfileList({ elements: [{ storePaths: [MINE] }] }, [MINE])).deepEqual({
      element: '0',
      homeManager: false,
    });
  });
});

describe('followsPreview', () => {
  it('is true for this repository on rebuild/preview, in the forms Nix writes', () => {
    for (const text of [
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild%2Fpreview',
      'git+https://github.com/kirinnee/ferretry?dir=x&ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview&dir=x',
      'github:kirinnee/ferretry/rebuild/preview',
      'github:kirinnee/ferretry/rebuild%2Fpreview',
    ])
      should([text, update.followsPreview(text)]).deepEqual([text, true]);
  });

  it('is false for another repository, another ref, a pinned rev, a bare product and anything unreadable', () => {
    for (const text of [
      'git+https://github.com/someone/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry-fork?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry/sub?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=main',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview2',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview&ref=main',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview&rev=0123456789012345678901234567890123456789',
      'git+https://github.com/kirinnee/ferretry',
      'git+https://gitlab.com/kirinnee/ferretry?ref=rebuild/preview',
      'git+https://user@github.com/kirinnee/ferretry?ref=rebuild/preview',
      'git+https://github.com:8443/kirinnee/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview#frag',
      'git+ssh://github.com/kirinnee/ferretry?ref=rebuild/preview',
      'github:kirinnee/ferretry',
      'github:kirinnee/ferretry/main',
      'github:kirinnee/ferretry/0123456789012345678901234567890123456789',
      'github:kirinnee/ferretry/rebuild/preview/extra',
      'github:kirinnee/ferretry/rebuild/preview?rev=0123456789012345678901234567890123456789',
      'github:someone/ferretry/rebuild/preview',
      'github:kirinnee/ferretry/rebuild/%E0%A4%A',
      'text that mentions kirinnee/ferretry and rebuild/preview',
      'not a url',
      '',
    ])
      should([text, update.followsPreview(text)]).deepEqual([text, false]);
    should(update.followsPreview(undefined)).equal(false);
  });
});

describe('parseNixProfileList and the link chain', () => {
  const OUTER = '/nix/store/c2shzv960i5hnnspql90apvg2f2d7bah-ferretry';
  const INNER = '/nix/store/xlkmzv960i5hnnspql90apvg2f2d7bah-fyd-4.31.0';
  const HM = '/nix/store/r8lckl3m305x39jxxx5bi5vxiaav6q30-home-manager-path';
  const profile = {
    version: 3,
    elements: {
      ferretry: { storePaths: [OUTER] },
      'home-manager-path': { storePaths: [HM] },
    },
  };

  it('names the element by the OUTER store path of a symlink-join package, with a home-manager element beside it', () => {
    should(update.parseNixProfileList(profile, [`${INNER}/bin/fyd`, `${OUTER}/bin/fyd`])).deepEqual({
      element: 'ferretry',
      homeManager: true,
    });
    should(update.parseNixProfileList(profile, [`${INNER}/bin/fyd`])).deepEqual({
      element: undefined,
      homeManager: true,
    });
  });

  it('never names the home-manager element as the element', () => {
    should(update.parseNixProfileList(profile, [`${HM}/bin`])).deepEqual({ element: undefined, homeManager: true });
    should(update.parseNixProfileList({ elements: [{ storePaths: [HM] }] }, [`${HM}/bin`])).deepEqual({
      element: undefined,
      homeManager: true,
    });
  });

  it('walks the whole chain: a profile link, a symlink join, an inner derivation', async () => {
    const links: Record<string, string> = {
      '/home/kirin/.nix-profile': '/home/kirin/.local/state/nix/profiles/profile',
      '/home/kirin/.local/state/nix/profiles/profile': 'profile-7-link',
      '/home/kirin/.local/state/nix/profiles/profile-7-link': '/nix/store/00p7zv960i5hnnspql90apvg2f2d7bah-profile',
      '/nix/store/00p7zv960i5hnnspql90apvg2f2d7bah-profile/bin/fyd': `${OUTER}/bin/fyd`,
      [`${OUTER}/bin/fyd`]: `${INNER}/bin/fyd`,
    };
    const hops = await update.symlinkHops('/home/kirin/.nix-profile/bin/fyd', async path => links[path]);
    should(hops).deepEqual([
      '/home/kirin/.local/state/nix/profiles/profile',
      '/home/kirin/.local/state/nix/profiles/profile-7-link',
      '/nix/store/00p7zv960i5hnnspql90apvg2f2d7bah-profile',
      `${OUTER}/bin/fyd`,
      `${INNER}/bin/fyd`,
    ]);
    should(update.storePathHops(hops)).deepEqual([
      '/nix/store/00p7zv960i5hnnspql90apvg2f2d7bah-profile',
      `${OUTER}/bin/fyd`,
      `${INNER}/bin/fyd`,
    ]);
    should(update.passesThroughHomeManagerPath(hops)).be.false();
  });

  it('follows relative targets and dot segments, and sees a directory link into home-manager-path', async () => {
    const links: Record<string, string> = {
      '/home/kirin/.nix-profile': '../../nix/./profile',
      '/nix/profile/bin': `${HM}/bin`,
    };
    const hops = await update.symlinkHops('/home/kirin/.nix-profile/bin/fyd', async path => links[path]);
    should(hops).deepEqual(['/home/kirin/../../nix/./profile', `${HM}/bin`]);
    should(update.passesThroughHomeManagerPath(hops)).be.true();
    should(update.passesThroughHomeManagerPath([`${HM}`])).be.true();
    should(update.passesThroughHomeManagerPath(['/nix/store/zz-not-home-manager-path-2/bin'])).be.false();
  });

  it('stops on a link loop and answers no hops for a plain file', async () => {
    const loop = await update.symlinkHops('/a', async () => '/a');
    should(loop).have.length(40);
    should(await update.symlinkHops('/x/y', async () => undefined)).deepEqual([]);
    should(await update.symlinkHops('/x/..', async () => undefined)).deepEqual([]);
  });
});

describe('the preview channel (a pre-release build follows pre-releases)', () => {
  const entry = (tag: string, extra: Record<string, unknown> = {}) => ({
    tag_name: tag,
    html_url: `https://github.com/kirinnee/ferretry/releases/tag/${tag}`,
    draft: false,
    prerelease: tag.includes('-'),
    published_at: '2026-12-12T08:00:00Z',
    ...extra,
  });

  it('names the release list address and tells a pre-release build from a stable one', () => {
    should(releasesApiUrl()).equal('https://api.github.com/repos/kirinnee/ferretry/releases?per_page=20');
    should(isPrereleaseVersion('5.0.0-rc.1')).be.true();
    should(isPrereleaseVersion('4.296.2')).be.false();
    should(isPrereleaseVersion('dev')).be.false();
  });

  it('picks the highest release of the running major, pre-releases included', () => {
    const list = [entry('v4.296.2'), entry('v5.0.0-rc.1'), entry('v5.0.0-rc.3'), entry('v5.0.0-rc.2')];
    should(parseGitHubNewestRelease(list, '5.0.0-rc.1')?.version).equal('5.0.0-rc.3');
  });

  it('never offers v4 to an rc, even when v4 is the only thing newer-looking in the list', () => {
    const list = [entry('v4.999.0'), entry('v5.0.0-rc.1')];
    const found = parseGitHubNewestRelease(list, '5.0.0-rc.1');
    should(found?.version).equal('5.0.0-rc.1');
    should(isUpdateAvailable('5.0.0-rc.1', found)).be.false();
    should(parseGitHubNewestRelease([entry('v4.999.0')], '5.0.0-rc.1')).be.undefined();
  });

  it('offers the final release over its own rc, and skips drafts and non-versions', () => {
    const list = [entry('v5.0.0', { draft: true }), entry('nightly'), entry('v5.0.0-rc.4')];
    should(parseGitHubNewestRelease(list, '5.0.0-rc.1')?.version).equal('5.0.0-rc.4');
    should(parseGitHubNewestRelease([...list, entry('v5.0.0')], '5.0.0-rc.1')?.version).equal('5.0.0');
    should(parseGitHubNewestRelease([entry('v6.0.0-rc.1'), entry('v5.0.0-rc.2')], '5.0.0-rc.1')?.version).equal(
      '5.0.0-rc.2',
    );
  });

  it('refuses an answer that is not a list, and a page that is not https', () => {
    should(parseGitHubNewestRelease('nope', '5.0.0-rc.1')).be.undefined();
    should(
      parseGitHubNewestRelease([entry('v5.0.0-rc.2', { html_url: 'http://x.test/' })], '5.0.0-rc.1'),
    ).be.undefined();
  });
});

describe('a test build is unsigned, so a standalone install is never promised a one-click update to one', () => {
  const standalone: InstallMethod = { kind: 'standalone', directory: '/opt/fy' };
  const context = { product: 'ferretry', clientName: 'fy' };

  it('turns a standalone update to a pre-release into the pinned installer, saying updates are off', () => {
    const result = planUpdate(standalone, { ...context, target: '5.0.0-rc.2' });
    should(result.kind).equal('manual');
    should(result)
      .have.property('explanation')
      .match(/not signed/u)
      .and.match(/Updates stay off/u);
    should(result)
      .have.property('steps')
      .deepEqual([
        {
          command:
            'curl -fsSL https://github.com/kirinnee/ferretry/releases/download/v5.0.0-rc.2/install.sh | VERSION=v5.0.0-rc.2 BIN_DIR=/opt/fy bash',
          note: 'checks the download against its checksum list only; no signature exists for a test build',
        },
      ]);
  });

  it('carries the real install directory, so binaries are replaced where they are and not in ~/.local/bin', () => {
    const command = (directory: string) =>
      (planUpdate({ kind: 'standalone', directory }, { ...context, target: '5.0.0-rc.2' }).steps[0] ?? { command: '' })
        .command;
    should(command('/opt/fy')).match(/ VERSION=v5\.0\.0-rc\.2 BIN_DIR=\/opt\/fy bash$/u);
    should(command("/home/a b/it's $HOME/bin")).match(
      / VERSION=v5\.0\.0-rc\.2 BIN_DIR='\/home\/a b\/it'\\''s \$HOME\/bin' bash$/u,
    );
  });

  it('keeps the self-update for a signed final release, an unknown target, and every other method', () => {
    should(planUpdate(standalone, { ...context, target: '5.0.0' }).kind).equal('self');
    should(planUpdate(standalone, context).kind).equal('self');
    should(planUpdate({ kind: 'nix-profile', element: 'ferretry' }, { ...context, target: '5.0.0-rc.2' }).kind).equal(
      'self',
    );
  });
});

describe('the held 5.x channel', () => {
  const list = (...items: { tag: string; prerelease?: boolean; draft?: boolean }[]) =>
    items.map(({ tag, prerelease = false, draft = false }) => ({
      tag_name: tag,
      html_url: `https://github.com/kirinnee/ferretry/releases/tag/${tag}`,
      prerelease,
      draft,
    }));

  it('recognises the 5.x Homebrew cask and names it in full', () => {
    should(classifyInstallMethod(facts({ resolvedPath: '/opt/homebrew/Caskroom/ferretry@5/5.0.0/fyd' }))).deepEqual({
      kind: 'homebrew',
      cask: 'kirinnee/ferretry/ferretry@5',
    });
    should(classifyInstallMethod(facts({ resolvedPath: '/opt/homebrew/Caskroom/ferretry@50/5.0.0/fyd' })).kind).equal(
      'standalone',
    );
  });

  it('upgrades a ferretry@5 machine with its own cask', () => {
    const plan = planUpdate(
      { kind: 'homebrew', cask: 'kirinnee/ferretry/ferretry@5' },
      { product: 'ferretry', clientName: 'fy' },
    );
    should(plan.kind === 'self' && plan.steps[0]?.command).equal('brew upgrade --cask kirinnee/ferretry/ferretry@5');
  });

  it('offers 5.0.1 to 5.0.0 when GitHub latest is 4.297.4, and never 4.x', () => {
    const held = list({ tag: 'v5.0.1' }, { tag: 'v5.0.0' }, { tag: 'v4.297.4' });
    should(parseGitHubStableReleases(held, '5.0.0').own?.version).equal('5.0.1');
  });

  it('never offers a pre-release or a draft to a stable build', () => {
    const only = list({ tag: 'v5.1.0-rc.1', prerelease: true }, { tag: 'v5.0.2', draft: true }, { tag: 'v5.0.0' });
    should(parseGitHubStableReleases(only, '5.0.0').own?.version).equal('5.0.0');
  });

  it('tells of 6.0.0 without offering it', () => {
    const six = list({ tag: 'v6.0.0' }, { tag: 'v5.0.0' });
    const found = parseGitHubStableReleases(six, '5.0.0');
    should(found.newerMajor?.version).equal('6.0.0');
    should(found.own?.version).equal('5.0.0');
    should(isUpdateAvailable('5.0.0', found.newerMajor)).equal(false);
  });

  it('finds nothing of this major when the list holds only others', () => {
    const others = list({ tag: 'v4.297.4' }, { tag: 'v4.297.3' });
    const found = parseGitHubStableReleases(others, '5.0.0');
    should(found.own).be.undefined();
    should(found.published).equal(true);
  });

  it('reads stable from the tag itself: no pre-release part, a v, and a draft or a flagged pre-release never counts', () => {
    const odd = [
      { ...list({ tag: 'v5.1.0-rc.1' })[0], prerelease: false },
      ...list({ tag: '5.9.0' }, { tag: 'v5.0.3', prerelease: true }, { tag: 'v5.0.4', draft: true }),
      ...list({ tag: 'v5.0.1' }),
    ];
    should(parseGitHubStableReleases(odd, '5.0.0').own?.version).equal('5.0.1');
  });

  it('says whether the list held any published release at all, so garbage and drafts keep the old sentence', () => {
    should(parseGitHubStableReleases([], '5.0.0').published).equal(false);
    should(parseGitHubStableReleases(list({ tag: 'v5.0.0', draft: true }), '5.0.0').published).equal(false);
    should(parseGitHubStableReleases('nope', '5.0.0').published).equal(false);
  });

  it('gives a package install the package file of exactly that release, before and after the switch', () => {
    const apt = planUpdate(
      { kind: 'system-package', manager: 'apt' },
      { product: 'ferretry', clientName: 'fy', target: '5.0.1' },
    );
    const dnf = planUpdate(
      { kind: 'system-package', manager: 'dnf' },
      { product: 'ferretry', clientName: 'fy', target: '5.0.1' },
    );
    const text = (plan: ReturnType<typeof planUpdate>) => ('steps' in plan ? plan.steps.map(step => step.command) : []);
    should(text(apt).slice(0, 2)).deepEqual([
      "curl -fsSLO https://github.com/kirinnee/ferretry/releases/download/v5.0.1/fy_5.0.1_linux_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').deb",
      "sudo apt-get install ./fy_5.0.1_linux_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').deb",
    ]);
    should(text(dnf)[1]).match(/^sudo dnf install \.\/fy_5\.0\.1_linux_.*\.rpm$/u);
    should(
      text(planUpdate({ kind: 'system-package', manager: 'apt' }, { product: 'ferretry', clientName: 'fy' }))[0],
    ).match(/--only-upgrade/u);
  });
});
