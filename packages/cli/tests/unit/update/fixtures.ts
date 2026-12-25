import type { Health } from '@ferretry/kernel/contract';
import { type DaemonUpdateView, DaemonUpdateViewSchema, type InstallFacts } from '@ferretry/plugin-updates/contract';
import type { InstalledDaemonBinary } from '../../../src/lib/update/machine.ts';
import type { CommandOutcome } from '../../../src/lib/update/machine.ts';
import type { DaemonStartHandle } from '../../../src/lib/daemon/ports.ts';
import type { RecordedBind } from '../../../src/lib/daemon/restart-bind.ts';
import type { UpdateActivity, UpdateObserver } from '../../../src/lib/update/activity.ts';
import type {
  IDaemonUpdateViewPort,
  IFormsPort,
  IInstallFactsPort,
  ILatestReleasePort,
  IPackageManagerPort,
  IStandaloneReleasePort,
  IUpdateLifecyclePort,
  LatestReleaseAnswer,
  LockedNixTarget,
  PackageVersion,
  StagedRelease,
  StandaloneRefusal,
} from '../../../src/lib/update/ports.ts';
import type { FormsFile, FormsLook, LookResult } from '../../../src/lib/update/forms.ts';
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
  /** Runs when a start begins, before it fails or serves: the new build touching the data. */
  onBringUp: (() => void) | undefined;
  /** The next start answers only after this many looks (a slow first start that rewrites its data). */
  lateProbes: number | undefined;
  pendingUp: { version: string; probes: number } | undefined;
  readonly trail: string[] = [];

  constructor(daemonPath: string, version: string, running: boolean) {
    this.definition = daemonPath;
    this.versions.set(daemonPath, version);
    this.running = running ? version : undefined;
  }

  bringUp(): void {
    this.onBringUp?.();
    if (this.restartFailures > 0) {
      this.restartFailures -= 1;
      this.running = undefined;
      throw new Error('fyd started but its process exited during startup');
    }
    this.running = this.serveOnce.length > 0 ? this.serveOnce.shift() : this.versions.get(this.definition);
    if (this.lateProbes !== undefined && this.running !== undefined) {
      this.pendingUp = { version: this.running, probes: this.lateProbes };
      this.lateProbes = undefined;
      this.running = undefined;
    }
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
    return this.#ran('nix-rollback', () => this.host.versions.set(this.daemonPath, this.#previous));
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
  /** What `pendingState` answers (the journal's phase); absent: nothing waits. */
  phase: 'swapping' | 'activated' | 'restored' | 'unreadable' | undefined;
  /** The daemon the journal records. */
  journalDaemon: { running: boolean; home: string } | undefined;
  /** What `settle` answers; a refusal names why the staged files are gone. */
  settleAnswer: { readonly ok: true } | { readonly ok: false; readonly why: string } = { ok: true };

  pendingState(directory: string): Promise<'swapping' | 'activated' | 'restored' | 'unreadable' | undefined> {
    this.calls.push(`pendingState:${directory}`);
    return Promise.resolve(this.phase);
  }

  recoveryDaemon(directory: string): Promise<{ running: boolean; home: string } | undefined> {
    this.calls.push(`recoveryDaemon:${directory}`);
    return Promise.resolve(this.journalDaemon);
  }

  settle(directory: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }> {
    this.calls.push(`settle:${directory}`);
    if (this.settleAnswer.ok) this.phase = undefined;
    return Promise.resolve(this.settleAnswer);
  }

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
  /** The address each restart was told to return to (`undefined` for an ordinary one). */
  readonly returns: (RecordedBind | undefined)[] = [];
  /** The address of the daemon that serves, as the first restart reads it inside its claim. */
  incumbentBind: RecordedBind | undefined;
  /** The pid of the daemon that serves now; absent: the pid the saved address names. */
  servingPid: number | undefined;
  /** ANOTHER home's daemon answering the general lookup (the fallback address) while ours is down. */
  foreign: { readonly version: string; readonly pid: number } | undefined;
  /** The first restart stops the daemon and then fails to start the new one. */
  failFirstRestart: Error | undefined;
  /** What each look for the serving build was told: the process launched, and the saved address asked at. */
  readonly probes: { launched: DaemonStartHandle | undefined; at: RecordedBind | undefined }[] = [];
  /** The line a restart that moved the port says once it ran there. */
  movedLine: string | undefined;

  movedFrom(): Promise<string | undefined> {
    return Promise.resolve(this.movedLine);
  }

  /** The old daemon will not stop: a restart throws before anything is stopped. */
  stuckStop: Error | undefined;
  /** Why `stopNew` could not end the daemon; absent: it ends. */
  stopFailure: string | undefined;
  /** Each `stopNew`, in order. */
  stopNews = 0;

  async restart(options?: {
    readonly ferretsKeepRunning?: number;
    readonly returnTo?: RecordedBind;
    readonly onIncumbent?: (bind: RecordedBind | undefined) => void;
    readonly afterStop?: () => Promise<void>;
  }): Promise<DaemonStartHandle | undefined> {
    this.restarts.push(options?.ferretsKeepRunning);
    this.returns.push(options?.returnTo);
    this.host.trail.push('restart');
    options?.onIncumbent?.(this.incumbentBind);
    if (this.stuckStop !== undefined) {
      const stuck = this.stuckStop;
      this.stuckStop = undefined;
      throw stuck;
    }
    if (options?.afterStop !== undefined) {
      this.host.running = undefined;
      this.host.trail.push('stopped');
      await options.afterStop();
    }
    if (this.failFirstRestart !== undefined) {
      const failure = this.failFirstRestart;
      this.failFirstRestart = undefined;
      this.host.running = undefined;
      throw failure;
    }
    this.host.bringUp();
    return { pid: 5000 + this.restarts.length };
  }

  async installAt(path: string, options?: { readonly afterStop?: () => Promise<void> }): Promise<void> {
    this.host.trail.push(`install:${path}`);
    if (options?.afterStop !== undefined) {
      this.host.running = undefined;
      this.host.trail.push('stopped');
      await options.afterStop();
    }
    this.host.definition = path;
    this.host.bringUp();
  }

  stopNew(): Promise<{ readonly stopped: true } | { readonly stopped: false; readonly why: string }> {
    this.stopNews += 1;
    this.host.trail.push('stopNew');
    if (this.stopFailure !== undefined) return Promise.resolve({ stopped: false, why: this.stopFailure });
    this.host.running = undefined;
    this.host.pendingUp = undefined;
    return Promise.resolve({ stopped: true });
  }

  staleDefinition(): Promise<string | undefined> {
    return Promise.resolve(this.stale);
  }

  probe(
    launched?: DaemonStartHandle,
    at?: RecordedBind,
  ): Promise<(Health & { readonly pid?: number | undefined }) | undefined> {
    this.probes.push({ launched, at });
    if (this.host.pendingUp !== undefined) {
      this.host.pendingUp.probes -= 1;
      if (this.host.pendingUp.probes <= 0) {
        this.host.running = this.host.pendingUp.version;
        this.host.pendingUp = undefined;
      }
    }
    if (this.host.running !== undefined)
      return Promise.resolve({
        ...health({ version: this.host.running }),
        pid: this.servingPid ?? this.incumbentBind?.pid,
      });
    // Ours is down: the general lookup falls back to the default address, where another home's daemon may answer;
    // an ask at the saved address finds nothing there.
    return Promise.resolve(
      at === undefined && this.foreign !== undefined
        ? { ...health({ version: this.foreign.version }), pid: this.foreign.pid }
        : undefined,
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

/** The stored forms of one home, as a map a test changes, and the update's own file kept in memory. */
export class FakeForms implements IFormsPort {
  /** What the data looks like now. */
  disk: FormsLook = { entries: {} };
  file: FormsFile | undefined | 'damaged';
  untracked = false;
  heldBy: string | undefined;
  lookFailure: string | undefined;
  /** Looks that fail, in order, before one works (a torn copy of a database a daemon writes). */
  failNext = 0;
  writeFailure: string | undefined;
  readonly looks: string[] = [];
  cleared = 0;

  tracked(): Promise<boolean> {
    return Promise.resolve(!this.untracked);
  }

  look(): Promise<LookResult> {
    this.looks.push('look');
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.resolve({ ok: false, why: 'a copy was torn' });
    }
    if (this.lookFailure !== undefined) return Promise.resolve({ ok: false, why: this.lookFailure });
    return Promise.resolve({ ok: true, look: structuredClone(this.disk) });
  }

  read(): Promise<FormsFile | undefined | 'damaged'> {
    return Promise.resolve(this.file);
  }

  write(_home: string, file: FormsFile): Promise<void> {
    if (this.writeFailure !== undefined) return Promise.reject(new Error(this.writeFailure));
    this.file = structuredClone(file);
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.cleared += 1;
    this.file = undefined;
    return Promise.resolve();
  }

  holders(): Promise<string | undefined> {
    return Promise.resolve(this.heldBy);
  }
}
