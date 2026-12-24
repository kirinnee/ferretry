import { decodeJson } from '../../../../core/kernel/host/state/format.ts';
import { describe, it } from 'bun:test';
import { UPDATES_REPORT } from '@ferretry/plugin-updates/contract';
import should from 'should';
import { dirname } from 'node:path';
import { CommandPackageManagers } from '../../../src/adapters/update/package-managers.ts';
import {
  branchOf,
  branchSource,
  lockedRevision,
  repositoryUrl,
  revisionReference,
} from '../../../src/lib/update/branch-follow.ts';
import type { IDaemonPrompt } from '../../../src/lib/update/machine.ts';
import type { IProgress } from '../../../src/lib/update/progress.ts';
import type { IPackageManagerPort, NixBranchFollow } from '../../../src/lib/update/ports.ts';
import { NixProfileSwitch } from '../../../src/lib/update/profile-switch.ts';
import { type DaemonUpdateOptions, DaemonUpdater } from '../../../src/lib/update/updater.ts';
import {
  FakeFacts,
  FakeHost,
  FakeLatest,
  FakeLifecycle,
  FakePackages,
  FakeReports,
  FakeStandalone,
  FakeUpdateView,
  PROFILE_DAEMON,
  USER_HOME,
} from './fixtures.ts';
import { CapturedOutput, RecordingProgress, SteppingClock } from './support.ts';

const REPOSITORY = 'github:kirinnee/ferretry';
const BRANCH = `${REPOSITORY}/rebuild%2Fpreview`;
/** The profile link `~/.nix-profile` points at: found once, then given to every profile call. */
const LINK = `${USER_HOME}/.local/state/nix/profiles/profile`;
/** Another profile (the legacy `~/.nix-profile`) that holds a namesake entry. */
const LEGACY = `${USER_HOME}/.nix/profiles/profile`;
const GIT_REPOSITORY = 'git+https://github.com/kirinnee/ferretry';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const ATTRIBUTE = 'packages.x86_64-linux.v5';
/** What the build of each revision says about its commit time; the held revision is the one that serves first. */
const OLD_TIME = 1_000;
const NEW_TIME = 2_000;
/** Three store programs: what the profile held, what the daemon runs, and one more. */
const P0 = '/nix/store/00000000000000000000000000000000-ferretry-5.0.0';
const P1 = '/nix/store/11111111111111111111111111111111-ferretry-5.0.0';
const P2 = '/nix/store/22222222222222222222222222222222-ferretry-5.0.0';

/** The two ways the profile element's own source may name our repository, with the lock nix writes for each. */
const FORMS = [
  {
    name: 'github:',
    kind: 'github' as const,
    base: REPOSITORY,
    source: BRANCH,
    lock: (rev: string) => `${REPOSITORY}/${rev}?narHash=sha256-${rev.slice(0, 4)}`,
  },
  {
    name: 'git+https:',
    kind: 'git' as const,
    base: GIT_REPOSITORY,
    source: `${GIT_REPOSITORY}?ref=rebuild/preview`,
    lock: (rev: string) => `${GIT_REPOSITORY}?ref=rebuild/preview&rev=${rev}`,
  },
];
type Form = (typeof FORMS)[number];

class ScriptedPrompt implements IDaemonPrompt {
  readonly asked: string[] = [];
  constructor(private readonly answers: string[] = []) {}
  ask(message: string): Promise<string> {
    this.asked.push(message);
    return Promise.resolve(this.answers.shift() ?? 'n');
  }
}

const following = (held = OLD, form: Form = FORMS[0] as Form): NixBranchFollow => ({
  kind: form.kind,
  base: form.base,
  source: form.source,
  ref: 'rebuild/preview',
  held,
  profile: { attribute: ATTRIBUTE, priority: 5 },
  link: LINK,
  launched: [],
});

/**
 * A fake nix, git and profile for ONE element that follows a branch: it lists, answers `git ls-remote`, builds, reads
 * the commit time, upgrades, rolls back and shows the profile's generation through its links. Every command is written
 * down, so a test can say what ran and in which order.
 */
/** What a real #v5 machine has: the entry holds the OUTER bundle, the running program is the INNER package. */
const bundleOf = (rev: string): string => `/nix/store/${rev.slice(0, 8)}-ferretry-v5`;
const programOfRev = (rev: string): string => `/nix/store/${rev.slice(0, 8)}-fyd-v5`;

function fakeNix(host: FakeHost, versions: Record<string, string>, form: Form = FORMS[0] as Form) {
  const ran: string[] = [];
  const element = {
    originalUrl: form.source,
    url: form.lock(OLD),
    attrPath: ATTRIBUTE,
    priority: 5 as number,
    /** The store package this element holds: the daemon's program. */
    storePaths: [bundleOf(OLD)],
  };
  /** Another element of the same profile: a foreign operation changes it. */
  const other = {
    originalUrl: 'github:someone/else',
    url: 'github:someone/else/1',
    attrPath: 'packages.x.y',
    priority: 5,
  };
  const times: Record<string, number> = { [OLD]: OLD_TIME, [NEW]: NEW_TIME, [OTHER]: 3_000 };
  const state = {
    /** Where the branch points on the remote. */
    head: OLD,
    /** `git ls-remote --heads` answers nothing: the name is not a branch (a tag, say). */
    notBranch: false,
    gitFails: false,
    /** Where `nix profile upgrade` lands the element; `undefined` follows the head. */
    landsAt: undefined as string | undefined,
    generation: 7,
    /** The highest generation that exists: Nix numbers a new one after it, not after the present one. */
    highest: 7,
    history: new Map<number, typeof element>(),
    listFails: false,
    noUrl: false,
    linksFail: false,
    buildFails: false,
    rollbackFails: false,
    /** A second operation on the profile that lands right after we looked at the result of ours. */
    concurrent: false,
    pendingConcurrent: false,
    /** A foreign operation that lands right after our upgrade, BEFORE our second read: it changes another element. */
    foreign: false,
    /** `~/.nix-profile` is absent (an XDG-only install). */
    noLegacyLink: false,
    /** `~/.nix-profile` points at another profile that holds a namesake entry with another store package. */
    legacy: false,
  };
  const versionOf = (rev: string): string => versions[rev] ?? '5.0.0';
  const namesake = { ...element, url: form.lock(OLD), storePaths: ['/nix/store/zzzzzzzz-other-ferretry'] };
  const managers = new CommandPackageManagers(
    argv => {
      const nix = argv[0] === 'nix';
      const command = (nix ? argv.slice(3) : argv).join(' ').replace(' --log-format internal-json -v', '');
      ran.push(command);
      const ok = (stdout: string) => Promise.resolve({ code: 0, stdout, stderr: '' });
      const no = (stderr: string) => Promise.resolve({ code: 1, stdout: '', stderr });
      if (command.startsWith('env GIT_TERMINAL_PROMPT=0 git ls-remote --heads ')) {
        if (state.gitFails) return no('fatal: unable to access');
        return ok(state.notBranch ? '' : `${state.head}\trefs/heads/rebuild/preview\n`);
      }
      if (argv[0] === 'readlink') {
        if (state.linksFail) return no('');
        if (command === `readlink ${USER_HOME}/.nix-profile`) {
          if (state.noLegacyLink) return no('');
          return ok(`${state.legacy ? LEGACY : LINK}\n`);
        }
        if (command === `readlink ${LEGACY}`) return ok('profile-3-link\n');
        if (command === `readlink ${USER_HOME}/.local/state/nix/profiles/profile`)
          return ok(`profile-${String(state.generation)}-link\n`);
        return no('');
      }
      if (command === `ls -1 ${dirname(LINK)}`)
        return ok(`profile\nprofile-${String(state.generation)}-link\nprofile-${String(state.highest)}-link\n`);
      if (command === `profile list --json --profile ${LEGACY}`)
        return ok(JSON.stringify({ elements: { ferretry: namesake }, version: 3 }));
      if (command === 'profile list --json' || command === `profile list --json --profile ${LINK}`) {
        if (state.listFails) return no('boom');
        if (state.pendingConcurrent) {
          state.pendingConcurrent = false;
          state.highest += 1;
          state.generation = state.highest;
        }
        const { url, ...rest } = element;
        return ok(JSON.stringify({ elements: { ferretry: state.noUrl ? rest : { ...rest, url }, other }, version: 3 }));
      }
      if (command.startsWith('flake metadata --json ')) {
        const rev = /(?:ferretry\/|rev=)([a-f0-9]{40})/u.exec(command)?.[1] ?? '';
        return ok(JSON.stringify({ locked: { lastModified: times[rev] ?? 0 } }));
      }
      if (command.startsWith('build --no-link --print-out-paths ')) {
        const rev = /(?:ferretry\/|rev=)([a-f0-9]{40})/u.exec(command)?.[1] ?? '';
        if (state.buildFails) return no('error: build of derivation failed');
        host.versions.set(`${bundleOf(rev)}/bin/fyd`, versionOf(rev));
        host.programs.set(`${bundleOf(rev)}/bin/fyd`, programOfRev(rev));
        return ok(`${bundleOf(rev)}\n`);
      }
      if (command === `profile upgrade --profile ${LINK} --refresh ferretry`) {
        const rev = state.landsAt ?? state.head;
        if (rev !== lockedRevision(element.url, form)) {
          state.history.set(state.generation, { ...element });
          state.highest += 1;
          state.generation = state.highest;
          element.url = form.lock(rev);
          element.storePaths = [bundleOf(rev)];
          host.versions.set(PROFILE_DAEMON, versionOf(rev));
          host.installedBuild = times[rev];
          host.installedProgram = programOfRev(rev);
          // What the launched path leads through follows the profile: the next update reads the new chain.
          host.launched = [programOfRev(rev), bundleOf(rev)];
          state.pendingConcurrent = state.concurrent;
        }
        if (state.foreign) {
          // A foreign operation lands BEFORE our second read: its own generation and a change to another element.
          state.highest += 1;
          state.generation = state.highest;
          other.url = 'github:someone/else/2';
        }
        return ok('');
      }
      const back = new RegExp(`^profile rollback --profile ${LINK} --to (\\d+)$`, 'u').exec(command);
      if (back !== null) {
        if (state.rollbackFails) return no('error: cannot switch generation');
        const target = Number(back[1]);
        const saved = state.history.get(target);
        if (saved !== undefined) {
          Object.assign(element, saved);
          host.versions.set(PROFILE_DAEMON, versionOf(lockedRevision(element.url, form) ?? OLD));
          host.installedBuild = times[lockedRevision(element.url, form) ?? OLD];
          host.installedProgram = programOfRev(lockedRevision(element.url, form) ?? OLD);
          host.launched = [host.installedProgram, bundleOf(lockedRevision(element.url, form) ?? OLD)];
        }
        state.generation = target;
        return ok('');
      }
      return no(`unexpected ${command}`);
    },
    { homeDirectory: USER_HOME },
  );
  return { ran, state, element, managers };
}

function harness(
  options: {
    running?: boolean;
    version?: string;
    interactive?: boolean;
    answers?: string[];
    midTurn?: (number | undefined)[];
    latest?: FakeLatest;
    managers?: (host: FakeHost) => IPackageManagerPort;
    progress?: IProgress;
  } = {},
) {
  const daemonPath = PROFILE_DAEMON;
  const host = new FakeHost(daemonPath, options.version ?? '5.0.0', options.running ?? true);
  host.runningBuild = OLD_TIME;
  host.installedBuild = OLD_TIME;
  const packages = new FakePackages(host, daemonPath);
  packages.followed = following();
  packages.upgradeTo = '5.0.1';
  const lifecycle = new FakeLifecycle(host, daemonPath);
  const out = new CapturedOutput();
  const prompt = new ScriptedPrompt(options.answers);
  const reports = new FakeReports();
  const facts = new FakeFacts('nix-profile');
  const latest = options.latest ?? new FakeLatest();
  const clock = new SteppingClock(1_000);
  const interactive = () => options.interactive ?? false;
  const manager = options.managers?.(host) ?? packages;
  const updater = new DaemonUpdater({
    home: USER_HOME,
    lifecycleForHome: () => lifecycle,
    facts,
    latest,
    packages: manager,
    standalone: new FakeStandalone(host, daemonPath),
    lifecycle,
    updateView: new FakeUpdateView(options.midTurn ?? [0]),
    switcher: new NixProfileSwitch({
      facts,
      packages: manager,
      lifecycle,
      out,
      prompt,
      interactive,
      product: 'ferretry',
      clientName: 'fy',
      daemonName: 'fyd',
      homeDirectory: USER_HOME,
    }),
    reports,
    out,
    prompt,
    interactive,
    clock,
    product: 'ferretry',
    clientName: 'fy',
    daemonName: 'fyd',
    healthTimeoutMs: 5_000,
    pollMs: 500,
    ...(options.progress === undefined ? {} : { progress: options.progress }),
  });
  const run = (flags: DaemonUpdateOptions = { yes: true, report: '/r.json' }) => updater.update(flags);
  const report = () => {
    const decoded = decodeJson(UPDATES_REPORT, 'report', reports.written.get('/r.json') ?? 'null');
    if (!decoded.ok) throw new Error(decoded.error.sentence);
    return decoded.value;
  };
  return { host, packages, lifecycle, out, prompt, latest, clock, run, report };
}

const YES: DaemonUpdateOptions = { yes: true, report: '/r.json' };

describe('which sources FOLLOW A BRANCH', () => {
  it('names the branch only for a plain branch of this repository', () => {
    should(branchOf(BRANCH, REPOSITORY)).equal('rebuild/preview');
    should(branchOf(`${REPOSITORY}/main`, REPOSITORY)).equal('main');
    should(branchOf(`${REPOSITORY}/v5`, REPOSITORY)).equal('v5');
  });

  it('leaves a bare source, a revision pin, a tag, a fork and a query to their own rules', () => {
    for (const source of [
      REPOSITORY,
      `${REPOSITORY}/${OLD}`,
      `${REPOSITORY}/v5.0.0`,
      `${REPOSITORY}/v4.291.10`,
      'github:someone-else/ferretry/main',
      `${REPOSITORY}-fork/main`,
      `${REPOSITORY}/main?dir=sub`,
      `${REPOSITORY}/../main`,
      `${REPOSITORY}/main#v5`,
    ])
      should(branchOf(source, REPOSITORY)).equal(undefined);
  });

  it('decodes the slash Nix stores as %2F, in both forms, and keeps refusing what only looks like a branch', () => {
    should(branchOf(`${REPOSITORY}/rebuild%2Fpreview`, REPOSITORY)).equal('rebuild/preview');
    should(branchOf(`${REPOSITORY}/rebuild/preview`, REPOSITORY)).equal('rebuild/preview');
    should(branchOf(`${GIT_REPOSITORY}?ref=rebuild%2Fpreview`, REPOSITORY)).equal('rebuild/preview');
    should(branchOf(`${GIT_REPOSITORY}?ref=refs%2Fheads%2Frebuild%2Fpreview`, REPOSITORY)).equal('rebuild/preview');
    for (const source of [
      `${REPOSITORY}/%E0%A4%A`,
      `${REPOSITORY}/v5.0.0`,
      `${REPOSITORY}/main%3Fdir%3Dsub`,
      `${GIT_REPOSITORY}?ref=refs%2Ftags%2Fv5.0.0`,
      `${GIT_REPOSITORY}?ref=%2E%2E%2Fmain`,
    ])
      should(branchOf(source, REPOSITORY)).equal(undefined);
  });

  it('reads the strings a real machine wrote (nix 2.36.1, `nix profile list --json`, element #v5 of one commit)', () => {
    const rev = '116ff831e1b09837db8700392d8aa48e67a53872';
    const github = {
      originalUrl: 'github:kirinnee/ferretry/rebuild%2Fpreview',
      url: `github:kirinnee/ferretry/${rev}?narHash=sha256-qzltpirX%2BYchsizADE6U4ErOeAcxhdaK4SZkEF10Ndo%3D`,
    };
    const git = {
      originalUrl: 'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview',
      url: `git+https://github.com/kirinnee/ferretry?ref=rebuild/preview&rev=${rev}`,
    };
    for (const [entry, kind, base] of [
      [github, 'github', REPOSITORY],
      [git, 'git', GIT_REPOSITORY],
    ] as const) {
      const branch = branchSource(entry.originalUrl, REPOSITORY);
      should(branch).deepEqual({ kind, base, ref: 'rebuild/preview' });
      if (branch === undefined) throw new Error('not a branch');
      should(lockedRevision(entry.url, branch)).equal(rev);
    }
  });

  it('reads the git+https form, with the slash in the branch, and refs/heads/ written out', () => {
    const git = (ref: string) => `${GIT_REPOSITORY}?ref=${ref}`;
    should(branchSource(git('rebuild/preview'), REPOSITORY)).deepEqual({
      kind: 'git',
      base: GIT_REPOSITORY,
      ref: 'rebuild/preview',
    });
    should(branchOf(git('refs/heads/rebuild/preview'), REPOSITORY)).equal('rebuild/preview');
    should(branchOf(`${GIT_REPOSITORY}.git?ref=main`, REPOSITORY)).equal('main');
    for (const source of [
      GIT_REPOSITORY,
      git(OLD),
      git('v5.0.0'),
      git('refs/tags/v5.0.0'),
      git('main&dir=sub'),
      `${GIT_REPOSITORY}?rev=${OLD}`,
      `${GIT_REPOSITORY}?ref=main&rev=${OLD}`,
      'git+https://github.com/someone-else/ferretry?ref=main',
      'git+ssh://github.com/kirinnee/ferretry?ref=main',
    ])
      should(branchOf(source, REPOSITORY)).equal(undefined);
  });

  it('names an immutable reference and an https address for each form, and reads the lock of each form', () => {
    const github = { kind: 'github', base: REPOSITORY, ref: 'rebuild/preview' } as const;
    const git = { kind: 'git', base: GIT_REPOSITORY, ref: 'rebuild/preview' } as const;
    should(revisionReference(github, NEW)).equal(`${REPOSITORY}/${NEW}`);
    should(revisionReference(git, NEW)).equal(`${GIT_REPOSITORY}?ref=rebuild/preview&rev=${NEW}`);
    should(repositoryUrl(github)).equal('https://github.com/kirinnee/ferretry');
    should(repositoryUrl(git)).equal('https://github.com/kirinnee/ferretry');
    should(repositoryUrl({ kind: 'git', base: `${GIT_REPOSITORY}.git` })).equal('https://github.com/kirinnee/ferretry');
    should(lockedRevision(`${REPOSITORY}/${OLD}?narHash=sha256-x`, github)).equal(OLD);
    should(lockedRevision(`${REPOSITORY}/main`, github)).equal(undefined);
    should(lockedRevision(undefined, github)).equal(undefined);
    should(lockedRevision(`github:other/ferretry/${OLD}`, github)).equal(undefined);
    should(lockedRevision(`${GIT_REPOSITORY}?ref=refs/heads/rebuild/preview&rev=${OLD}`, git)).equal(OLD);
    should(lockedRevision(`${GIT_REPOSITORY}?rev=${OLD}&ref=main`, git)).equal(OLD);
    should(lockedRevision(`${GIT_REPOSITORY}?ref=main`, git)).equal(undefined);
    should(lockedRevision(`git+https://github.com/other/ferretry?rev=${OLD}`, git)).equal(undefined);
    should(lockedRevision(`${REPOSITORY}/${OLD}`, git)).equal(undefined);
  });
});

describe('DaemonUpdater — a branch, same head: is the right daemon serving? (D)', () => {
  const same = (options: Parameters<typeof harness>[0] = {}) => {
    const h = harness(options);
    h.packages.branchHead = OLD;
    h.packages.commitTime = OLD_TIME;
    return h;
  };

  it('says up to date, with the short commit, when the head is held and that build serves, and changes nothing (rule 1)', async () => {
    const h = same();
    await h.run();
    should(h.report()).match({
      outcome: 'succeeded',
      message: 'fyd 5.0.0 is up to date with rebuild/preview (aaaaaaa)',
    });
    should(h.host.trail).deepEqual([]);
    should(h.packages.asked).deepEqual(['followed', 'head', 'time']);
    should(h.latest.calls + h.latest.tagCalls).equal(0);
    should(h.prompt.asked).deepEqual([]);
  });

  it('restarts a daemon that serves ANOTHER build than the entry holds, and proves the new process and build', async () => {
    const h = same();
    h.host.runningBuild = 900;
    const before = h.host.pid;
    await h.run();
    should(h.report().outcome).equal('succeeded');
    should(h.report().message).containEql('restarted: it ran another build than rebuild/preview aaaaaaa');
    should(h.host.trail).deepEqual(['restart']);
    should(h.host.pid).not.equal(before);
    should(h.host.runningBuild).equal(OLD_TIME);
  });

  it('asks first, like any restart: no --yes off a terminal refuses, and nothing restarts', async () => {
    const h = same();
    h.host.runningBuild = 900;
    await h.run({ report: '/r.json' });
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('Pass --yes to confirm off a terminal');
    should(h.host.trail).deepEqual([]);
  });

  it('fails, saying so, when the restart leaves the old process serving', async () => {
    const h = same();
    h.host.runningBuild = 900;
    h.host.restartKeepsProcess = true;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('was restarted, but it does not serve rebuild/preview aaaaaaa');
  });

  it('fails when a new process still reports another build (the build is proved, not only the pid)', async () => {
    const h = same();
    h.host.runningBuild = 900;
    h.host.installedBuild = 900;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('a new process running that program or build');
  });

  it('names fy daemon restart in one sentence when it cannot tell which build serves', async () => {
    const quiet = same();
    quiet.host.runningBuild = undefined;
    await quiet.run();
    should(quiet.report().outcome).equal('failed');
    should(quiet.report().message).containEql('could not be proved');
    should(quiet.report().message).containEql('the running daemon does not say which build it is');
    should(quiet.report().message).containEql('run fy daemon restart');
    should(quiet.host.trail).deepEqual([]);
    const unreadable = same();
    unreadable.packages.commitTime = undefined;
    await unreadable.run();
    should(unreadable.report().outcome).equal('failed');
    should(unreadable.report().message).containEql('the commit time of aaaaaaa cannot either');
    should(unreadable.report().message).containEql('run fy daemon restart');
    should(unreadable.host.trail).deepEqual([]);
  });

  it('IDENTITY IS THE PROGRAM: the same commit time and another program restarts, and the new program is proved', async () => {
    const h = same();
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.host.runningProgram = P1;
    const before = h.host.pid;
    await h.run();
    should(h.report().outcome).equal('succeeded');
    should(h.report().message).containEql('restarted');
    should(h.host.trail).deepEqual(['restart']);
    should(h.host.pid).not.equal(before);
    should(h.host.runningProgram).equal(P0);
  });

  it('is not a success when the serving program cannot be read where programs can be read: it names fy daemon restart', async () => {
    const h = same();
    h.host.installedProgram = P0;
    h.host.runningProgram = P0;
    h.host.readsPrograms = true;
    h.host.programUnreadable = true;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('could not be proved');
    should(h.report().message).containEql('fy daemon restart');
    should(h.host.trail).deepEqual([]);
  });

  it('says up to date when the serving program IS the installed one, and restarts nothing', async () => {
    const h = same();
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.host.runningProgram = P0;
    await h.run();
    should(h.report()).match({
      outcome: 'succeeded',
      message: 'fyd 5.0.0 is up to date with rebuild/preview (aaaaaaa)',
    });
    should(h.host.trail).deepEqual([]);
  });

  it('fails when the restart brings up yet another program than the installed one', async () => {
    const h = same();
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.host.runningProgram = P1;
    h.host.restartProgram = P2;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('does not serve rebuild/preview aaaaaaa');
  });

  it('refuses to restart into an installed OLDER major, even with --major (majors, before any restart)', async () => {
    for (const flags of [YES, { ...YES, major: true }]) {
      const h = same();
      h.host.runningBuild = 900;
      h.host.versions.set(PROFILE_DAEMON, '4.291.10');
      await h.run(flags);
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('an older major than the 5.0.0');
      should(h.host.trail).deepEqual([]);
      should(h.host.running).equal('5.0.0');
    }
  });

  it('leaves a stopped daemon alone', async () => {
    const h = same({ running: false });
    await h.run();
    should(h.report().message).equal('fyd 5.0.0 is up to date with rebuild/preview (aaaaaaa)');
    should(h.host.trail).deepEqual([]);
  });

  it('--check names no update when it is up to date, and calls a needed restart a restart', async () => {
    const current = same();
    await current.run({ check: true });
    should(current.out.text).containEql('up to date with rebuild/preview (aaaaaaa)');
    should(current.out.text).not.containEql('to update:');
    should(current.out.text).not.containEql('to restart:');
  });

  it('--check says that a restart is needed and changes nothing', async () => {
    const h = same();
    h.host.runningBuild = 900;
    await h.run({ check: true });
    should(h.out.text).containEql('up to date with rebuild/preview (aaaaaaa)');
    should(h.out.text).containEql('not the build your profile holds: fy update restarts it');
    should(h.out.text).containEql('to restart: fy update');
    should(h.out.text).not.containEql('to update:');
    should(h.host.trail).deepEqual([]);
  });
});

describe('DaemonUpdater — a branch, another head: build first, then move (B, C)', () => {
  it('tells each step once: one Preparing and one Switching for the one switch, none named after the version number', async () => {
    const progress = new RecordingProgress();
    const h = harness({ progress });
    h.packages.activities = [{ phase: 'preparing' }, { phase: 'downloading' }, { phase: 'switching' }];
    await h.run();
    should(h.report().outcome).equal('succeeded');
    should(progress.steps.filter(step => step === 'Switching the nix profile')).have.length(1);
    should(progress.steps.filter(step => step.startsWith('Preparing'))).deepEqual(['Preparing bbbbbbb']);
    should(progress.steps).not.containEql('Preparing 5.0.0');
  });

  it('builds the judged revision BEFORE the profile is touched, and reads the version of that build (rules 2, B)', async () => {
    const h = harness();
    await h.run();
    should(h.packages.asked).deepEqual(['followed', 'head', 'build:b', 'time']);
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart']);
    should(h.report()).match({ outcome: 'succeeded', from: '5.0.0', target: '5.0.1' });
  });

  it('changes nothing when the build fails, or its version cannot be read, or its commit time cannot (B)', async () => {
    const failing = harness();
    failing.packages.buildFailure = 'could not build rebuild/preview bbbbbbb: error; nothing was changed';
    await failing.run();
    should(failing.report().outcome).equal('failed');
    should(failing.report().message).containEql('could not build rebuild/preview bbbbbbb');
    should(failing.host.trail).deepEqual([]);
    const mute = harness();
    mute.packages.branchVersion = null;
    await mute.run();
    should(mute.report().message).containEql('could not read the version of the built fyd; nothing was changed');
    should(mute.host.trail).deepEqual([]);
    const timeless = harness();
    timeless.packages.commitTime = undefined;
    await timeless.run();
    should(timeless.report().message).containEql('could not read the commit time of bbbbbbb');
    should(timeless.host.trail).deepEqual([]);
  });

  it('updates to a revision that keeps the version number, and proves a NEW process of the judged build (rules 3, 4, D)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    const before = h.host.pid;
    await h.run();
    should(h.report()).match({ from: '5.0.0', target: '5.0.0', outcome: 'succeeded' });
    should(h.report().message).match(/^fyd updated rebuild\/preview aaaaaaa → bbbbbbb, version 5\.0\.0 in /u);
    should(h.host.pid).not.equal(before);
    should(h.host.runningBuild).equal(NEW_TIME);
  });

  it('is not fooled by an old daemon that reports the same version after the restart (rule 4)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    h.host.restartKeepsProcess = true;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.report().message).containEql('from a new process built at 2000');
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart', 'nix-rollback', 'restart']);
  });

  it('is not fooled by a NEW process that serves the old build either (D: the build is proved, not only the pid)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    // The restart brings up whatever the definition names; here it still names the old executable.
    h.packages.moveKeepsBuild = true;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.report().message).containEql('from a new process built at 2000');
  });

  it('after the way back, the old daemon must serve its own build again', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.runningBuild).equal(OLD_TIME);
    const wrong = harness();
    wrong.packages.branchVersion = '5.0.0';
    wrong.packages.upgradeTo = '5.0.0';
    wrong.host.restartFailures = 1;
    // The way back leaves the new executable named: the old daemon never comes back with its own build.
    wrong.packages.nixBranchRollback = () => Promise.resolve({ code: 0, stdout: '', stderr: '' });
    await wrong.run();
    should(wrong.report().outcome).equal('failed');
    should(wrong.report().message).containEql('is not serving');
  });

  it('rolls the profile back when the new daemon will not start (rule 5)', async () => {
    const h = harness();
    h.host.restartFailures = 1;
    await h.run();
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart', 'nix-rollback', 'restart']);
    should(h.report().outcome).equal('rolled-back');
    should(h.host.running).equal('5.0.0');
  });

  it('never says "nothing changed" when the move itself says what state the profile is in (C)', async () => {
    const h = harness();
    h.packages.moveFailure =
      'nix profile upgrade left ferretry at ccccccc; it could NOT be put back: run nix profile rollback --to 7 yourself';
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('could NOT be put back');
    should(h.report().message).not.containEql('nothing changed');
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry']);
  });

  it('refuses to move while another program than the profile holds still serves: restart first, nothing moves (identity)', async () => {
    const h = harness();
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.host.runningProgram = P1;
    h.packages.moveProgram = P2;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('run fy daemon restart first');
    should(h.host.trail).deepEqual([]);
    should(h.host.installedProgram).equal(P0);
  });

  it('proves the NEW program after a move, with the same version and commit time: a new process of the old program is not enough', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    h.packages.commitTime = OLD_TIME;
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.host.runningProgram = P0;
    h.packages.moveProgram = P1;
    // Every restart brings up the old program (the definition still names it).
    h.host.restartProgram = P0;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.runningProgram).equal(P0);
  });

  it('after the way back, the PROGRAM held before the move must serve, not whatever happened to run', async () => {
    const make = () => {
      const h = harness();
      h.packages.branchVersion = '5.0.0';
      h.packages.upgradeTo = '5.0.0';
      h.packages.commitTime = OLD_TIME;
      h.host.installedProgram = P0;
      h.host.readsPrograms = true;
      h.host.runningProgram = P0;
      h.packages.moveProgram = P1;
      h.host.restartFailures = 1;
      return h;
    };
    const good = make();
    await good.run();
    should(good.report().outcome).equal('rolled-back');
    should(good.host.runningProgram).equal(P0);
    const wrong = make();
    // The way back leaves the new program installed: the old daemon does not come back, whatever its build says.
    wrong.packages.nixBranchRollback = () => Promise.resolve({ code: 0, stdout: '', stderr: '' });
    await wrong.run();
    should(wrong.report().outcome).equal('failed');
    should(wrong.report().message).containEql('is not serving');
  });

  it('expects the program the BUILD gave: a profile that holds another program before the restart rolls back, nothing restarts into it', async () => {
    const h = harness();
    h.host.installedProgram = P0;
    h.host.runningProgram = P0;
    h.host.readsPrograms = true;
    h.packages.builtProgram = P1;
    // Another change to the profile lands after the build: the move ends up holding a program nobody built here.
    h.packages.moveProgram = P2;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.report().message).containEql('does not hold the program that was built');
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'nix-rollback', 'restart']);
    should(h.host.runningProgram).equal(P0);
  });

  it('checks the built program in the profile also when the daemon is stopped, and puts the profile back when it is another', async () => {
    const h = harness({ running: false });
    h.host.installedProgram = P0;
    h.host.readsPrograms = true;
    h.packages.builtProgram = P1;
    h.packages.moveProgram = P2;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.report().message).containEql('does not hold the program that was built');
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'nix-rollback']);
    should(h.host.installedProgram).equal(P0);
  });

  it('refuses before moving when the program of the built fyd cannot be resolved, where programs can be read', async () => {
    const h = harness();
    h.host.installedProgram = P0;
    h.host.runningProgram = P0;
    h.host.readsPrograms = true;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('could not resolve the program of the built fyd');
    should(h.host.trail).deepEqual([]);
  });

  it('is not proved when the serving program cannot be read after the restart, where programs can be read (no timestamp fallback)', async () => {
    const h = harness();
    h.host.installedProgram = P0;
    h.host.runningProgram = P0;
    h.host.readsPrograms = true;
    h.packages.moveProgram = P1;
    const original = h.packages.nixBranchUpgrade.bind(h.packages);
    h.packages.nixBranchUpgrade = (...args) => {
      h.host.programUnreadable = true;
      return original(...args);
    };
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('is not serving');
  });

  it('refuses to move when the serving program cannot be read before the move, where programs can be read', async () => {
    const h = harness();
    h.host.installedProgram = P0;
    h.host.runningProgram = P0;
    h.host.readsPrograms = true;
    h.host.programUnreadable = true;
    h.packages.moveProgram = P1;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('fy daemon restart');
    should(h.host.trail).deepEqual([]);
  });

  it('refuses a newer major as always, after building, and `--major` allows it (rule 2)', async () => {
    const refused = harness();
    refused.packages.branchVersion = '6.0.0';
    await refused.run();
    should(refused.report().outcome).equal('failed');
    should(refused.report().message).containEql('6.0.0 is the next major version');
    should(refused.host.trail).deepEqual([]);
    const allowed = harness();
    allowed.packages.branchVersion = '6.0.0';
    allowed.packages.upgradeTo = '6.0.0';
    await allowed.run({ ...YES, major: true });
    should(allowed.report().outcome).equal('succeeded');
  });

  it('refuses an OLDER major, even with `--major`: such a machine never lands on version 4 (rule 2)', async () => {
    for (const flags of [YES, { ...YES, major: true }]) {
      const h = harness();
      h.packages.branchVersion = '4.291.10';
      await h.run(flags);
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('an older major than the 5.0.0 you run');
      should(h.host.trail).deepEqual([]);
      should(h.host.running).equal('5.0.0');
    }
  });

  it('asks the same questions as any update (rule 3)', async () => {
    const off = harness();
    await off.run({ report: '/r.json' });
    should(off.report().message).containEql('Pass --yes to confirm off a terminal');
    should(off.host.trail).deepEqual([]);
    const asked = harness({ interactive: true, answers: ['y'] });
    await asked.run({ report: '/r.json' });
    should(asked.prompt.asked[0]).containEql('rebuild/preview bbbbbbb');
    should(asked.prompt.asked[0]).containEql('now at aaaaaaa');
    should(asked.report().outcome).equal('succeeded');
    const declined = harness({ interactive: true, answers: ['n'] });
    await declined.run({ report: '/r.json' });
    should(declined.report().message).equal('update cancelled; nothing changed');
    should(declined.host.trail).deepEqual([]);
  });

  it('waits for idle with --when-idle (rule 3)', async () => {
    const waits = harness({ midTurn: [2, 0] });
    await waits.run({ ...YES, whenIdle: true });
    should(waits.clock.slept.length).be.above(0);
    should(waits.report().outcome).equal('succeeded');
  });

  it('--check builds nothing and changes nothing, and names both revisions (rule 3)', async () => {
    const h = harness();
    await h.run({ check: true });
    should(h.out.text).containEql('update available: rebuild/preview moved aaaaaaa → bbbbbbb');
    should(h.packages.asked).deepEqual(['followed', 'head']);
    should(h.host.trail).deepEqual([]);
    const json = harness();
    await json.run({ check: true, json: true });
    const answer = JSON.parse(json.out.lines[0]?.replace(/^ok: /u, '') ?? 'null');
    should(answer).match({
      current: '5.0.0',
      latest: null,
      available: true,
      branch: { ref: 'rebuild/preview', held: OLD, newest: NEW },
    });
  });

  it('refuses before changing anything when the branch cannot be asked (A, E)', async () => {
    const lost = harness();
    lost.packages.branchHead = { failure: 'could not ask GitHub for the newest commit of rebuild/preview' };
    await lost.run();
    should(lost.report().outcome).equal('failed');
    should(lost.report().message).equal(
      'could not ask GitHub for the newest commit of rebuild/preview. Your daemon stays on 5.0.0.',
    );
    should(lost.host.trail).deepEqual([]);
    const unreadable = harness();
    unreadable.packages.followed = { failure: 'could not read the Nix profile source; refusing to update' };
    await unreadable.run();
    should(unreadable.report().outcome).equal('failed');
    should(unreadable.latest.calls + unreadable.latest.tagCalls).equal(0);
    should(unreadable.host.trail).deepEqual([]);
  });

  it('updates a stopped daemon without starting it', async () => {
    const h = harness({ running: false });
    await h.run();
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry']);
    should(h.report().message).match(
      /^fyd updated to rebuild\/preview bbbbbbb \(version 5\.0\.1\); it was not running/u,
    );
  });

  it('keeps today’s way for an install that follows no branch, and for `--to` (rule 6)', async () => {
    const release = { version: '5.0.1', url: 'https://example.com/v5.0.1' };
    const plain = harness({ latest: new FakeLatest({ kind: 'found', release }) });
    plain.packages.followed = undefined;
    await plain.run();
    should(plain.latest.calls).equal(1);
    should(plain.host.trail).deepEqual(['nix-upgrade:ferretry', 'restart']);
    should(plain.packages.asked).deepEqual(['followed']);
    const to = harness();
    await to.run({ ...YES, to: '5.0.0' });
    should(to.packages.asked).deepEqual([]);
    should(to.host.trail).deepEqual([]);
  });
});

for (const form of FORMS)
  describe(`DaemonUpdater — a branch (${form.name}), through the real nix, git and profile commands`, () => {
    const withNix = (
      versions: Record<string, string> = { [OLD]: '5.0.0', [NEW]: '5.0.0', [OTHER]: '5.0.1' },
      version = '5.0.0',
      running = true,
    ) => {
      let nix: ReturnType<typeof fakeNix> | undefined;
      const h = harness({
        version,
        running,
        managers: host => {
          nix = fakeNix(host, versions, form);
          return nix.managers;
        },
      });
      if (nix === undefined) throw new Error('no fake nix');
      // The daemon runs the program the profile holds, and this host can read it (Linux).
      h.host.installedProgram = programOfRev(OLD);
      h.host.runningProgram = programOfRev(OLD);
      // The launched path leads through the inner program AND the outer bundle the profile entry holds.
      h.host.launched = [programOfRev(OLD), bundleOf(OLD)];
      h.host.readsPrograms = true;
      return { h, nix };
    };
    const moves = (ran: string[]) => ran.filter(command => command.startsWith('profile upgrade'));

    it('learns the head with `git ls-remote --heads`, asks no refresh and no API (A)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      await h.run();
      should(nix.ran).containEql(
        'env GIT_TERMINAL_PROMPT=0 git ls-remote --heads https://github.com/kirinnee/ferretry refs/heads/rebuild/preview',
      );
      should(nix.ran.some(command => command.includes('--refresh --json'))).be.false();
      should(h.report().outcome).equal('succeeded');
    });

    it('refuses a name that is not a branch there, as the pin it is, and builds and moves nothing (A)', async () => {
      const { h, nix } = withNix();
      nix.state.notBranch = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('explicitly pinned or unsupported');
      should(nix.ran.some(command => command.startsWith('build'))).be.false();
      should(moves(nix.ran)).deepEqual([]);
    });

    it('refuses with one sentence when git gives no answer (A)', async () => {
      const { h, nix } = withNix();
      nix.state.gitFails = true;
      await h.run();
      should(h.report().message).containEql('could not ask GitHub for the newest commit of rebuild/preview');
      should(moves(nix.ran)).deepEqual([]);
    });

    it('builds the judged revision and attribute first, then moves; nothing moves when the build fails (B)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      await h.run();
      const build = nix.ran.findIndex(command => command.startsWith('build --no-link --print-out-paths '));
      const move = nix.ran.findIndex(command => command.startsWith('profile upgrade'));
      should(build).be.above(-1);
      should(build).be.below(move);
      should(nix.ran[build]).equal(
        `build --no-link --print-out-paths ${form.kind === 'github' ? `${REPOSITORY}/${NEW}` : `${GIT_REPOSITORY}?ref=rebuild/preview&rev=${NEW}`}#${ATTRIBUTE}`,
      );
      const failing = withNix();
      failing.nix.state.head = NEW;
      failing.nix.state.buildFails = true;
      await failing.h.run();
      should(failing.h.report().outcome).equal('failed');
      should(failing.h.report().message).containEql('could not build rebuild/preview bbbbbbb');
      should(moves(failing.nix.ran)).deepEqual([]);
      should(lockedRevision(failing.nix.element.url, form)).equal(OLD);
    });

    it('moves the element by one `nix profile upgrade --refresh`, keeping its branch and attribute, every time (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      await h.run();
      should(h.report()).match({ outcome: 'succeeded', from: '5.0.0', target: '5.0.0' });
      should(nix.element.originalUrl).equal(form.source);
      should(nix.element.attrPath).equal(ATTRIBUTE);
      should(lockedRevision(nix.element.url, form)).equal(NEW);
      should(nix.state.generation).equal(8);
      nix.state.head = OTHER;
      await h.run();
      should(h.report()).match({ outcome: 'succeeded', from: '5.0.0', target: '5.0.1' });
      should(lockedRevision(nix.element.url, form)).equal(OTHER);
      should(nix.element.originalUrl).equal(form.source);
      should(moves(nix.ran)).deepEqual([
        `profile upgrade --profile ${LINK} --refresh ferretry`,
        `profile upgrade --profile ${LINK} --refresh ferretry`,
      ]);
      should(nix.ran.some(command => /^profile (install|remove)/u.test(command))).be.false();
    });

    it('reads the commit time from the immutable reference, with no refresh (D)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      await h.run();
      const asked = nix.ran.filter(command => command.startsWith('flake metadata'));
      should(asked).have.length(1);
      should(asked[0]).containEql(NEW);
      should(asked[0]).not.containEql('--refresh');
    });

    for (const [name, change] of [
      ['its source', (e: { originalUrl: string }) => (e.originalUrl = 'github:someone-else/ferretry/main')],
      ['its attribute', (e: { attrPath: string }) => (e.attrPath = 'packages.x86_64-linux.other')],
      ['its priority', (e: { priority: number }) => (e.priority = 9)],
      ['the revision it holds', (e: { url: string }) => (e.url = form.lock(OTHER))],
    ] as const)
      it(`refuses, and moves nothing, when ${name} changed while the update waited (C)`, async () => {
        const { h, nix } = withNix();
        nix.state.head = NEW;
        // The change lands after the build and before the move: the question is asked between them.
        const original = nix.managers.nixBranchUpgrade.bind(nix.managers);
        nix.managers.nixBranchUpgrade = (element, target, observer) => {
          (change as (e: typeof nix.element) => void)(nix.element);
          return original(element, target, observer);
        };
        await h.run();
        should(h.report().outcome).equal('failed');
        should(h.report().message).containEql('is not the one that was judged any more');
        should(moves(nix.ran)).deepEqual([]);
      });

    it('puts the profile back to THE remembered generation when the entry holds another revision (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.landsAt = OTHER;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('not the judged bbbbbbb of rebuild/preview');
      should(h.report().message).containEql('the profile was put back to generation 7');
      should(nix.ran).containEql(`profile rollback --profile ${LINK} --to 7`);
      should(nix.state.generation).equal(7);
      should(lockedRevision(nix.element.url, form)).equal(OLD);
      should(h.host.trail).deepEqual([]);
    });

    it('tells, and does not roll back, when another operation made the profile move on (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.landsAt = OTHER;
      nix.state.concurrent = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('it was not rolled back');
      should(nix.ran.some(command => command.startsWith('profile rollback'))).be.false();
    });

    it('does not say "nothing changed" when the way back fails (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.landsAt = OTHER;
      nix.state.rollbackFails = true;
      await h.run();
      should(h.report().message).containEql('could NOT be put back');
      should(h.report().message).containEql(`nix profile rollback --profile ${LINK} --to 7`);
      should(h.report().message).not.containEql('nothing changed');
    });

    it('rolls back nothing when the upgrade moved nothing: no generation was made (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.landsAt = OLD;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('did not move ferretry');
      should(nix.ran.some(command => command.startsWith('profile rollback'))).be.false();
    });

    it('refuses BEFORE moving when the profile links cannot be read (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.linksFail = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('could not find the Nix profile link');
      should(moves(nix.ran)).deepEqual([]);
    });

    it('works on the shape of a real #v5 machine: the entry holds the OUTER bundle, the daemon runs the INNER package (bundle)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      should(nix.element.storePaths).deepEqual([bundleOf(OLD)]);
      should(h.host.installedProgram).equal(programOfRev(OLD));
      await h.run();
      should(h.report().outcome).equal('succeeded');
      should(nix.element.storePaths).deepEqual([bundleOf(NEW)]);
      should(h.host.runningProgram).equal(programOfRev(NEW));
      should(bundleOf(NEW)).not.equal(programOfRev(NEW));
    });

    it('the same for a stopped daemon: the program the profile holds is the one that was built (bundle)', async () => {
      const { h, nix } = withNix(undefined, '5.0.0', false);
      nix.state.head = NEW;
      await h.run();
      should(h.report().outcome).equal('succeeded');
      should(h.report().message).containEql('was not running');
      should(h.host.installedProgram).equal(programOfRev(NEW));
    });

    it('finds an install whose ~/.nix-profile link is absent: the XDG profile alone (profile)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.noLegacyLink = true;
      await h.run();
      should(h.report().outcome).equal('succeeded');
      should(lockedRevision(nix.element.url, form)).equal(NEW);
    });

    it('never touches a namesake entry of another profile: the entry that owns the daemon\u2019s program is the one (profile)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.legacy = true;
      await h.run();
      should(h.report().outcome).equal('succeeded');
      should(lockedRevision(nix.element.url, form)).equal(NEW);
      const touched = nix.ran.filter(command => command.includes(LEGACY));
      should(touched.every(command => /^(profile list --json|readlink )/u.test(command))).be.true();
      should(moves(nix.ran)).deepEqual([`profile upgrade --profile ${LINK} --refresh ferretry`]);
    });

    it('refuses when no profile holds an entry that owns the daemon\u2019s program (profile)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      h.host.launched = ['/nix/store/yyyyyyyy-elsewhere'];
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('owns the daemon');
      should(moves(nix.ran)).deepEqual([]);
      should(h.latest.calls + h.latest.tagCalls).equal(0);
    });

    it('never undoes an operation that is not this update\u2019s alone: a foreign change lands before our second read (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.foreign = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql("changes that are not this update's alone");
      should(h.report().message).containEql(`nix profile rollback --profile ${LINK} --to 7`);
      should(nix.ran.some(command => command.startsWith('profile rollback'))).be.false();
      should(h.host.trail).deepEqual([]);
    });

    it('never undoes a foreign operation when our own upgrade moved nothing either (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      nix.state.landsAt = OLD;
      nix.state.foreign = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(nix.ran.some(command => command.startsWith('profile rollback'))).be.false();
      should(h.report().message).containEql("not this update's alone");
    });

    it('gives the ONE profile link it found to every profile call: list, upgrade and rollback (profile)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      h.host.restartFailures = 1;
      await h.run();
      const calls = nix.ran.filter(command => /^profile (list|upgrade|rollback)/u.test(command));
      should(calls.length).be.above(2);
      for (const call of calls) should(call).containEql(`--profile ${LINK}`);
      should(nix.ran.filter(command => command === `readlink ${USER_HOME}/.nix-profile`).length).equal(1);
    });

    it('takes the generation that stands there after the move, not the one before plus one: 8 back to 7, then 9 (generation)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('rolled-back');
      should(nix.state.generation).equal(7);
      should(nix.state.highest).equal(8);
      await h.run();
      should(h.report().outcome).equal('succeeded');
      should(nix.state.generation).equal(9);
      should(lockedRevision(nix.element.url, form)).equal(NEW);
      // …and the way back from THAT move goes to the remembered 7 while 9 is the present one.
      const again = withNix();
      again.nix.state.head = NEW;
      again.h.host.restartFailures = 1;
      await again.h.run();
      again.h.host.restartFailures = 1;
      await again.h.run();
      should(again.nix.ran.filter(command => command.endsWith('--to 7')).length).equal(2);
      should(again.nix.state.generation).equal(7);
    });

    it('goes back by number later too, but only while the profile is the generation this update made (C)', async () => {
      const { h, nix } = withNix();
      nix.state.head = NEW;
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('rolled-back');
      should(nix.ran).containEql(`profile rollback --profile ${LINK} --to 7`);
      const late = withNix();
      late.nix.state.head = NEW;
      late.h.host.restartFailures = 1;
      const original = late.nix.managers.nixBranchRollback.bind(late.nix.managers);
      late.nix.managers.nixBranchRollback = generation => {
        late.nix.state.generation += 1;
        return original(generation);
      };
      await late.h.run();
      should(late.h.report().outcome).equal('failed');
      should(late.h.report().message).containEql('it was not rolled back');
      should(late.nix.ran.some(command => command.startsWith('profile rollback'))).be.false();
    });

    it('refuses an entry that cannot be read, and never falls through to the release list (E)', async () => {
      const { h, nix } = withNix();
      nix.state.listFails = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('refusing to update');
      should(h.latest.calls + h.latest.tagCalls).equal(0);
      should(nix.ran.some(command => command.startsWith('build') || command.startsWith('profile upgrade'))).be.false();
    });

    it('refuses an entry whose lock it cannot read (C, E)', async () => {
      const { h, nix } = withNix();
      nix.state.noUrl = true;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('could not read the revision this Nix profile element holds');
      should(moves(nix.ran)).deepEqual([]);
    });

    for (const [name, source] of [
      ['a version tag', form.kind === 'github' ? `${REPOSITORY}/v5.0.0` : `${GIT_REPOSITORY}?ref=v5.0.0`],
      ['a fork', 'github:someone-else/ferretry/main'],
      [
        'a source with a query',
        form.kind === 'github' ? `${REPOSITORY}/main?dir=sub` : `${GIT_REPOSITORY}?ref=main&dir=sub`,
      ],
    ] as const) {
      it(`keeps refusing ${name} (rule 6)`, async () => {
        const { h, nix } = withNix({}, '1.2.3');
        nix.element.originalUrl = source;
        await h.run();
        should(h.report().outcome).equal('failed');
        should(h.report().message).containEql('explicitly pinned or unsupported');
        should(moves(nix.ran)).deepEqual([]);
        should(h.host.trail).deepEqual([]);
      });
    }
  });
