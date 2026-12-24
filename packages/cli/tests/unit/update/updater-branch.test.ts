import { decodeJson } from '../../../../core/kernel/host/state/format.ts';
import { describe, it } from 'bun:test';
import { UPDATES_REPORT } from '@ferretry/plugin-updates/contract';
import should from 'should';
import { CommandPackageManagers } from '../../../src/adapters/update/package-managers.ts';
import { branchOf, lockedRevision } from '../../../src/lib/update/branch-follow.ts';
import type { IDaemonPrompt } from '../../../src/lib/update/machine.ts';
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
import { CapturedOutput, SteppingClock } from './support.ts';

const REPOSITORY = 'github:kirinnee/ferretry';
const BRANCH = `${REPOSITORY}/rebuild/preview`;
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const ATTRIBUTE = 'packages.x86_64-linux.v5';

class ScriptedPrompt implements IDaemonPrompt {
  readonly asked: string[] = [];
  constructor(private readonly answers: string[] = []) {}
  ask(message: string): Promise<string> {
    this.asked.push(message);
    return Promise.resolve(this.answers.shift() ?? 'n');
  }
}

const following = (held = OLD): NixBranchFollow => ({
  repository: REPOSITORY,
  source: BRANCH,
  ref: 'rebuild/preview',
  held,
  profile: { attribute: ATTRIBUTE, priority: 5 },
});

/** A fake nix over one profile element that follows a branch: it lists, resolves, reads VERSION, upgrades and rolls back. */
function fakeNix(host: FakeHost, versions: Record<string, string>) {
  const ran: string[] = [];
  const element = {
    originalUrl: BRANCH,
    url: `${REPOSITORY}/${OLD}?narHash=sha256-old`,
    attrPath: ATTRIBUTE,
    priority: 5 as number,
  };
  const state = {
    /** Where the branch points now. */
    branch: OLD,
    /** Where `nix profile upgrade` lands the element; `undefined` follows the branch. */
    landsAt: undefined as string | undefined,
    generations: [] as (typeof element)[],
    listFails: false,
    noUrl: false,
  };
  const versionOf = (rev: string): string => versions[rev] ?? '5.0.0';
  const managers = new CommandPackageManagers(argv => {
    const command = argv.slice(3).join(' ').replace(' --log-format internal-json -v', '');
    ran.push(command);
    const ok = (stdout: string) => Promise.resolve({ code: 0, stdout, stderr: '' });
    if (command === 'profile list --json') {
      if (state.listFails) return Promise.resolve({ code: 1, stdout: '', stderr: 'boom' });
      const { url, ...rest } = element;
      return ok(JSON.stringify({ elements: { ferretry: state.noUrl ? rest : { ...rest, url } }, version: 3 }));
    }
    if (command.startsWith('flake metadata --refresh --json ')) {
      return ok(JSON.stringify({ locked: { type: 'github', owner: 'kirinnee', repo: 'ferretry', rev: state.branch } }));
    }
    if (argv[3] === 'eval') {
      const rev = /ferretry\/([a-f0-9]{40})"/u.exec(argv.at(-1) ?? '')?.[1] ?? '';
      return ok(versionOf(rev));
    }
    if (command === 'profile upgrade --refresh ferretry') {
      const rev = state.landsAt ?? state.branch;
      if (rev !== lockedRevision(element.url, REPOSITORY)) {
        state.generations.push({ ...element });
        element.url = `${REPOSITORY}/${rev}?narHash=sha256-${rev.slice(0, 4)}`;
        host.versions.set(PROFILE_DAEMON, versionOf(rev));
      }
      return ok('');
    }
    if (command === 'profile rollback') {
      const back = state.generations.pop();
      if (back !== undefined) {
        Object.assign(element, back);
        host.versions.set(PROFILE_DAEMON, versionOf(lockedRevision(element.url, REPOSITORY) ?? OLD));
      }
      return ok('');
    }
    return Promise.resolve({ code: 1, stdout: '', stderr: `unexpected ${command}` });
  });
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
  } = {},
) {
  const daemonPath = PROFILE_DAEMON;
  const host = new FakeHost(daemonPath, options.version ?? '5.0.0', options.running ?? true);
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

  it('reads the held revision from the locked url, and nothing else', () => {
    should(lockedRevision(`${REPOSITORY}/${OLD}?narHash=sha256-x`, REPOSITORY)).equal(OLD);
    should(lockedRevision(`${REPOSITORY}/${OLD}`, REPOSITORY)).equal(OLD);
    should(lockedRevision(`${REPOSITORY}/main`, REPOSITORY)).equal(undefined);
    should(lockedRevision(undefined, REPOSITORY)).equal(undefined);
    should(lockedRevision(`github:other/ferretry/${OLD}`, REPOSITORY)).equal(undefined);
  });
});

describe('DaemonUpdater — a nix profile that follows a branch', () => {
  it('says it is up to date with the branch, with the short commit, and changes nothing (rule 1)', async () => {
    const h = harness();
    h.packages.branchHead = OLD;
    await h.run();
    should(h.report()).match({
      outcome: 'succeeded',
      message: 'fyd 5.0.0 is up to date with rebuild/preview (aaaaaaa)',
    });
    should(h.host.trail).deepEqual([]);
    should(h.packages.asked).deepEqual(['followed', 'head']);
    should(h.prompt.asked).deepEqual([]);
  });

  it('never asks the release list, and reads VERSION only for another revision (rules 1, 2)', async () => {
    const same = harness();
    same.packages.branchHead = OLD;
    await same.run();
    const moved = harness();
    await moved.run();
    should(same.latest.calls + same.latest.tagCalls + moved.latest.calls + moved.latest.tagCalls).equal(0);
    should(moved.packages.asked).deepEqual(['followed', 'head', 'version:b']);
  });

  it('updates to another revision that keeps the version number, and proves the new process serves (rules 3, 4)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    const before = h.host.pid;
    await h.run();
    should(h.report()).match({ from: '5.0.0', target: '5.0.0', outcome: 'succeeded' });
    should(h.report().message).match(/^fyd updated rebuild\/preview aaaaaaa → bbbbbbb, version 5\.0\.0 in /u);
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart']);
    should(h.host.pid).not.equal(before);
  });

  it('is not fooled by an old daemon that reports the same version after the restart (rule 4)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.0';
    h.packages.upgradeTo = '5.0.0';
    h.host.restartKeepsProcess = true;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.report().message).match(/did not report 5\.0\.0 from a new process within 5s; rolled back to 5\.0\.0/u);
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart', 'nix-rollback', 'restart']);
  });

  it('rolls the profile back and restarts the old daemon when the new one will not start (rule 5)', async () => {
    const h = harness();
    h.packages.branchVersion = '5.0.1';
    h.packages.upgradeTo = '5.0.1';
    h.host.restartFailures = 1;
    await h.run();
    should(h.host.trail).deepEqual(['nix-branch-upgrade:ferretry', 'restart', 'nix-rollback', 'restart']);
    should(h.report()).match({ outcome: 'rolled-back' });
    should(h.host.running).equal('5.0.0');
  });

  it('refuses a newer major as it always has, and `--major` allows it (rule 2)', async () => {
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
      should(h.report().message).containEql('Your daemon stays on 5.0.0.');
      should(h.host.trail).deepEqual([]);
      should(h.host.running).equal('5.0.0');
    }
  });

  it('asks the same questions as any update: no --yes off a terminal refuses, a terminal is asked (rule 3)', async () => {
    const off = harness();
    await off.run({ report: '/r.json' });
    should(off.report().outcome).equal('failed');
    should(off.report().message).containEql('Pass --yes to confirm off a terminal');
    should(off.host.trail).deepEqual([]);
    const asked = harness({ interactive: true, answers: ['y'] });
    await asked.run({ report: '/r.json' });
    should(asked.prompt.asked).have.length(1);
    should(asked.prompt.asked[0]).containEql('rebuild/preview bbbbbbb');
    should(asked.prompt.asked[0]).containEql('now at aaaaaaa');
    should(asked.report().outcome).equal('succeeded');
    const declined = harness({ interactive: true, answers: ['n'] });
    await declined.run({ report: '/r.json' });
    should(declined.report().message).equal('update cancelled; nothing changed');
    should(declined.host.trail).deepEqual([]);
  });

  it('waits for idle with --when-idle, and warns without it (rule 3)', async () => {
    const waits = harness({ midTurn: [2, 0] });
    await waits.run({ ...YES, whenIdle: true });
    should(waits.clock.slept.length).be.above(0);
    should(waits.report().outcome).equal('succeeded');
    const goes = harness({ midTurn: [3] });
    await goes.run();
    should(goes.out.text).containEql('3');
    should(goes.report().outcome).equal('succeeded');
  });

  it('--check changes nothing and says what a branch update would do (rule 3)', async () => {
    const moved = harness();
    await moved.run({ check: true });
    should(moved.out.text).containEql('update available: rebuild/preview moved aaaaaaa → bbbbbbb (version 5.0.1)');
    should(moved.host.trail).deepEqual([]);
    const same = harness();
    same.packages.branchHead = OLD;
    await same.run({ check: true });
    should(same.out.text).containEql('up to date with rebuild/preview (aaaaaaa)');
    should(same.host.trail).deepEqual([]);
  });

  it('--check --json names the branch and both revisions (rule 3)', async () => {
    const h = harness();
    await h.run({ check: true, json: true });
    const answer = JSON.parse(h.out.lines[0]?.replace(/^ok: /u, '') ?? 'null');
    should(answer).match({
      current: '5.0.0',
      latest: null,
      available: true,
      branch: { ref: 'rebuild/preview', held: OLD, newest: NEW, version: '5.0.1' },
    });
  });

  it('refuses before changing anything when the branch cannot be resolved or read (rule 3)', async () => {
    const lost = harness();
    lost.packages.branchHead = { failure: 'could not resolve the refreshed Nix revision' };
    await lost.run();
    should(lost.report().outcome).equal('failed');
    should(lost.report().message).equal('could not resolve the refreshed Nix revision. Your daemon stays on 5.0.0.');
    should(lost.host.trail).deepEqual([]);
    const unreadable = harness();
    unreadable.packages.branchVersion = { failure: 'could not learn VERSION at the locked Nix revision' };
    await unreadable.run();
    should(unreadable.report().message).containEql('could not learn VERSION');
    should(unreadable.host.trail).deepEqual([]);
    const unknown = harness();
    unknown.packages.followed = { failure: 'could not read the revision this Nix profile element holds' };
    await unknown.run();
    should(unknown.report().outcome).equal('failed');
    should(unknown.host.trail).deepEqual([]);
  });

  it('updates a stopped daemon without starting it (rule 3)', async () => {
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

describe('DaemonUpdater — a followed branch, through the real nix commands', () => {
  const withNix = (versions: Record<string, string>, version = '5.0.0') => {
    let nix: ReturnType<typeof fakeNix> | undefined;
    const h = harness({
      version,
      managers: host => {
        nix = fakeNix(host, versions);
        return nix.managers;
      },
    });
    if (nix === undefined) throw new Error('no fake nix');
    return { h, nix };
  };

  it('moves the element with one `nix profile upgrade --refresh`, which keeps its branch and attribute, every time (rule 3)', async () => {
    const { h, nix } = withNix({ [OLD]: '5.0.0', [NEW]: '5.0.0', [`${'c'.repeat(40)}`]: '5.0.1' });
    nix.state.branch = NEW;
    await h.run();
    should(h.report()).match({ outcome: 'succeeded', from: '5.0.0', target: '5.0.0' });
    should(nix.element.originalUrl).equal(BRANCH);
    should(nix.element.attrPath).equal(ATTRIBUTE);
    should(lockedRevision(nix.element.url, REPOSITORY)).equal(NEW);
    nix.state.branch = 'c'.repeat(40);
    await h.run();
    should(h.report()).match({ outcome: 'succeeded', from: '5.0.0', target: '5.0.1' });
    should(lockedRevision(nix.element.url, REPOSITORY)).equal('c'.repeat(40));
    should(nix.element.originalUrl).equal(BRANCH);
    should(nix.ran.filter(command => command.startsWith('profile upgrade'))).deepEqual([
      'profile upgrade --refresh ferretry',
      'profile upgrade --refresh ferretry',
    ]);
    should(nix.ran.some(command => /^profile (install|remove)/u.test(command))).be.false();
    should(h.host.running).equal('5.0.1');
  });

  it('says up to date, and runs no upgrade, when the branch is where the element is (rule 1)', async () => {
    const { h, nix } = withNix({});
    await h.run();
    should(h.report().message).equal('fyd 5.0.0 is up to date with rebuild/preview (aaaaaaa)');
    should(nix.ran.some(command => command.startsWith('profile upgrade'))).be.false();
    should(nix.ran.some(command => command.startsWith('eval'))).be.false();
  });

  it('puts the profile back and says one sentence when the element holds another revision than the one judged (rule 3)', async () => {
    const { h, nix } = withNix({ [OLD]: '5.0.0', [NEW]: '5.0.0', [`${'c'.repeat(40)}`]: '5.0.0' });
    nix.state.branch = NEW;
    nix.state.landsAt = 'c'.repeat(40);
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('left ferretry at ccccccc, not the judged bbbbbbb of rebuild/preview');
    should(h.report().message).containEql('the profile was rolled back');
    should(nix.ran).containEql('profile rollback');
    should(lockedRevision(nix.element.url, REPOSITORY)).equal(OLD);
    should(h.host.trail).deepEqual([]);
  });

  it('rolls back nothing when the upgrade moved nothing: no new generation exists (rule 3)', async () => {
    const { h, nix } = withNix({ [OLD]: '5.0.0', [NEW]: '5.0.0' });
    nix.state.branch = NEW;
    nix.state.landsAt = OLD;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('rebuild/preview was not moved to bbbbbbb');
    should(nix.ran).not.containEql('profile rollback');
  });

  it('cannot judge an element whose lock it cannot read, and changes nothing (rule 3)', async () => {
    const { h, nix } = withNix({});
    nix.state.noUrl = true;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('could not read the revision this Nix profile element holds');
    should(nix.ran.some(command => command.startsWith('profile upgrade'))).be.false();
  });

  for (const [name, source] of [
    ['a version tag', `${REPOSITORY}/v5.0.0`],
    ['a fork', 'github:someone-else/ferretry/main'],
    ['a source with a query', `${REPOSITORY}/main?dir=sub`],
  ] as const) {
    it(`keeps refusing ${name} (rule 6)`, async () => {
      const { h, nix } = withNix({}, '1.2.3');
      nix.element.originalUrl = source;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).containEql('explicitly pinned or unsupported');
      should(nix.ran.some(command => command.startsWith('profile upgrade'))).be.false();
      should(h.host.trail).deepEqual([]);
    });
  }
});
