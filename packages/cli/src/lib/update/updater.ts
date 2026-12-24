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
import { shortRevision } from './branch-follow.ts';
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
  readonly branch?: { readonly ref: string; readonly revision: string; readonly held: string };
  /** The process that served before the update, when one did: after a restart it is what tells the new daemon from the old. */
  readonly priorPid?: number;
}

/** What asking a followed branch came to. */
type BranchJudgement =
  | { readonly kind: 'same'; readonly follow: NixBranchFollow }
  | {
      readonly kind: 'moved';
      readonly follow: NixBranchFollow;
      readonly revision: string;
      readonly locked: LockedNixTarget;
    }
  | { readonly kind: 'failed'; readonly reason: string; readonly ref?: string };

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
          ? await this.deps.packages.nixFollowed(releaseFlakeReference(), method.element)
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
   * `fy update` for a nix profile element that follows a branch (`github:<owner>/<repo>/<branch>`).
   *
   * The branch is resolved once to a revision and compared with the revision the element holds. The same revision is
   * "up to date" and nothing changes. A different one has its VERSION read and judged (a newer major is refused as
   * ever, an older major always), then goes through the same questions and guards as any update, and the element is
   * moved by `nix profile upgrade`, which keeps its branch source and attribute. The restart is proved by the serving
   * process changing, because the version number may be the same before and after.
   */
  async #updateBranch(
    base: Omit<UpdateIntent, 'target'>,
    followed: NixBranchFollow | { readonly failure: string },
    options: DaemonUpdateOptions,
    settle: (target: string) => void,
  ): Promise<void> {
    const { current, method } = base;
    settle(current);
    const judged = await this.#judgeBranch(followed);
    this.progress.succeed();
    if (options.check === true) {
      this.#reportBranchCheck(base, judged, options.json === true);
      return;
    }
    if (judged.kind === 'failed') throw this.#branchRefusal(current, judged.reason);
    const { ref, held } = judged.follow;
    if (judged.kind === 'same') {
      const intent: UpdateIntent = { ...base, target: current };
      const said = `${this.deps.daemonName} ${current} is up to date with ${ref} (${shortRevision(held)})`;
      await this.#finish(options, {
        from: current,
        target: current,
        ...(await this.#refreshDefinition(intent, options, said)),
      });
      return;
    }
    const target = judged.locked.version;
    settle(target);
    if (isNewerMajorVersion(target, current))
      throw this.#branchRefusal(
        current,
        `${ref} now holds ${target}, an older major than the ${current} you run, and this install never moves back to an older major`,
      );
    if (options.major !== true && isNewerMajorVersion(current, target))
      throw new DaemonUpdateRefusedError(this.#majorUpdateMessage(current, target));
    const intent: UpdateIntent = {
      ...base,
      target,
      artifact: { version: target, nix: judged.locked },
      branch: { ref, revision: judged.revision, held },
    };
    if (intent.running) await this.#passMidTurn(options);
    await this.#ask(
      `Update ${this.deps.daemonName} to ${ref} ${shortRevision(judged.revision)} (version ${target}, now at ${shortRevision(held)}) via ${describeInstallMethod(method)}?`,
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

  /** Ask the branch once; read VERSION only when its revision is not the one the element holds. */
  async #judgeBranch(followed: NixBranchFollow | { readonly failure: string }): Promise<BranchJudgement> {
    if ('failure' in followed) return { kind: 'failed', reason: followed.failure };
    const packages = this.deps.packages;
    const head = await packages.nixBranchHead(followed);
    if ('failure' in head) return { kind: 'failed', reason: head.failure, ref: followed.ref };
    if (head.revision === followed.held) return { kind: 'same', follow: followed };
    const locked = await packages.nixBranchTarget(followed, head.revision);
    if ('failure' in locked) return { kind: 'failed', reason: locked.failure, ref: followed.ref };
    return { kind: 'moved', follow: followed, revision: head.revision, locked };
  }

  #reportBranchCheck(base: Omit<UpdateIntent, 'target'>, judged: BranchJudgement, json: boolean): void {
    const { daemon, method, plan, current } = base;
    const moved = judged.kind === 'moved' ? judged : undefined;
    const available =
      moved !== undefined &&
      !isNewerMajorVersion(moved.locked.version, current) &&
      !isNewerMajorVersion(current, moved.locked.version);
    if (json) {
      this.deps.out.success(
        JSON.stringify(
          {
            daemon: daemon.path,
            current,
            method,
            plan,
            latest: null,
            available,
            ...(judged.kind === 'failed'
              ? { failure: judged.reason }
              : {
                  branch: {
                    ref: judged.follow.ref,
                    held: judged.follow.held,
                    newest: moved === undefined ? judged.follow.held : moved.revision,
                    ...(moved === undefined ? {} : { version: moved.locked.version }),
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
    else if (moved === undefined)
      lines.push(`up to date with ${judged.follow.ref} (${shortRevision(judged.follow.held)})`);
    else if (isNewerMajorVersion(moved.locked.version, current))
      lines.push(
        `${judged.follow.ref} now holds ${moved.locked.version}, an older major than ${current}: this install never moves back`,
      );
    else if (isNewerMajorVersion(current, moved.locked.version))
      lines.push(this.#majorUpdateMessage(current, moved.locked.version));
    else
      lines.push(
        `update available: ${judged.follow.ref} moved ${shortRevision(judged.follow.held)} → ${shortRevision(moved.revision)} (version ${moved.locked.version})`,
      );
    lines.push(...renderPlan(plan, this.deps.clientName));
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
        const outcome =
          intent.branch !== undefined && nix !== undefined
            ? await packages.nixBranchUpgrade(method.element, nix, stepObserver(this.progress, intent.target))
            : await packages.nixProfileUpgrade(method.element, nix, stepObserver(this.progress, intent.target));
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
  #guardInstalled(intent: UpdateIntent, path: string, options: DaemonUpdateOptions): string | undefined {
    const installed = this.deps.lifecycle.versionOf(path);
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
  async #restartInto(
    intent: UpdateIntent,
    daemonPath: string,
    installed: string,
    options: DaemonUpdateOptions,
  ): Promise<string | undefined> {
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
    // A branch update may keep the version number, so only a different serving process proves the restart.
    const notPid = intent.branch === undefined ? undefined : intent.priorPid;
    return (await this.#serves(installed, this.deps.lifecycle, notPid))
      ? undefined
      : `the new ${this.deps.daemonName} did not report ${installed}${notPid === undefined ? '' : ' from a new process'} within ${String(Math.round(this.healthTimeoutMs / 1_000))}s`;
  }

  /**
   * Poll `/healthz` until it reports `version`, or the health deadline passes. With `notPid` the answer must also come
   * from another process than that one: the old daemon may report the very same version.
   */
  async #serves(version: string, lifecycle = this.deps.lifecycle, notPid?: number): Promise<boolean> {
    const deadline = this.deps.clock.now() + this.healthTimeoutMs;
    const serving = async (): Promise<boolean> => {
      const answer = await lifecycle.probe();
      return (
        answer?.version === version && (notPid === undefined || (answer.pid !== undefined && answer.pid !== notPid))
      );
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
    if (!(await this.#serves(intent.current))) {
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
