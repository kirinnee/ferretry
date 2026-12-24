import { instantFromEpochMs } from '@ferretry/std';
import {
  serializeUpdateReport,
  classifyInstallMethod,
  compareVersions,
  describeInstallMethod,
  type InstallMethod,
  isNewerMajorVersion,
  isUpdateAvailable,
  type LatestRelease,
  VersionSchema,
  planUpdate,
  RELEASE_SLUG,
  releaseFlakeReference,
  releaseTapName,
  releaseTapUrl,
  UPDATE_HEALTH_TIMEOUT_MS,
  type UpdateOutcome,
  type UpdatePlan,
  type UpdateReport,
} from '@ferretry/plugin-updates/contract';
import type { InstalledDaemonBinary } from './machine.ts';
import type { IClockPort, IDaemonOutput, IDaemonPrompt, IServiceFilePort } from './machine.ts';
import { formatElapsed, type IProgress, NO_PROGRESS } from './progress.ts';
import { MidTurnUnreadableError, passMidTurn } from './mid-turn.ts';
import type {
  IDaemonUpdateViewPort,
  IInstallFactsPort,
  ILatestReleasePort,
  IPackageManagerPort,
  IStandaloneReleasePort,
  IUpdateLifecyclePort,
  LockedNixTarget,
  NixBranchFollow,
  StandalonePendingState,
} from './ports.ts';
import { revisionReference, shortRevision } from './branch-follow.ts';
import { isYes, lastLine, lastLines, type NixProfileSwitch } from './profile-switch.ts';
import { stepObserver } from './step-observer.ts';

/** Flags `fy update` accepts. */
export interface DaemonUpdateOptions {
  /** Report only: what is installed, what is latest, and what updating would take. */
  readonly check?: boolean;
  /** The version to update to; the latest release when absent. */
  readonly to?: string;
  /** Allow a newer major only as part of its migration. `--yes` does not imply this. */
  readonly major?: boolean;
  /** Skip the "update now?" confirmation. */
  readonly yes?: boolean;
  /** Wait until no ferret is mid-turn. Without it the update goes ahead: ferrets keep running. */
  readonly whenIdle?: boolean;
  /** Consent to move a `nix shell` daemon into the nix profile. */
  readonly switchToProfile?: boolean;
  /** Write the outcome here as an `UpdateReport` when finished, whatever it was. */
  readonly report?: string;
  readonly json?: boolean;
}

export interface DaemonUpdaterDeps {
  readonly home: string;
  /** Recovery follows the journal's home even when this invocation names a different one. */
  readonly lifecycleForHome: (home: string) => IUpdateLifecyclePort;
  readonly facts: IInstallFactsPort;
  readonly latest: ILatestReleasePort;
  readonly packages: IPackageManagerPort;
  readonly standalone: IStandaloneReleasePort;
  readonly lifecycle: IUpdateLifecyclePort;
  readonly updateView: IDaemonUpdateViewPort;
  readonly switcher: NixProfileSwitch;
  readonly reports: Pick<IServiceFilePort, 'writePrivate'>;
  readonly out: IDaemonOutput;
  readonly prompt: IDaemonPrompt;
  readonly interactive: () => boolean;
  readonly clock: IClockPort;
  readonly product: string;
  readonly clientName: string;
  readonly daemonName: string;
  /** How long a restarted daemon has to report the target version. */
  readonly healthTimeoutMs?: number;
  /** How often to look again while waiting: for idle, and for the new version. */
  readonly pollMs?: number;
  /** What a long update shows while it works. Absent, it shows nothing. */
  readonly progress?: IProgress;
}

/** Raised for an update refused before anything changed; the message is the whole story. */
class DaemonUpdateRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaemonUpdateRefusedError';
  }
}

const DEFAULT_POLL_MS = 1_000;

/** Everything an update decided before it changed anything. */
interface UpdateIntent {
  readonly daemon: InstalledDaemonBinary;
  readonly method: InstallMethod;
  readonly plan: UpdatePlan;
  /** What runs now, or what is installed when nothing runs. */
  readonly current: string;
  readonly target: string;
  readonly running: boolean;
  /** The manager metadata bound to this installation, independent of GitHub latest. */
  readonly artifact?: { readonly version: string; readonly nix?: LockedNixTarget };
  /** When the command began, for the time the finished update reports. */
  readonly startedAt: number;
  /** Set when the install follows a branch: which one, the revision judged and the revision it held. */
  readonly branch?: {
    /**
     * The program (the store package the built `fyd` resolves into) of the build step's own output, captured BEFORE
     * the move: the program that must be in the profile and serve after it. Absent only where programs cannot be read.
     */
    readonly program?: string;
    readonly ref: string;
    readonly revision: string;
    readonly held: string;
    /** The commit time of the judged revision: what the new daemon must report as its `build`. */
    readonly builtAt: number;
  };
  /** The process that served before the update, when one did: after a restart it is what tells the new daemon from the old. */
  readonly priorPid?: number;
  /** The build that served before the update, when it said: a rolled-back daemon must report it again. */
  readonly priorBuild?: number;
  /** The program the profile held BEFORE the move: after a way back, that program must serve again. */
  readonly priorProgram?: string;
}

/** What identifies the daemon a restart must bring up: the program (where it can be read), else the build's commit time. */
interface ServingProof {
  readonly notPid?: number;
  readonly program?: string;
  readonly build?: number;
}

/** Whether the running daemon was built from the commit the profile holds. */
type ServingBuild =
  | { readonly kind: 'current' }
  | { readonly kind: 'stale'; readonly proof: Pick<ServingProof, 'program' | 'build'> }
  | { readonly kind: 'unknown'; readonly why: string };

/** What asking a followed branch came to. */
type BranchJudgement =
  | { readonly kind: 'same'; readonly follow: NixBranchFollow }
  | { readonly kind: 'moved'; readonly follow: NixBranchFollow; readonly revision: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** How one method's upgrade went, and how to undo it. */
type Applied =
  | {
      readonly kind: 'applied';
      readonly daemonPath: string;
      readonly undo: () => Promise<string | undefined>;
      /** Makes the change final once the new version has proved itself; absent for methods whose undo is not journalled. */
      readonly commit?: () => Promise<void>;
    }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * `fy update`: one transaction per install method — check, wait for idle, upgrade with the
 * method's own tool, restart, prove the new version serves, and roll back when it does not.
 *
 * The contract and its reasons are `docs/updating.md`. Two rules shape every branch here:
 *
 * NOTHING CHANGES WITHOUT CONSENT. A terminal is asked; a script passes `--yes`; the daemon, which
 * already asked its person in the app, passes `--yes`. A `nix shell` daemon additionally needs
 * `--switch-to-profile`, because that switch rewrites the service definition.
 *
 * THE OUTCOME ALWAYS GETS WRITTEN. With `--report`, the file is written on every path that gets past
 * argument parsing — refusals included — because the process the app asked to do this is gone by the
 * time it finishes, and a report that only appears on success reads, to the new daemon, as an update
 * that is still running.
 */
export class DaemonUpdater {
  private readonly healthTimeoutMs: number;
  private readonly pollMs: number;
  private readonly progress: IProgress;

  constructor(private readonly deps: DaemonUpdaterDeps) {
    this.healthTimeoutMs = deps.healthTimeoutMs ?? UPDATE_HEALTH_TIMEOUT_MS;
    this.pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
    this.progress = deps.progress ?? NO_PROGRESS;
  }

  async update(options: DaemonUpdateOptions): Promise<void> {
    const startedAt = this.deps.clock.now();
    let unlock: (() => void) | undefined;
    let from = '0.0.0';
    let target = options.to !== undefined && VersionSchema.safeParse(options.to).success ? options.to : '0.0.0';
    try {
      let daemon = this.deps.lifecycle.installed();
      this.progress.start('Checking for an update');
      const method = classifyInstallMethod(await this.deps.facts.facts(daemon));
      let restored = false;
      let unfinished: StandalonePendingState | undefined;
      if (method.kind === 'standalone' && options.check === true) {
        // `--check` only reads: no lock file, no recovery. It may say that an unfinished update waits.
        unfinished =
          this.deps.standalone.pendingState !== undefined
            ? await this.deps.standalone.pendingState(method.directory)
            : (await this.deps.standalone.pending?.(method.directory)) === true
              ? 'activated'
              : undefined;
      } else if (method.kind === 'standalone') {
        unlock = await this.deps.standalone.lock?.(method.directory);
        restored = (await this.deps.standalone.recover?.(method.directory)) === true;
        daemon = this.deps.lifecycle.installed();
      }
      let plan = planUpdate(method, this.deps);
      let health = await this.deps.lifecycle.probe();
      if (restored && method.kind === 'standalone') {
        const original = await this.deps.standalone.recoveryDaemon?.(method.directory);
        const lifecycle = original === undefined ? this.deps.lifecycle : this.deps.lifecycleForHome(original.home);
        const version = daemon.version;
        if (version === undefined)
          throw new Error('Previous binaries restored, but their version cannot be read; recovery is pending.');
        const wasRunning = original?.running ?? health !== undefined;
        // A daemon the owner started after the crash from the build that never proved itself runs bytes recovery just undid,
        // whatever the journal says about the original: it is moved onto the restored set. A stopped one stays stopped.
        const unverified =
          !wasRunning && original !== undefined && ((await lifecycle.probe())?.version ?? version) !== version;
        if (wasRunning && original !== undefined)
          this.deps.out.warn(
            `Recovery restores the previously running daemon at ${original.home}, even if you stopped it after the crash, because the update journal records its original running state.`,
          );
        if (unverified && original !== undefined)
          this.deps.out.warn(
            `The daemon at ${original.home} was started after the crash from a build that never proved itself, so recovery restarts it on ${version}.`,
          );
        // The recorded home is the one recovery works on and the one the way out names, whatever home this command runs in.
        const recorded = original?.home ?? this.deps.home;
        // A retry finishes once the recorded home's daemon already reports the restored version: it is not restarted again.
        if ((wasRunning || unverified) && (await lifecycle.probe())?.version !== version) {
          try {
            await lifecycle.restart();
          } catch (error: unknown) {
            throw new Error(
              `Previous binaries restored, but the daemon did not restart: ${errorText(error)}; recovery is pending. ${this.#recoveryWayOut(version, recorded)}`,
            );
          }
          if (!(await this.#serves(version, lifecycle)))
            throw new Error(
              `Previous binaries restored, but the daemon did not report ${version}; recovery is pending. ${this.#recoveryWayOut(version, recorded)}`,
            );
        }
        await this.deps.standalone.completeRecovery?.(method.directory);
        health = await this.deps.lifecycle.probe();
      }
      // After an old set was put back, what runs may be the unverified build; the installed files are what an update replaces.
      const current = method.kind === 'standalone' ? daemon.version : (health?.version ?? daemon.version);
      if (current === undefined) {
        if (options.check === true && unfinished !== undefined) {
          this.#reportCheck(
            daemon,
            method,
            plan,
            undefined,
            { failure: `cannot tell which version ${daemon.path} is; it did not answer --version` },
            options.json === true,
            unfinished,
          );
          return;
        }
        throw new DaemonUpdateRefusedError(`cannot tell which version ${daemon.path} is; it did not answer --version`);
      }
      from = current;
      // An install that FOLLOWS A BRANCH is judged by revision, not by release: the release list is never asked.
      const followed =
        method.kind === 'nix-profile' && options.to === undefined
          ? await this.deps.packages.nixFollowed(
              releaseFlakeReference(),
              method.element,
              await this.deps.lifecycle.launchedStorePaths(daemon.path),
            )
          : undefined;
      if (followed !== undefined) {
        const base = {
          daemon,
          method,
          plan,
          current,
          running: health !== undefined,
          startedAt,
          ...(health?.pid === undefined ? {} : { priorPid: health.pid }),
        };
        await this.#updateBranch(base, followed, options, version => {
          target = version;
        });
        return;
      }
      const latest = await this.#latest(options.to, current);
      // What the update would install decides whether this install can verify it (a test build is unsigned).
      const planned = 'release' in latest ? latest.release.version : undefined;
      plan = planUpdate(method, { ...this.deps, target: planned });
      this.progress.succeed();
      if (options.check === true) {
        this.#reportCheck(daemon, method, plan, current, latest, options.json === true, unfinished);
        return;
      }
      if ('failure' in latest) {
        const message =
          this.#cannotPin(method) && options.major !== true && options.to === undefined
            ? this.#managerRefusal(method, current, current, latest.failure)
            : latest.failure;
        throw new DaemonUpdateRefusedError(message);
      }
      target = latest.release.version;
      if (
        method.kind === 'homebrew' &&
        method.cask === `${releaseTapName()}/${this.deps.product}@4` &&
        (options.major === true || options.to !== undefined) &&
        isNewerMajorVersion('4.0.0', target)
      ) {
        throw new DaemonUpdateRefusedError(
          `The ${this.deps.product}@4 package stays on v4. To move to ${target.split('.').slice(0, 2).join('.')} after preparing the home, run: brew uninstall --cask ${this.deps.product}@4 && brew install --cask ${releaseTapName()}/${this.deps.product}`,
        );
      }
      let intent: UpdateIntent = { daemon, method, plan, current, target, running: health !== undefined, startedAt };
      // Refuse a known newer major immediately. The @4 cask may still have a v4 patch to offer.
      if (options.to !== undefined || method.kind !== 'homebrew' || !method.cask.endsWith('@4'))
        this.#guardTarget(intent, options);
      if (this.#cannotPin(method) && compareVersions(target, current) === 1) {
        intent = await this.#prepareManager(intent, options);
        target = intent.target;
      }
      const outcome = await this.#apply(intent, options);
      await this.#finish(options, { from, target, ...outcome });
    } catch (error: unknown) {
      // A refusal and a failure end the same way: one sentence, a non-zero exit, and the report.
      await this.#finish(options, { from, target, outcome: 'failed', message: errorText(error) });
    } finally {
      unlock?.();
    }
  }

  async #latest(
    to: string | undefined,
    current: string,
  ): Promise<{ readonly release: LatestRelease } | { readonly failure: string }> {
    if (to !== undefined) {
      if (!VersionSchema.safeParse(to).success) return { failure: `${to} is not a version` };
      return {
        release: { version: to, url: `https://github.com/${RELEASE_SLUG}/releases/tag/v${to}` },
      };
    }
    const answer = await this.deps.latest.latest(current);
    if (answer.kind === 'failed') return { failure: `could not learn the latest release: ${answer.reason}` };
    return { release: answer.release };
  }

  #guardTarget(intent: UpdateIntent, options: DaemonUpdateOptions): void {
    if (options.major === true || !isNewerMajorVersion(intent.current, intent.target)) return;
    const reason = this.#majorUpdateMessage(intent.current, intent.target);
    throw new DaemonUpdateRefusedError(
      this.#cannotPin(intent.method)
        ? this.#managerRefusal(intent.method, intent.current, intent.target, reason)
        : reason,
    );
  }

  /** Resolve the exact manager source before any prompts or host installation. */
  async #prepareManager(intent: UpdateIntent, options: DaemonUpdateOptions): Promise<UpdateIntent> {
    const { method } = intent;
    const packages = this.deps.packages;
    let artifact: NonNullable<UpdateIntent['artifact']>;
    if (method.kind === 'homebrew') {
      const tap = releaseTapName();
      if (options.json !== true)
        this.deps.out.warn(`refreshing the Homebrew tap ${tap} so brew can see ${intent.target} (brew update)`);
      const refreshed = await packages.brewRefresh(tap, releaseTapUrl(), stepObserver(this.progress, intent.target));
      if (refreshed.code !== 0)
        throw new DaemonUpdateRefusedError(
          failedCommand('brew update', refreshed.stderr, refreshed.code, this.#brewRecovery(method.cask)).message,
        );
      const found = await packages.brewCaskVersion(method.cask);
      if ('failure' in found)
        throw new DaemonUpdateRefusedError(this.#managerRefusal(method, intent.current, intent.target, found.failure));
      artifact = found;
    } else {
      const found = await packages.nixResolve(
        releaseFlakeReference(),
        method.kind === 'nix-profile' ? method.element : undefined,
      );
      if ('failure' in found)
        throw new DaemonUpdateRefusedError(this.#managerRefusal(method, intent.current, intent.target, found.failure));
      artifact = { version: found.version, nix: found };
    }
    if (!VersionSchema.safeParse(artifact.version).success)
      throw new DaemonUpdateRefusedError(
        this.#managerRefusal(method, intent.current, intent.target, 'could not parse the package source version'),
      );
    this.#guardTarget({ ...intent, target: artifact.version }, options);
    return { ...intent, artifact, target: options.to === undefined ? artifact.version : intent.target };
  }

  /**
   * `fy update` for a nix profile element that follows a branch (`github:<owner>/<repo>/<branch>` or
   * `git+https://github.com/<owner>/<repo>?ref=<branch>`).
   *
   * The newest commit of the branch is asked of git (which also proves the name is a branch) and compared with the
   * revision the element holds. The same revision is "up to date": but a daemon still running another build (the entry
   * was moved by hand, or an update stopped before its restart) is restarted, with proof. A different revision is
   * BUILT first, without touching the profile, and its version read (a newer major is refused as ever, an older major
   * always); then the usual questions and guards; then the element is moved by one `nix profile upgrade`, which keeps
   * its branch source and attribute. The restart is proved by a new serving process of the judged build, because the
   * version number may be the same before and after.
   */
  async #updateBranch(
    base: Omit<UpdateIntent, 'target'>,
    followed: NixBranchFollow | { readonly failure: string },
    options: DaemonUpdateOptions,
    settle: (target: string) => void,
  ): Promise<void> {
    const { current, method } = base;
    const packages = this.deps.packages;
    settle(current);
    const judged = await this.#judgeBranch(followed);
    const serving =
      judged.kind === 'same' && base.running
        ? await this.#servingBuild(base.daemon.path, judged.follow, judged.follow.held)
        : undefined;
    this.progress.succeed();
    if (options.check === true) {
      this.#reportBranchCheck(base, judged, serving, options.json === true);
      return;
    }
    if (judged.kind === 'failed') throw this.#branchRefusal(current, judged.reason);
    const { follow } = judged;
    const { ref, held } = follow;
    if (judged.kind === 'same') {
      const intent: UpdateIntent = { ...base, target: current };
      if (serving?.kind === 'stale') {
        await this.#finish(options, {
          from: current,
          target: current,
          ...(await this.#restartStale(intent, follow, serving.proof, options)),
        });
        return;
      }
      // What serves could not be proved to be what the profile holds: that is not a success.
      if (serving?.kind === 'unknown') {
        await this.#finish(options, {
          from: current,
          target: current,
          outcome: 'failed',
          message: `${this.deps.daemonName} ${current}: your profile holds ${ref} ${shortRevision(held)}, but ${serving.why}, so it could not be proved that the running daemon is that build; run ${this.deps.clientName} daemon restart`,
        });
        return;
      }
      const said = `${this.deps.daemonName} ${current} is up to date with ${ref} (${shortRevision(held)})`;
      await this.#finish(options, {
        from: current,
        target: current,
        ...(await this.#refreshDefinition(intent, options, said)),
      });
      return;
    }
    // BUILD FIRST: a build that fails, or yields no readable version, changes nothing.
    const revision = judged.revision;
    this.progress.start(`Building ${ref} ${shortRevision(revision)}`);
    // A build never switches the profile or prepares one: those steps are told once, by the move.
    const buildSteps = stepObserver(this.progress, shortRevision(revision));
    const built = await packages.nixBranchBuild(follow, revision, activity => {
      if (activity.phase !== 'preparing' && activity.phase !== 'switching') buildSteps(activity);
    });
    if ('failure' in built) throw this.#branchRefusal(current, built.failure);
    const target = this.deps.lifecycle.versionOf(`${built.outPath}/bin/${this.deps.daemonName}`);
    if (target === undefined || !VersionSchema.safeParse(target).success)
      throw this.#branchRefusal(
        current,
        `could not read the version of the built ${this.deps.daemonName}; nothing was changed`,
      );
    // The program the built `fyd` resolves into: the build output may be a bundle that only links to it, so the
    // resolved executable is the identity, the same one the profile and /proc are read as.
    const program = this.deps.lifecycle.programOf(`${built.outPath}/bin/${this.deps.daemonName}`);
    if (program === undefined && this.deps.lifecycle.readsPrograms())
      throw this.#branchRefusal(
        current,
        `could not resolve the program of the built ${this.deps.daemonName}, so it could not be proved after the restart; nothing was changed`,
      );
    const builtAt = await packages.nixBranchCommitTime(follow, revision);
    if (builtAt === undefined)
      throw this.#branchRefusal(
        current,
        `could not read the commit time of ${shortRevision(revision)}, so the new build could not be proved after the restart; nothing was changed`,
      );
    this.progress.succeed();
    settle(target);
    if (isNewerMajorVersion(target, current))
      throw this.#branchRefusal(
        current,
        `${ref} now holds ${target}, an older major than the ${current} you run, and this install never moves back to an older major`,
      );
    if (options.major !== true && isNewerMajorVersion(current, target))
      throw new DaemonUpdateRefusedError(this.#majorUpdateMessage(current, target));
    const locked: LockedNixTarget = {
      source: follow.source,
      reference: revisionReference(follow, revision),
      version: target,
      profile: follow.profile,
      branch: {
        kind: follow.kind,
        base: follow.base,
        ref,
        revision,
        held,
        link: follow.link,
        launched: follow.launched,
      },
    };
    const priorBuild = await this.deps.lifecycle.servingBuild();
    const priorProgram = this.deps.lifecycle.programOf(base.daemon.path);
    // A daemon that does not run the program the profile holds would make a way back ambiguous: reconcile first. Where
    // programs can be read (Linux) one that cannot be read is not proved either.
    if (base.running && this.deps.lifecycle.readsPrograms()) {
      const running = await this.deps.lifecycle.servingProgram();
      if (priorProgram === undefined || running === undefined)
        throw this.#branchRefusal(
          current,
          `could not read which program the running ${this.deps.daemonName} is, so a way back could not be proved; run ${this.deps.clientName} daemon restart, then update again; nothing was changed`,
        );
      if (running !== priorProgram)
        throw this.#branchRefusal(
          current,
          `the running ${this.deps.daemonName} is not the program your profile holds now (the profile was changed without a restart); run ${this.deps.clientName} daemon restart first, then update again; nothing was changed`,
        );
    }
    const intent: UpdateIntent = {
      ...base,
      target,
      artifact: { version: target, nix: locked },
      // The program the BUILD STEP gave, captured before the move: it is never derived again from the profile afterwards.
      branch: { ref, revision, held, builtAt, ...(program === undefined ? {} : { program }) },
      ...(priorBuild === undefined ? {} : { priorBuild }),
      ...(priorProgram === undefined ? {} : { priorProgram }),
    };
    if (intent.running) await this.#passMidTurn(options);
    await this.#ask(
      `Update ${this.deps.daemonName} to ${ref} ${shortRevision(revision)} (version ${target}, now at ${shortRevision(held)}) via ${describeInstallMethod(method)}?`,
      options,
    );
    const applied = await this.#upgradeStepped(intent, options);
    const outcome =
      applied.kind === 'failed'
        ? ({ outcome: 'failed', message: applied.message } as const)
        : await this.#prove(intent, applied, options);
    await this.#finish(options, { from: current, target, ...outcome });
  }

  #branchRefusal(current: string, reason: string): DaemonUpdateRefusedError {
    return new DaemonUpdateRefusedError(`${reason}${reason.endsWith('.') ? '' : '.'} Your daemon stays on ${current}.`);
  }

  /** Ask git for the branch's newest commit, and say whether it is the one the element holds. Reads no VERSION, builds nothing. */
  async #judgeBranch(followed: NixBranchFollow | { readonly failure: string }): Promise<BranchJudgement> {
    if ('failure' in followed) return { kind: 'failed', reason: followed.failure };
    const head = await this.deps.packages.nixBranchHead(followed);
    if ('failure' in head) return { kind: 'failed', reason: head.failure };
    if (head.revision === followed.held) return { kind: 'same', follow: followed };
    return { kind: 'moved', follow: followed, revision: head.revision };
  }

  /**
   * Whether the running daemon is the one the profile holds. IDENTITY IS THE PROGRAM: the store package the installed
   * `fyd` resolves into against the one the serving process runs (Linux: `/proc/<pid>/exe`). Where that cannot be read
   * (macOS) it falls back to the build's commit time, which is weaker (two commits can share a second, and `#preview` and
   * `#v5` of one commit share it too). Neither readable: unknown, which is not a success.
   */
  async #servingBuild(path: string, follow: NixBranchFollow, revision: string): Promise<ServingBuild> {
    const installed = this.deps.lifecycle.programOf(path);
    if (this.deps.lifecycle.readsPrograms()) {
      // Where programs can be read, a timestamp is never the identity: unreadable is unproved, not "up to date".
      const running = await this.deps.lifecycle.servingProgram();
      if (installed === undefined || running === undefined)
        return {
          kind: 'unknown',
          why: `the program that runs (${running === undefined ? 'the serving process' : 'the installed one'}) cannot be read`,
        };
      return installed === running ? { kind: 'current' } : { kind: 'stale', proof: { program: installed } };
    }
    const builtAt = await this.deps.packages.nixBranchCommitTime(follow, revision);
    if (builtAt === undefined)
      return {
        kind: 'unknown',
        why: `the program that runs cannot be read and the commit time of ${shortRevision(revision)} cannot either`,
      };
    const serving = await this.deps.lifecycle.servingBuild();
    if (serving === undefined)
      return {
        kind: 'unknown',
        why: 'the program that runs cannot be read and the running daemon does not say which build it is',
      };
    return serving === builtAt ? { kind: 'current' } : { kind: 'stale', proof: { build: builtAt } };
  }

  /** The entry is at the branch's newest commit but another build serves: restart it, after the usual questions, and prove the build. */
  async #restartStale(
    intent: UpdateIntent,
    follow: NixBranchFollow,
    identity: Pick<ServingProof, 'program' | 'build'>,
    options: DaemonUpdateOptions,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    const name = this.deps.daemonName;
    await this.#passMidTurn(options);
    await this.#ask(
      `Restart ${name}? Your profile already holds ${follow.ref} ${shortRevision(follow.held)}, but the running ${name} is not that build.`,
      options,
    );
    // Majors both ways before ANY restart: a newer one needs `--major`, an older one is refused whatever is passed.
    const installed = this.#guardInstalled(intent, intent.daemon.path, options);
    this.#guardOlderMajor(intent, installed);
    this.#guardRestart(intent, intent.daemon.path, options);
    const ferretsKeepRunning = await this.#midTurn();
    try {
      await this.deps.lifecycle.restart({ ferretsKeepRunning });
    } catch (error: unknown) {
      return { outcome: 'failed', message: `the restart of ${name} failed: ${errorText(error)}` };
    }
    const proof: ServingProof = { ...identity, ...(intent.priorPid === undefined ? {} : { notPid: intent.priorPid }) };
    if (installed === undefined || !(await this.#serves(installed, this.deps.lifecycle, proof)))
      return {
        outcome: 'failed',
        message: `${name} was restarted, but it does not serve ${follow.ref} ${shortRevision(follow.held)} (a new process running that program or build) within ${String(Math.round(this.healthTimeoutMs / 1_000))}s; see ${this.deps.clientName} daemon logs`,
      };
    return {
      outcome: 'succeeded',
      message: `${name} restarted: it ran another build than ${follow.ref} ${shortRevision(follow.held)}, and now serves that build (version ${installed})`,
    };
  }

  #reportBranchCheck(
    base: Omit<UpdateIntent, 'target'>,
    judged: BranchJudgement,
    serving: ServingBuild | undefined,
    json: boolean,
  ): void {
    const { daemon, method, plan, current } = base;
    const moved = judged.kind === 'moved' ? judged : undefined;
    const restartNeeded = serving?.kind === 'stale';
    if (json) {
      this.deps.out.success(
        JSON.stringify(
          {
            daemon: daemon.path,
            current,
            method,
            plan,
            latest: null,
            available: moved !== undefined || restartNeeded,
            ...(judged.kind === 'failed'
              ? { failure: judged.reason }
              : {
                  branch: {
                    ref: judged.follow.ref,
                    held: judged.follow.held,
                    newest: moved === undefined ? judged.follow.held : moved.revision,
                    ...(restartNeeded ? { restartNeeded: true } : {}),
                  },
                }),
          },
          null,
          2,
        ),
      );
      return;
    }
    const lines = [`${this.deps.daemonName} ${current}, installed via ${describeInstallMethod(method)}`];
    if (judged.kind === 'failed') lines.push(`latest: unknown (${judged.reason})`);
    else if (moved === undefined) {
      lines.push(`up to date with ${judged.follow.ref} (${shortRevision(judged.follow.held)})`);
      if (serving?.kind === 'stale')
        lines.push(
          `the running daemon is not the build your profile holds: ${this.deps.clientName} update restarts it`,
        );
      else if (serving?.kind === 'unknown')
        lines.push(`${serving.why}: if it is not that build, run ${this.deps.clientName} daemon restart`);
    } else
      lines.push(
        `update available: ${judged.follow.ref} moved ${shortRevision(judged.follow.held)} → ${shortRevision(moved.revision)} (its version is read by building it, when you update)`,
      );
    // Said only when there is something to do: nothing under "up to date", and a restart is called a restart.
    if (judged.kind !== 'same') lines.push(...renderPlan(plan, this.deps.clientName));
    else if (serving?.kind === 'stale') lines.push(`to restart: ${this.deps.clientName} update`);
    this.deps.out.success(lines.join('\n'));
  }

  #reportCheck(
    daemon: InstalledDaemonBinary,
    method: InstallMethod,
    plan: UpdatePlan,
    current: string | undefined,
    latest: { readonly release: LatestRelease } | { readonly failure: string },
    json: boolean,
    unfinished: StandalonePendingState | undefined,
  ): void {
    const release = 'release' in latest ? latest.release : undefined;
    const available = current !== undefined && isUpdateAvailable(current, release);
    if (json) {
      this.deps.out.success(
        JSON.stringify(
          {
            daemon: daemon.path,
            current: current ?? null,
            method,
            plan,
            latest: release ?? null,
            available,
            ...(unfinished === undefined ? {} : { unfinishedUpdate: true, unfinishedUpdateState: unfinished }),
            ...('failure' in latest ? { failure: latest.failure } : {}),
          },
          null,
          2,
        ),
      );
      return;
    }
    const lines = [`${this.deps.daemonName} ${current ?? 'unknown'}, installed via ${describeInstallMethod(method)}`];
    if (release === undefined) lines.push(`latest: unknown (${'failure' in latest ? latest.failure : ''})`);
    else if (current !== undefined && isNewerMajorVersion(current, release.version))
      lines.push(this.#majorUpdateMessage(current, release.version));
    else if (available) lines.push(`update available: ${current} → ${release.version} (${release.url})`);
    else if (current !== undefined && compareVersions(current, release.version) === 1)
      lines.push(`newest release: ${release.version}, older than yours`);
    else lines.push(`up to date (latest is ${release.version})`);
    if (unfinished !== undefined) {
      const next =
        unfinished === 'restored'
          ? 'the previous binaries are restored; daemon reconciliation is still pending'
          : unfinished === 'unreadable'
            ? 'the journal is unreadable; recovery cannot yet be determined'
            : `the next ${this.deps.clientName} update puts the previous binaries back first and reconciles the daemon (${unfinished})`;
      lines.push(`an unfinished update waits: ${next} (this check changed nothing)`);
    }
    lines.push(...renderPlan(plan, this.deps.clientName));
    this.deps.out.success(lines.join('\n'));
  }

  async #apply(
    intent: UpdateIntent,
    options: DaemonUpdateOptions,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    this.#guardTarget(intent, options);
    if (compareVersions(intent.target, intent.current) !== 1) return await this.#refreshDefinition(intent, options);
    if (intent.plan.kind === 'manual') {
      throw new DaemonUpdateRefusedError(
        [`${intent.plan.explanation}`, ...renderPlan(intent.plan, this.deps.clientName)].join('\n'),
      );
    }
    if (intent.plan.kind === 'switch' && !(await this.#consentToSwitch(intent.plan.explanation, options))) {
      throw new DaemonUpdateRefusedError(
        [
          intent.plan.explanation,
          ...renderPlan(intent.plan, this.deps.clientName),
          `or run ${this.deps.clientName} update --switch-to-profile`,
        ].join('\n'),
      );
    }
    if (intent.running) await this.#passMidTurn(options);
    await this.#confirm(intent, options);
    const applied = await this.#upgradeStepped(intent, options);
    if (applied.kind === 'failed') return { outcome: 'failed', message: applied.message };
    return await this.#prove(intent, applied, options);
  }

  #cannotPin(method: InstallMethod): boolean {
    return method.kind === 'homebrew' || method.kind === 'nix-profile' || method.kind === 'nix-shell';
  }

  #managerRefusal(method: InstallMethod, current: string, target: string, reason: string): string {
    const major = current.split('.')[0];
    const safeTarget = isNewerMajorVersion(current, target) ? current : target;
    // Only v4 has a pinned cask (`${product}@4`); a later major has none, so Homebrew names no way back.
    const route =
      method.kind === 'homebrew'
        ? major === '4'
          ? `brew install --cask ${releaseTapName()}/${this.deps.product}@4`
          : undefined
        : `nix profile install github:${RELEASE_SLUG}/v${safeTarget}`;
    const stays = reason.includes(`Your daemon stays on ${current}.`) ? '' : ` Your daemon stays on ${current}.`;
    const tail = route === undefined ? '' : ` To stay on v${major}, run: ${route}`;
    return `${reason}${reason.endsWith('.') ? '' : '.'}${stays}${tail}`;
  }

  #majorUpdateMessage(current: string, target: string): string {
    const notes = `https://github.com/${RELEASE_SLUG}/releases/tag/v${target}`;
    return `${target} is the next major version, not a plain update: it comes with its own steps. Read that release's notes first: ${notes}. Your daemon stays on ${current}. --major allows the move.`;
  }

  async #consentToSwitch(explanation: string, options: DaemonUpdateOptions): Promise<boolean> {
    if (options.switchToProfile === true) return true;
    if (!this.deps.interactive()) return false;
    this.deps.out.warn(explanation);
    return isYes(await this.deps.prompt.ask('Switch to a nix profile install now? [y/N]'));
  }

  /** Ferrets mid-turn keep running through the restart: say so, or wait for idle when asked to. */
  async #passMidTurn(options: DaemonUpdateOptions): Promise<void> {
    await passMidTurn(
      {
        midTurn: async () => {
          // Only asked while the daemon is up: a view that is not there is a count that could not be read.
          const view = await this.deps.updateView.view();
          if (view === undefined) throw new MidTurnUnreadableError();
          return view.midTurn;
        },
        sleep: ms => this.deps.clock.sleep(ms),
        warn: line => this.deps.out.warn(line),
      },
      options.whenIdle === true,
      'updating',
    );
  }

  async #midTurn(): Promise<number> {
    return (await this.deps.updateView.view())?.midTurn ?? 0;
  }

  /**
   * An up-to-date daemon can still be running under a definition that needs rewriting: one written by
   * an older client, then respawned by its manager onto a newer executable, never passes through the
   * restart that would rewrite it. `status` tells that person to run `update`, so `update` is where it
   * is fixed — behind the same consent an update asks for, because the fix is a restart.
   *
   * A daemon that is not running is left alone: the next start rewrites the definition anyway.
   */
  async #refreshDefinition(
    intent: UpdateIntent,
    options: DaemonUpdateOptions,
    said?: string,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    const upToDate = said ?? `${this.deps.daemonName} ${intent.current} is already up to date`;
    const stale = await this.deps.lifecycle.staleDefinition();
    if (stale === undefined) return { outcome: 'succeeded', message: upToDate };
    if (!intent.running) {
      return { outcome: 'succeeded', message: `${upToDate}; its service definition is rewritten when it next starts` };
    }
    await this.#passMidTurn(options);
    await this.#ask(`Restart ${this.deps.daemonName} to rewrite its service definition (${stale})?`, options);
    this.#guardRestart(intent, intent.daemon.path, options);
    await this.deps.lifecycle.restart();
    return {
      outcome: 'succeeded',
      message: `${upToDate}; restarted it under a rewritten service definition (${stale})`,
    };
  }

  async #confirm(intent: UpdateIntent, options: DaemonUpdateOptions): Promise<void> {
    await this.#ask(
      `Update ${this.deps.daemonName} ${intent.current} → ${intent.target} via ${describeInstallMethod(intent.method)}?`,
      options,
    );
  }

  async #ask(question: string, options: DaemonUpdateOptions): Promise<void> {
    if (options.yes === true) return;
    if (!this.deps.interactive())
      throw new DaemonUpdateRefusedError(`${question} Pass --yes to confirm off a terminal`);
    if (!isYes(await this.deps.prompt.ask(`${question} [y/N]`))) {
      throw new DaemonUpdateRefusedError('update cancelled; nothing changed');
    }
  }

  /** What a person does when recovery cannot restart the daemon: the next run finishes it once a daemon serves the restored version. */
  #recoveryWayOut(version: string, home: string): string {
    const client = this.deps.clientName;
    // The daemon being recovered is the journal's, which may not be this command's home: name it, quoted for a shell.
    const at = `FY_HOME=${/^[\w@%+=:,./-]+$/u.test(home) ? home : `'${home.replaceAll("'", "'\\''")}'`}`;
    return `To get out: look at \`${at} ${client} daemon logs\`, start ${this.deps.daemonName} yourself (\`${at} ${client} daemon restart\`) until it reports ${version}, then run ${client} update again; it finishes the recovery.`;
  }

  /** The exact commands that recover a Homebrew install by hand, for every message that says it failed. */
  #brewRecovery(cask: string): string {
    const tap = releaseTapName();
    const client = this.deps.clientName;
    return `To recover by hand run: brew update && brew upgrade --cask ${cask} && ${client} daemon restart; if the tap is wedged: brew untap ${tap} && brew tap ${tap} ${releaseTapUrl()} && brew reinstall --cask ${cask}`;
  }

  /** `#upgrade`, with its steps settled whichever way it ended. */
  async #upgradeStepped(intent: UpdateIntent, options: DaemonUpdateOptions): Promise<Applied> {
    try {
      const applied = await this.#upgrade(intent, options);
      if (applied.kind === 'applied') this.progress.succeed();
      else this.progress.fail();
      return applied;
    } catch (error: unknown) {
      this.progress.fail();
      throw error;
    }
  }

  /** Run the method's own upgrade. Answers how to undo it, or why it did not happen. */
  async #upgrade(intent: UpdateIntent, options: DaemonUpdateOptions): Promise<Applied> {
    const { method, daemon } = intent;
    const packages = this.deps.packages;
    switch (method.kind) {
      case 'homebrew': {
        const recovery = this.#brewRecovery(method.cask);
        // Consent / --when-idle may have waited. Read local metadata again, never refresh it here.
        const found = await packages.brewCaskVersion(method.cask);
        if ('failure' in found)
          throw new DaemonUpdateRefusedError(
            this.#managerRefusal(method, intent.current, intent.target, found.failure),
          );
        this.#guardTarget({ ...intent, target: found.version }, options);
        if (found.version !== intent.artifact?.version)
          throw new DaemonUpdateRefusedError(
            'the local Homebrew cask changed while waiting; no upgrade or restart ran. Run the update again',
          );
        const observe = stepObserver(this.progress, intent.target);
        const outcome = await packages.brewUpgrade(method.cask, observe);
        if (outcome.code !== 0) {
          return failedCommand(`brew upgrade --cask ${method.cask}`, outcome.stderr, outcome.code, recovery);
        }
        return {
          kind: 'applied',
          daemonPath: daemon.path,
          undo: () =>
            Promise.resolve(`Homebrew keeps no previous version, so this could not be rolled back. ${recovery}`),
        };
      }
      case 'nix-profile': {
        const nix = intent.artifact?.nix;
        if (intent.branch !== undefined && nix !== undefined) {
          const moved = await packages.nixBranchUpgrade(
            method.element,
            nix,
            stepObserver(this.progress, shortRevision(intent.branch.revision)),
          );
          const generation = moved.generation;
          // The adapter's own sentences say what state the profile is in, so no "nothing changed" is added here.
          if (moved.code !== 0 || generation === undefined)
            return {
              kind: 'failed',
              message: `nix profile upgrade ${method.element} failed: ${lastLines(moved.stderr, 4) ?? `exit ${String(moved.code)}`}`,
            };
          return {
            kind: 'applied',
            daemonPath: daemon.path,
            undo: async () => {
              const back = await packages.nixBranchRollback(generation);
              return back.code === 0
                ? undefined
                : `the profile could not be put back (${lastLine(back.stderr) ?? `exit ${String(back.code)}`}); run nix profile rollback --profile ${generation.link} --to ${String(generation.before)}`;
            },
          };
        }
        const outcome = await packages.nixProfileUpgrade(
          method.element,
          nix,
          stepObserver(this.progress, intent.target),
        );
        if (outcome.code !== 0) {
          return failedCommand(`nix profile upgrade ${method.element}`, outcome.stderr, outcome.code);
        }
        return {
          kind: 'applied',
          daemonPath: daemon.path,
          undo: async () => {
            const back = await packages.nixProfileRollback();
            return back.code === 0
              ? undefined
              : `nix profile rollback failed: ${lastLine(back.stderr) ?? `exit ${String(back.code)}`}`;
          },
        };
      }
      case 'standalone': {
        const staged = await this.deps.standalone.stage(
          intent.target,
          method.directory,
          stepObserver(this.progress, intent.target),
        );
        if ('refused' in staged) return { kind: 'failed', message: staged.refused };
        this.progress.start('Swapping in the new binaries');
        // A swap owns its attempt's undo; a refused preflight must never undo an earlier successful install.
        await this.deps.standalone.swap(staged, { running: intent.running, home: this.deps.home });
        return {
          kind: 'applied',
          daemonPath: daemon.path,
          undo: async () => {
            await this.deps.standalone.rollback(method.directory);
            return undefined;
          },
          // Only a verified activation is final; until then a crash leaves the journal for the next run to undo.
          commit: async () => {
            await this.deps.standalone.commit?.(method.directory);
          },
        };
      }
      default: {
        // Only `nix-shell` reaches here: every other method is `manual`, refused before this.
        this.progress.start('Installing into the nix profile');
        const switched = await this.deps.switcher.install(intent.artifact?.nix, true);
        if ('failure' in switched) return { kind: 'failed', message: switched.failure };
        return {
          kind: 'applied',
          daemonPath: switched.path,
          undo: async () => {
            if (intent.running) {
              this.#guardRestart(intent, daemon.path, options);
              await this.deps.lifecycle.installAt(daemon.path);
            }
            return undefined;
          },
        };
      }
    }
  }

  #guardRestart(intent: UpdateIntent, path: string, options: DaemonUpdateOptions): void {
    const installed = this.#guardInstalled(intent, path, options);
    if (installed === undefined || !VersionSchema.safeParse(installed).success)
      throw new DaemonUpdateRefusedError(`cannot read the installed version at ${path}; refusing to restart`);
  }

  /** Check fresh executable bytes immediately before every restart, including definition repair. */
  /** An installed daemon of an older major than the one that runs is never started on this home, whatever `--major` says. */
  #guardOlderMajor(intent: UpdateIntent, installed: string | undefined): void {
    if (installed !== undefined && isNewerMajorVersion(installed, intent.current))
      throw new DaemonUpdateRefusedError(
        `The installed ${this.deps.daemonName} is ${installed}, an older major than the ${intent.current} that runs. No restart ran; ${intent.running ? 'the running daemon was left up' : 'the daemon remains stopped'}. An older major is never started on this home.`,
      );
  }

  #guardInstalled(intent: UpdateIntent, path: string, options: DaemonUpdateOptions): string | undefined {
    const installed = this.deps.lifecycle.versionOf(path);
    if (intent.branch !== undefined) this.#guardOlderMajor(intent, installed);
    if (installed !== undefined && options.major !== true && isNewerMajorVersion(intent.current, installed)) {
      // Only v4 has a pinned cask (`${product}@4`); for a later major Homebrew keeps no way back, so name the release.
      const pinned = intent.current.split('.')[0] === '4';
      const recovery =
        intent.method.kind === 'homebrew'
          ? pinned
            ? `brew uninstall --cask ${this.deps.product} && brew install --cask ${releaseTapName()}/${this.deps.product}@4 && ${this.deps.clientName} daemon restart`
            : `brew uninstall --cask ${this.deps.product}, then install ${intent.current} again from https://github.com/${RELEASE_SLUG}/releases/tag/v${intent.current} and run ${this.deps.clientName} daemon restart`
          : intent.method.kind === 'nix-profile' || intent.method.kind === 'nix-shell'
            ? 'nix profile rollback'
            : 'restore the previous binaries';
      throw new DaemonUpdateRefusedError(
        `The installed ${this.deps.daemonName} is ${installed}, a newer major than ${intent.current}. No restart ran; ${intent.running ? 'the running daemon was left up' : 'the daemon remains stopped'}. Recover with: ${recovery}. --major allows this move.`,
      );
    }
    return installed;
  }

  /** Prove the judged artifact is installed and, when a daemon was running, that it serves. */
  async #prove(
    intent: UpdateIntent,
    applied: Extract<Applied, { kind: 'applied' }>,
    options: DaemonUpdateOptions,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    const name = this.deps.daemonName;
    const installed = this.#guardInstalled(intent, applied.daemonPath, options);
    // Managers must deliver the judged version; standalone releases retain the same-major >= target rule.
    const order = installed === undefined ? undefined : compareVersions(installed, intent.target);
    if (
      installed === undefined ||
      order === undefined ||
      order < 0 ||
      (intent.artifact !== undefined && installed !== intent.artifact.version)
    ) {
      return await this.#rollBack(
        intent,
        applied,
        `the upgrade left ${name} at ${installed ?? 'an unknown version'}, not ${intent.artifact?.version ?? intent.target}`,
        options,
      );
    }
    const newer = installed === intent.target ? '' : ` (newer than the ${intent.target} release you were offered)`;
    const { branch } = intent;
    // On a branch the version may not change, so the message names the revision instead.
    const moved =
      branch === undefined
        ? `${intent.current} → ${installed}${newer}`
        : `${branch.ref} ${shortRevision(branch.held)} → ${shortRevision(branch.revision)}, version ${installed}`;
    // Whether the daemon runs or not, the profile must hold the program that was built before this counts as done.
    const wrongProgram = this.#builtProgramFailure(intent, applied.daemonPath);
    if (wrongProgram !== undefined) return await this.#rollBack(intent, applied, wrongProgram, options);
    if (!intent.running) {
      if (intent.method.kind === 'standalone') {
        try {
          await this.deps.lifecycle.verifyIsolated(applied.daemonPath, installed, this.healthTimeoutMs);
        } catch (error: unknown) {
          return await this.#rollBack(intent, applied, `the serving probe failed: ${errorText(error)}`, options);
        }
      }
      const next =
        applied.daemonPath === intent.daemon.path
          ? `start it with ${this.deps.clientName} daemon start`
          : `run ${this.deps.clientName} daemon install from a new shell to point the service at ${applied.daemonPath}`;
      return await this.#commit(
        applied,
        `${name} updated to ${branch === undefined ? `${installed}${newer}` : `${branch.ref} ${shortRevision(branch.revision)} (version ${installed})`}; it was not running — ${next}`,
      );
    }
    const failure = await this.#restartInto(intent, applied.daemonPath, installed, options);
    if (failure !== undefined) return await this.#rollBack(intent, applied, failure, options);
    const took = formatElapsed(this.deps.clock.now() - intent.startedAt);
    return await this.#commit(applied, `${name} updated ${moved} in ${took}`);
  }

  /** A healthy set is kept even if its final record fails. Retry once, including a publish whose directory sync failed. */
  async #commit(
    applied: Extract<Applied, { kind: 'applied' }>,
    message: string,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    try {
      await applied.commit?.();
    } catch {
      try {
        await applied.commit?.();
      } catch (error: unknown) {
        return {
          outcome: 'failed',
          message: `${message}; installed and healthy, but not recorded: ${errorText(error)}; the next update may first put the old version back`,
        };
      }
    }
    return { outcome: 'succeeded', message };
  }

  /** Restart onto the new executable and wait for it to report the target; answers why not. */
  /** Why the profile does not hold the program that was built, or `undefined` when it does (or no program was proved). */
  #builtProgramFailure(intent: UpdateIntent, daemonPath: string): string | undefined {
    const expected = intent.branch?.program;
    if (expected === undefined || this.deps.lifecycle.programOf(daemonPath) === expected) return undefined;
    return `the profile does not hold the program that was built (${expected}), so ${this.deps.daemonName} was not started on it`;
  }

  async #restartInto(
    intent: UpdateIntent,
    daemonPath: string,
    installed: string,
    options: DaemonUpdateOptions,
  ): Promise<string | undefined> {
    // The profile must hold the program that was BUILT before anything restarts: another change to it in between would
    // otherwise start a different revision of the same version and compare it to itself.
    const wrong = this.#builtProgramFailure(intent, daemonPath);
    if (wrong !== undefined) return wrong;
    try {
      if (daemonPath === intent.daemon.path) {
        const ferretsKeepRunning = await this.#midTurn();
        this.#guardRestart(intent, daemonPath, options);
        await this.deps.lifecycle.restart({ ferretsKeepRunning });
      } else {
        this.#guardRestart(intent, daemonPath, options);
        await this.deps.lifecycle.installAt(daemonPath);
      }
    } catch (error: unknown) {
      if (error instanceof DaemonUpdateRefusedError) throw error;
      return `the new ${this.deps.daemonName} did not start: ${errorText(error)}`;
    }
    // A branch update may keep the version number, so only a new serving process of the judged build proves the restart.
    const proof: ServingProof =
      intent.branch === undefined
        ? {}
        : {
            build: intent.branch.builtAt,
            ...(intent.branch.program === undefined ? {} : { program: intent.branch.program }),
            ...(intent.priorPid === undefined ? {} : { notPid: intent.priorPid }),
          };
    return (await this.#serves(installed, this.deps.lifecycle, proof))
      ? undefined
      : `the new ${this.deps.daemonName} did not report ${installed}${intent.branch === undefined ? '' : ` from a new process built at ${String(intent.branch.builtAt)}`} within ${String(Math.round(this.healthTimeoutMs / 1_000))}s`;
  }

  /**
   * Poll `/healthz` until it reports `version`, or the health deadline passes. With `notPid` the answer must also come
   * from another process than that one, and with `build` the daemon must say it was built at that commit time: the
   * old daemon may report the very same version.
   */
  async #serves(version: string, lifecycle = this.deps.lifecycle, proof: ServingProof = {}): Promise<boolean> {
    const deadline = this.deps.clock.now() + this.healthTimeoutMs;
    const serving = async (): Promise<boolean> => {
      const answer = await lifecycle.probe();
      if (answer?.version !== version) return false;
      if (proof.notPid !== undefined && (answer.pid === undefined || answer.pid === proof.notPid)) return false;
      if (proof.program === undefined && proof.build === undefined) return true;
      // The program is the identity where it can be read, and there an unreadable one is NOT proved. Elsewhere (no
      // `/proc`) the build's commit time is the weaker proof.
      if (lifecycle.readsPrograms())
        return proof.program !== undefined && (await lifecycle.servingProgram()) === proof.program;
      return proof.build !== undefined && (await lifecycle.servingBuild()) === proof.build;
    };
    if (await serving()) return true;
    this.progress.start(`Waiting for ${this.deps.daemonName} to report ${version}`);
    while (true) {
      if (await serving()) {
        this.progress.succeed();
        return true;
      }
      if (this.deps.clock.now() >= deadline) {
        this.progress.fail();
        return false;
      }
      await this.deps.clock.sleep(this.pollMs);
    }
  }

  async #rollBack(
    intent: UpdateIntent,
    applied: Extract<Applied, { kind: 'applied' }>,
    why: string,
    options: DaemonUpdateOptions,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    this.progress.start(`Rolling back to ${intent.current}`);
    const cannot = await applied.undo();
    if (cannot !== undefined) {
      return { outcome: 'failed', message: `${why}; ${cannot} — see ${this.deps.clientName} daemon logs` };
    }
    if (!intent.running) {
      if (intent.method.kind === 'standalone') await this.deps.standalone.completeRecovery?.(intent.method.directory);
      return { outcome: 'rolled-back', message: `${why}; ${intent.current} is back in place` };
    }
    try {
      if (applied.daemonPath === intent.daemon.path) {
        this.#guardRestart(intent, applied.daemonPath, options);
        await this.deps.lifecycle.restart();
      }
    } catch (error: unknown) {
      return {
        outcome: 'failed',
        message: `${why}; rolled back, but ${intent.current} did not start: ${errorText(error)}`,
      };
    }
    // A rolled-back branch daemon must serve the build it served before, not only a version number.
    const back: ServingProof =
      intent.branch === undefined
        ? {}
        : {
            ...(intent.priorProgram === undefined ? {} : { program: intent.priorProgram }),
            ...(intent.priorBuild === undefined ? {} : { build: intent.priorBuild }),
          };
    if (!(await this.#serves(intent.current, this.deps.lifecycle, back))) {
      return {
        outcome: 'failed',
        message: `${why}; rolled back, but ${intent.current} is not serving — see ${this.deps.clientName} daemon logs`,
      };
    }
    if (intent.method.kind === 'standalone') await this.deps.standalone.completeRecovery?.(intent.method.directory);
    return { outcome: 'rolled-back', message: `${why}; rolled back to ${intent.current}, which is serving` };
  }

  async #finish(
    options: DaemonUpdateOptions,
    result: {
      readonly from: string;
      readonly target: string;
      readonly outcome: UpdateOutcome;
      readonly message: string;
    },
  ): Promise<void> {
    const report: UpdateReport = { ...result, finishedAt: instantFromEpochMs(this.deps.clock.now()) };
    if (options.report !== undefined) {
      try {
        await this.deps.reports.writePrivate(options.report, serializeUpdateReport(report));
      } catch (error: unknown) {
        this.deps.out.warn(`could not write the update report to ${options.report}: ${errorText(error)}`);
      }
    }
    if (report.outcome === 'succeeded') this.progress.succeed();
    else this.progress.fail();
    if (options.json === true) this.deps.out.success(JSON.stringify(report, null, 2));
    else if (report.outcome === 'succeeded') this.deps.out.success(`✔ ${report.message}`);
    else this.deps.out.error(report.message);
    if (report.outcome !== 'succeeded') this.deps.out.setExitCode(1);
  }
}

/** A plan's steps, one line each, for a terminal. */
export function renderPlan(plan: UpdatePlan, clientName: string): string[] {
  if (plan.kind === 'self') return [`to update: ${clientName} update`];
  if (plan.steps.length === 0) return [];
  return [
    'steps:',
    ...plan.steps.map(step => `  ${step.command}${step.note === undefined ? '' : `   # ${step.note}`}`),
  ];
}

function failedCommand(
  command: string,
  stderr: string,
  code: number,
  hint?: string,
): Extract<Applied, { kind: 'failed' }> {
  const what = `${command} failed, and nothing changed: ${lastLines(stderr, 3) ?? `exit ${String(code)}`}`;
  return {
    kind: 'failed',
    message: hint === undefined ? what : `${what}. ${hint}`,
  };
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
