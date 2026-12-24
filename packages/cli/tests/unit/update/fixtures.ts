import type { Health } from '@ferretry/kernel/contract';
import { type DaemonUpdateView, DaemonUpdateViewSchema, type InstallFacts } from '@ferretry/plugin-updates/contract';
import type { InstalledDaemonBinary } from '../../../src/lib/update/machine.ts';
import type { CommandOutcome } from '../../../src/lib/update/machine.ts';
import type { UpdateActivity, UpdateObserver } from '../../../src/lib/update/activity.ts';
import type {
  IDaemonUpdateViewPort,
  IInstallFactsPort,
  ILatestReleasePort,
  IPackageManagerPort,
  IStandaloneReleasePort,
  IUpdateLifecyclePort,
  LatestReleaseAnswer,
  LockedNixTarget,
  NixBranchFollow,
  NixBranchMove,
  NixGeneration,
  PackageVersion,
  StagedRelease,
  StandaloneRefusal,
} from '../../../src/lib/update/ports.ts';
import { health } from './support.ts';

export const STORE = '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-ferretry-1.2.3';
export const USER_HOME = '/tmp/fy-home';
export const PROFILE_DAEMON = `${USER_HOME}/.nix-profile/bin/fyd`;

/** The facts for each install method a suite stages, by the path the daemon was found at. */
function factsFor(kind: string, daemonPath: string): InstallFacts {
  const base = {
    product: 'ferretry',
    compiled: true,
    launchedPath: daemonPath,
    resolvedPath: daemonPath,
    homeDirectory: USER_HOME,
    platform: 'linux',
  };
  switch (kind) {
    case 'homebrew-v4':
      return { ...base, platform: 'darwin', resolvedPath: '/opt/homebrew/Caskroom/ferretry@4/4.291.10/fyd' };
    case 'homebrew':
      return { ...base, platform: 'darwin', resolvedPath: '/opt/homebrew/Caskroom/ferretry/1.2.3/fyd' };
    case 'nix-profile':
      return { ...base, resolvedPath: `${STORE}/bin/fyd`, nixProfileElement: 'ferretry' };
    case 'nix-shell':
      return { ...base, launchedPath: `${STORE}/bin/fyd`, resolvedPath: `${STORE}/bin/fyd` };
    case 'nix-module':
      return { ...base, launchedPath: '/run/current-system/sw/bin/fyd', resolvedPath: `${STORE}/bin/fyd` };
    case 'system-package':
      return { ...base, systemPackage: 'apt' };
    case 'unknown':
      return { ...base, compiled: false };
    default:
      return base;
  }
}

export class FakeFacts implements IInstallFactsPort {
  readonly asked: string[] = [];

  constructor(private readonly kind: string) {}

  facts(daemon: InstalledDaemonBinary): Promise<InstallFacts> {
    this.asked.push(daemon.path);
    return Promise.resolve(factsFor(this.kind, daemon.path));
  }
}

const release130: LatestReleaseAnswer = {
  kind: 'found',
  release: { version: '1.3.0', url: 'https://github.com/kirinnee/ferretry/releases/tag/v1.3.0' },
};

export class FakeLatest implements ILatestReleasePort {
  calls = 0;
  tagCalls = 0;
  /** The running version each `latest` call was made for. */
  readonly currents: (string | undefined)[] = [];

  constructor(
    private readonly answer: LatestReleaseAnswer = release130,
    private readonly tag: LatestReleaseAnswer = release130,
  ) {}

  newestTag(): Promise<LatestReleaseAnswer> {
    this.tagCalls += 1;
    return Promise.resolve(this.tag);
  }

  latest(current?: string): Promise<LatestReleaseAnswer> {
    this.calls += 1;
    this.currents.push(current);
    return Promise.resolve(this.answer);
  }
}

/**
 * The host an update acts on: which version each executable path reports, and which version serves.
 * Package managers and the lifecycle below both move it, so a suite can stage any history.
 */
export class FakeHost {
  readonly versions = new Map<string, string | undefined>();
  /** The version serving right now; `undefined` when nothing serves. */
  running: string | undefined;
  /** The path the service definition names. */
  definition: string;
  /** What the next restart serves instead of the installed version, once. */
  serveOnce: Array<string | undefined> = [];
  restartFailures = 0;
  /** The serving process: every restart that really starts a daemon gives it a new one. */
  pid = 100;
  /** A restart that leaves the old process serving, as a daemon that never stopped does. */
  restartKeepsProcess = false;
  /** The commit time the serving daemon says it was built from; `undefined` when it does not say. */
  runningBuild: number | undefined;
  /** The commit time of the executable the definition now names: what the next restart serves. */
  installedBuild: number | undefined;
  /** The program (store package) the definition's executable resolves into; `undefined` where it cannot be read (macOS). */
  installedProgram: string | undefined;
  /** The program the serving process runs; `undefined` where it cannot be read. */
  runningProgram: string | undefined;
  /** A restart that brings up another program than the installed one (a daemon started from elsewhere). */
  restartProgram: string | undefined;
  /** Whether this host can read the program a serving process runs (Linux); otherwise the weaker build time proves it. */
  readsPrograms = false;
  /** The program each executable path resolves into, where it differs from the installed one (a built bundle's `bin/fyd`). */
  readonly programs = new Map<string, string>();
  /** The store paths the launched daemon path leads through; `undefined` is just the installed program. */
  launched: readonly string[] | undefined;
  /** The serving process's program cannot be read although the host could (`/proc` denied). */
  programUnreadable = false;
  readonly trail: string[] = [];

  constructor(daemonPath: string, version: string, running: boolean) {
    this.definition = daemonPath;
    this.versions.set(daemonPath, version);
    this.running = running ? version : undefined;
  }

  bringUp(): void {
    if (this.restartFailures > 0) {
      this.restartFailures -= 1;
      this.running = undefined;
      throw new Error('fyd started but its process exited during startup');
    }
    if (this.restartKeepsProcess) return;
    this.pid += 1;
    this.running = this.serveOnce.length > 0 ? this.serveOnce.shift() : this.versions.get(this.definition);
    this.runningBuild = this.installedBuild;
    this.runningProgram = this.restartProgram ?? this.installedProgram;
  }
}

export class FakePackages implements IPackageManagerPort {
  /** What each upgrade sets the daemon path to; `undefined` leaves it alone. */
  upgradeTo: string | undefined = '1.3.0';
  sourceVersion: string | undefined;
  sourceFailure: string | undefined;
  failures = new Set<string>();
  /** What each command tells an observer, in order, before it finishes. */
  activities: UpdateActivity[] = [];
  /** What the branch questions were asked, in order; apart from `host.trail`, which is what changed. */
  readonly asked: string[] = [];
  /** What `nixFollowed` answers: a branch the element follows, why it cannot be judged, or nothing. */
  followed: NixBranchFollow | { readonly failure: string } | undefined;
  /** The newest commit of the followed branch, or why it is not known. */
  branchHead: string | { readonly failure: string } = 'b'.repeat(40);
  /** The version the built daemon reports; otherwise the usual source version. `null`: it does not answer `--version`. */
  branchVersion: string | null | undefined;
  /** Why the build fails, when it does. */
  buildFailure: string | undefined;
  /** The commit time of the judged revision (and of the held one, when that is asked): `undefined` when unreadable. */
  commitTime: number | undefined = 2_000;
  /** The program a move installs; `undefined` leaves the program as it was. */
  moveProgram: string | undefined;
  /** A move that leaves the old executable named: the restart serves the old build again. */
  moveKeepsBuild = false;
  /** What the move says when it fails (the adapter's own sentence), when it does. */
  moveFailure: string | undefined;
  /** The generation numbers a move makes. */
  generation: NixGeneration = { link: `${USER_HOME}/.local/state/nix/profiles/profile`, before: 7, after: 8 };
  /** The program the build step gives; `undefined` follows `moveProgram`, else a path of the revision. */
  builtProgram: string | undefined;
  /** The build the profile held before a move, for the way back. */
  #priorBuild: number | undefined;
  #priorProgram: string | undefined;

  constructor(
    private readonly host: FakeHost,
    private readonly daemonPath: string,
  ) {}

  #ran(name: string, apply: () => void): Promise<CommandOutcome> {
    this.host.trail.push(name);
    if (this.failures.has(name)) return Promise.resolve({ code: 1, stdout: '', stderr: `error: ${name} broke\n` });
    apply();
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  }

  #previous: string | undefined;

  #tell(observer: UpdateObserver | undefined): void {
    for (const activity of this.activities) observer?.(activity);
  }

  #upgrade(): void {
    this.#priorBuild = this.host.installedBuild;
    this.#priorProgram = this.host.installedProgram;
    this.#previous = this.host.versions.get(this.daemonPath);
    if (this.upgradeTo !== undefined) this.host.versions.set(this.daemonPath, this.upgradeTo);
  }

  brewRefresh(tap: string, url: string): Promise<CommandOutcome> {
    return this.#ran(`brew-refresh:${tap}:${url}`, () => undefined);
  }

  brewCaskVersion(): Promise<PackageVersion> {
    return Promise.resolve(
      this.sourceFailure === undefined
        ? { version: this.sourceVersion ?? this.upgradeTo ?? '1.3.0' }
        : { failure: this.sourceFailure },
    );
  }

  nixResolve(flake: string): Promise<LockedNixTarget | { readonly failure: string }> {
    return Promise.resolve(
      this.sourceFailure === undefined
        ? {
            source: flake,
            reference: `${flake}/${'a'.repeat(40)}`,
            version: this.sourceVersion ?? this.upgradeTo ?? '1.3.0',
          }
        : { failure: this.sourceFailure },
    );
  }

  nixFollowed(): Promise<NixBranchFollow | { readonly failure: string } | undefined> {
    this.asked.push('followed');
    return Promise.resolve(this.followed);
  }

  nixBranchHead(): Promise<{ readonly revision: string } | { readonly failure: string }> {
    this.asked.push('head');
    return Promise.resolve(typeof this.branchHead === 'string' ? { revision: this.branchHead } : this.branchHead);
  }

  nixBranchBuild(
    _follow: NixBranchFollow,
    revision: string,
    observer?: UpdateObserver,
  ): Promise<{ readonly outPath: string } | { readonly failure: string }> {
    this.asked.push(`build:${revision.slice(0, 1)}`);
    this.#tell(observer);
    if (this.buildFailure !== undefined) return Promise.resolve({ failure: this.buildFailure });
    // The build output is a bundle that links to the program, as on a real machine: two different store paths.
    const outPath = `/nix/store/${revision.slice(0, 8)}-ferretry-v5`;
    const built = this.builtProgram ?? this.moveProgram;
    if (built !== undefined) this.host.programs.set(`${outPath}/bin/fyd`, built);
    const version =
      this.branchVersion === undefined ? (this.sourceVersion ?? this.upgradeTo ?? '1.3.0') : this.branchVersion;
    this.host.versions.set(`${outPath}/bin/fyd`, version ?? undefined);
    return Promise.resolve({ outPath });
  }

  nixBranchCommitTime(): Promise<number | undefined> {
    this.asked.push('time');
    return Promise.resolve(this.commitTime);
  }

  nixBranchUpgrade(element: string, _target: LockedNixTarget, observer?: UpdateObserver): Promise<NixBranchMove> {
    this.#tell(observer);
    if (this.moveFailure !== undefined) {
      this.host.trail.push(`nix-branch-upgrade:${element}`);
      return Promise.resolve({ code: 1, stdout: '', stderr: this.moveFailure });
    }
    return this.#ran(`nix-branch-upgrade:${element}`, () => {
      this.#upgrade();
      if (!this.moveKeepsBuild) this.host.installedBuild = this.commitTime;
      if (this.moveProgram !== undefined) this.host.installedProgram = this.moveProgram;
    }).then(outcome => ({ ...outcome, generation: this.generation }));
  }

  nixBranchRollback(_generation: NixGeneration): Promise<CommandOutcome> {
    return this.nixProfileRollback();
  }

  brewUpgrade(cask: string, observer?: UpdateObserver): Promise<CommandOutcome> {
    this.#tell(observer);
    return this.#ran(`brew:${cask}`, () => this.#upgrade());
  }

  nixProfileUpgrade(
    element: string,
    _target: LockedNixTarget | undefined,
    observer?: UpdateObserver,
  ): Promise<CommandOutcome> {
    this.#tell(observer);
    return this.#ran(`nix-upgrade:${element}`, () => this.#upgrade());
  }

  nixProfileRollback(): Promise<CommandOutcome> {
    return this.#ran('nix-rollback', () => {
      this.host.versions.set(this.daemonPath, this.#previous);
      this.host.installedBuild = this.#priorBuild;
      this.host.installedProgram = this.#priorProgram;
    });
  }

  nixProfileInstall(flake: string, _observer?: UpdateObserver, _target?: LockedNixTarget): Promise<CommandOutcome> {
    return this.#ran(`nix-install:${flake}`, () => this.host.versions.set(PROFILE_DAEMON, this.upgradeTo));
  }
}

export class FakeStandalone implements IStandaloneReleasePort {
  refusal: string | undefined;
  #previous: string | undefined;
  /** Lease, recovery and commit calls, in order; apart from `host.trail` so a trail of binary changes stays what it was. */
  readonly calls: string[] = [];
  /** What `recover` answers: whether it put an old set back. */
  recovers = false;
  /** What `pending` answers: whether an unverified activation waits. */
  unfinished = false;
  /** A reason `commit` throws with, when set. */
  commitFailure: string | undefined;

  constructor(
    private readonly host: FakeHost,
    private readonly daemonPath: string,
  ) {}

  /** The version a swap leaves installed. */
  delivers = '1.3.0';

  /** What staging tells an observer, in order. */
  activities: UpdateActivity[] = [];

  lock(directory: string): Promise<() => void> {
    this.calls.push(`lock:${directory}`);
    return Promise.resolve(() => {
      this.calls.push(`unlock:${directory}`);
    });
  }

  recover(directory: string): Promise<boolean> {
    this.calls.push(`recover:${directory}`);
    if (this.recovers) this.host.versions.set(this.daemonPath, this.#previous);
    return Promise.resolve(this.recovers);
  }

  async completeRecovery(directory: string): Promise<void> {
    this.calls.push(`reconciled:${directory}`);
    this.recovers = false;
  }

  pending(directory: string): Promise<boolean> {
    this.calls.push(`pending:${directory}`);
    return Promise.resolve(this.unfinished);
  }

  commit(directory: string): Promise<void> {
    this.calls.push(`commit:${directory}`);
    return this.commitFailure === undefined ? Promise.resolve() : Promise.reject(new Error(this.commitFailure));
  }

  stage(version: string, directory: string, observer?: UpdateObserver): Promise<StagedRelease | StandaloneRefusal> {
    for (const activity of this.activities) observer?.(activity);
    this.host.trail.push(`stage:${version}:${directory}`);
    if (this.refusal !== undefined) return Promise.resolve({ refused: this.refusal });
    return Promise.resolve({ directory, names: ['fy', 'fyd'] });
  }

  swap(staged: StagedRelease): Promise<void> {
    this.host.trail.push(`swap:${staged.names.join(',')}`);
    this.#previous = this.host.versions.get(this.daemonPath);
    this.host.versions.set(this.daemonPath, this.delivers);
    return Promise.resolve();
  }

  rollback(directory: string): Promise<void> {
    this.host.trail.push(`rollback:${directory}`);
    this.host.versions.set(this.daemonPath, this.#previous);
    return Promise.resolve();
  }
}

/** A service manager over `FakeHost`: restart serves whatever the definition's path now reports. */
export class FakeLifecycle implements IUpdateLifecyclePort {
  missing: string | undefined;
  isolatedFailure: string | undefined;
  async verifyIsolated(path: string, version: string): Promise<void> {
    this.host.trail.push(`isolated:${path}:${version}`);
    if (this.isolatedFailure !== undefined) throw new Error(this.isolatedFailure);
  }
  /** Why the installed definition is stale; `undefined` for one that is current. */
  stale: string | undefined;
  readonly executables = new Set<string>();

  constructor(
    private readonly host: FakeHost,
    private readonly daemonPath: string,
  ) {}

  installed(): InstalledDaemonBinary {
    if (this.missing !== undefined) throw new Error(this.missing);
    return { path: this.daemonPath, source: 'PATH', version: this.host.versions.get(this.daemonPath) };
  }

  versionOf(path: string): string | undefined {
    return this.host.versions.get(path);
  }

  executable(path: string): boolean {
    return this.executables.has(path);
  }

  readonly restarts: (number | undefined)[] = [];

  restart(options?: { readonly ferretsKeepRunning?: number }): Promise<void> {
    this.restarts.push(options?.ferretsKeepRunning);
    this.host.trail.push('restart');
    this.host.bringUp();
    return Promise.resolve();
  }

  installAt(path: string): Promise<void> {
    this.host.trail.push(`install:${path}`);
    this.host.definition = path;
    this.host.bringUp();
    return Promise.resolve();
  }

  staleDefinition(): Promise<string | undefined> {
    return Promise.resolve(this.stale);
  }

  servingBuild(): Promise<number | undefined> {
    return Promise.resolve(this.host.running === undefined ? undefined : this.host.runningBuild);
  }

  programOf(path: string): string | undefined {
    return this.host.programs.get(path) ?? (path === this.daemonPath ? this.host.installedProgram : undefined);
  }

  launchedStorePaths(): Promise<readonly string[]> {
    const installed = this.host.installedProgram;
    return Promise.resolve(this.host.launched ?? (installed === undefined ? [] : [installed]));
  }

  servingProgram(): Promise<string | undefined> {
    return Promise.resolve(
      this.host.running === undefined || this.host.programUnreadable ? undefined : this.host.runningProgram,
    );
  }

  readsPrograms(): boolean {
    return this.host.readsPrograms;
  }

  probe(): Promise<(Health & { readonly pid?: number }) | undefined> {
    return Promise.resolve(
      this.host.running === undefined ? undefined : { ...health({ version: this.host.running }), pid: this.host.pid },
    );
  }
}

/** The daemon's update view, answering a scripted mid-turn count per look, then the last forever. */
export class FakeUpdateView implements IDaemonUpdateViewPort {
  looks = 0;

  constructor(private readonly midTurn: readonly (number | undefined)[] = [0]) {}

  view(): Promise<DaemonUpdateView | undefined> {
    const midTurn = this.midTurn[Math.min(this.looks, this.midTurn.length - 1)];
    this.looks += 1;
    if (midTurn === undefined) return Promise.resolve(undefined);
    return Promise.resolve(
      DaemonUpdateViewSchema.parse({
        current: '1.2.3',
        method: { kind: 'homebrew', cask: 'ferretry' },
        plan: {
          kind: 'self',
          steps: [{ command: 'brew upgrade --cask ferretry' }, { command: 'fy daemon restart' }],
          rollback: 'none',
        },
        check: {
          state: 'ok',
          checkedAt: '2026-10-18T09:00:00.000Z',
          latest: { version: '1.3.0', url: 'https://github.com/kirinnee/ferretry/releases/tag/v1.3.0' },
        },
        available: true,
        midTurn,
        autoInstall: false,
        job: null,
      }),
    );
  }
}

export class FakeReports {
  readonly written = new Map<string, string>();
  fails = false;

  writePrivate(path: string, contents: string): Promise<void> {
    if (this.fails) return Promise.reject(new Error('read-only file system'));
    this.written.set(path, contents);
    return Promise.resolve();
  }
}
