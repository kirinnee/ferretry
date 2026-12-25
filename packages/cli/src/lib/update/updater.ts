import { decideSpace, spaceNeeded } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  serializeUpdateReport,
  classifyInstallMethod,
  compareVersions,
  describeInstallMethod,
  type InstallMethod,
  isNewerMajorVersion,
  isNoReleaseYetReason,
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
import type { DaemonStartHandle } from '../daemon/ports.ts';
import type { RecordedBind } from '../daemon/restart-bind.ts';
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
  StandalonePendingState,
} from './ports.ts';
import { isYes, lastLine, lastLines, type NixProfileSwitch } from './profile-switch.ts';
import { stepObserver } from './step-observer.ts';
import { copyOfThisUpdate, type IWayBackPort, type WayBackCopy } from './way-back.ts';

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
  /** The copy a new daemon makes before it starts, and the way back to it. Absent: an update counts no room and puts no data back. */
  readonly wayBack?: IWayBackPort;
}

/**
 * The longest a start may work on the home — copying it, or putting a copy back — on top of the health deadline. The
 * clock of that deadline restarts at every sign of life (the copy grows, the put-back moves a step), so this only bounds a
 * start that keeps making progress for ever, and the daemon refuses a copy it has no room for before it writes a byte.
 *
 * Measured (scripts/test/copy-time/measure.ts: the real copy, judged whole with a quick_check of every database, half the
 * bytes in one SQLite file and half in 8 KB json files; a 32-core Intel server with a 968 GB network disk, 25 Dec 2026): 10 MB
 * in 615 files took 0.9 s, 100 MB in 6 108 files 5.5 s, 1 GB in 61 040 files 71 s, with 16 files written and synced side by
 * side (one at a time it was 11 s, 40 s and 370 s). It is the file count that costs (the sync of each), not the bytes. A disk
 * ten times slower still copies the 1 GB home in about 12 minutes, so the cap of 30 is a bound for a start that never ends,
 * not an expected time; a home of that many small files is far larger than a real one, whose bytes are mostly a few big
 * databases. A start that is dead, hung, or has no copy in progress never reaches it: only a work that CHANGES counts.
 */
const WORK_ON_HOME_CAP_MS = 30 * 60 * 1000;

/** What the first restart of an update learned, for its way back. */
interface RestartRecord {
  incumbent: RecordedBind | undefined;
  launched: DaemonStartHandle | undefined;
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
  /** How many stores the running daemon refused before the update; absent when it does not say. */
  readonly refusedBefore?: number | undefined;
}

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
          if ((await this.#serves(version, lifecycle, undefined, undefined, recorded)) === undefined)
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
            ? this.#managerRefusal(method, current, latest.failure)
            : isNoReleaseYetReason(latest.failure, current)
              ? `${latest.failure} Your daemon stays on ${current}.`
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
        // A pinned cask exists only for 4 and 5: for a later major the reader is sent to the release notes.
        const toMajor = target.split('.')[0] ?? '';
        const there =
          toMajor === '5'
            ? `run: brew uninstall --cask ${this.deps.product}@4 && brew install --cask ${releaseTapName()}/${this.deps.product}@5`
            : `read the release notes first: https://github.com/${RELEASE_SLUG}/releases/tag/v${target}`;
        throw new DaemonUpdateRefusedError(
          `The ${this.deps.product}@4 package stays on v4. To move to ${target.split('.').slice(0, 2).join('.')} after preparing the home, ${there}`,
        );
      }
      let intent: UpdateIntent = {
        daemon,
        method,
        plan,
        current,
        target,
        running: health !== undefined,
        startedAt,
        refusedBefore: health?.refusedStores,
      };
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
    if (answer.kind === 'failed')
      return {
        failure: isNoReleaseYetReason(answer.reason, current)
          ? answer.reason
          : `could not learn the latest release: ${answer.reason}`,
      };
    return { release: answer.release };
  }

  #guardTarget(intent: UpdateIntent, options: DaemonUpdateOptions): void {
    if (options.major === true || !isNewerMajorVersion(intent.current, intent.target)) return;
    const reason = this.#majorUpdateMessage(intent.current, intent.target);
    throw new DaemonUpdateRefusedError(
      this.#cannotPin(intent.method) ? this.#managerRefusal(intent.method, intent.current, reason) : reason,
    );
  }

  /**
   * A manager is never started for a package OLDER than what runs, or older than the version asked for: it would
   * install nothing (or something worse) and then report "up to date". A plain cask that already runs 5.x while the
   * cask file says 4.x is told the way to `${product}@5`.
   */
  #guardOlder(intent: UpdateIntent, offered: string, options: DaemonUpdateOptions): void {
    const { method, current, target } = intent;
    const running = compareVersions(offered, current) === -1;
    const asked = options.to !== undefined && compareVersions(offered, target) === -1;
    if (!running && !asked) return;
    const source = method.kind === 'homebrew' ? method.cask : describeInstallMethod(method);
    const major = current.split('.')[0] ?? '';
    const plainCask = method.kind === 'homebrew' && method.cask === `${releaseTapName()}/${this.deps.product}`;
    const way =
      plainCask && major === '5'
        ? ` While 5.x is held, 5.x comes from its own cask: brew uninstall --cask ${this.deps.product} && brew install --cask ${releaseTapName()}/${this.deps.product}@${major} && ${this.deps.clientName} daemon restart`
        : '';
    throw new DaemonUpdateRefusedError(
      `${source} holds ${offered}, which is older than ${running ? `the ${current} that runs` : `the ${target} asked for`}. Nothing was changed.${way}`,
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
        throw new DaemonUpdateRefusedError(this.#managerRefusal(method, intent.current, found.failure));
      artifact = found;
    } else {
      const found = await packages.nixResolve(
        releaseFlakeReference(),
        method.kind === 'nix-profile' ? method.element : undefined,
      );
      if ('failure' in found)
        throw new DaemonUpdateRefusedError(this.#managerRefusal(method, intent.current, found.failure));
      artifact = { version: found.version, nix: found };
    }
    if (!VersionSchema.safeParse(artifact.version).success)
      throw new DaemonUpdateRefusedError(
        this.#managerRefusal(method, intent.current, 'could not parse the package source version'),
      );
    this.#guardOlder(intent, artifact.version, options);
    this.#guardTarget({ ...intent, target: artifact.version }, options);
    return { ...intent, artifact, target: options.to === undefined ? artifact.version : intent.target };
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
    if (release === undefined) {
      const why = 'failure' in latest ? latest.failure : '';
      lines.push(
        current !== undefined && isNoReleaseYetReason(why, current)
          ? `latest: none yet (${why})`
          : `latest: unknown (${why})`,
      );
    } else if (current !== undefined && isNewerMajorVersion(current, release.version))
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
    if (intent.running) await this.#guardRoom();
    if (intent.running) await this.#passMidTurn(options);
    await this.#confirm(intent, options);
    const applied = await this.#upgradeStepped(intent, options);
    if (applied.kind === 'failed') return { outcome: 'failed', message: applied.message };
    return await this.#prove(intent, applied, options);
  }

  /**
   * Room for the copy the new daemon makes before it starts, counted BEFORE anything is swapped with the same function and
   * the same sentence the daemon uses. The new build's stored forms are not known here, so a copy is always counted as
   * needed; the daemon, which does know, may still start without one when its forms are the same.
   */
  async #guardRoom(): Promise<void> {
    const measured = await this.deps.wayBack?.measure(this.deps.home);
    if (measured === undefined) return;
    const decided = decideSpace({ need: spaceNeeded(measured.size), free: measured.free, sameForms: false });
    if (decided.kind === 'refuse') throw new DaemonUpdateRefusedError(decided.sentence);
  }

  #cannotPin(method: InstallMethod): boolean {
    return method.kind === 'homebrew' || method.kind === 'nix-profile' || method.kind === 'nix-shell';
  }

  #managerRefusal(method: InstallMethod, current: string, reason: string): string {
    const major = current.split('.')[0];
    // Only Homebrew has a way to stay: the pinned cask of v4 and v5 (a later major has none). Nix needs nothing run to
    // stay, and a release tag that may not exist yet must never be offered as a second install beside the profile entry.
    const route =
      method.kind === 'homebrew' && (major === '4' || major === '5')
        ? `brew install --cask ${releaseTapName()}/${this.deps.product}@${major}`
        : undefined;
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
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    const upToDate = `${this.deps.daemonName} ${intent.current} is already up to date`;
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
          throw new DaemonUpdateRefusedError(this.#managerRefusal(method, intent.current, found.failure));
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
        const outcome = await packages.nixProfileUpgrade(
          method.element,
          intent.artifact?.nix,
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
  #guardInstalled(intent: UpdateIntent, path: string, options: DaemonUpdateOptions): string | undefined {
    const installed = this.deps.lifecycle.versionOf(path);
    if (installed !== undefined && options.major !== true && isNewerMajorVersion(intent.current, installed)) {
      // Only v4 and v5 have a pinned cask (`${product}@4`, `${product}@5`); for a later major Homebrew keeps no way back, so name the release.
      const currentMajor = intent.current.split('.')[0] ?? '';
      const pinned = currentMajor === '4' || currentMajor === '5';
      const recovery =
        intent.method.kind === 'homebrew'
          ? pinned
            ? `brew uninstall --cask ${intent.method.cask.split('/').pop() ?? this.deps.product} && brew install --cask ${releaseTapName()}/${this.deps.product}@${currentMajor} && ${this.deps.clientName} daemon restart`
            : `brew uninstall --cask ${intent.method.cask.split('/').pop()}, then install ${intent.current} again from https://github.com/${RELEASE_SLUG}/releases/tag/v${intent.current} and run ${this.deps.clientName} daemon restart`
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
          ? `start it with ${this.deps.clientName} daemon restart`
          : `run ${this.deps.clientName} daemon install from a new shell to point the service at ${applied.daemonPath}`;
      return await this.#commit(applied, `${name} updated to ${installed}${newer}; it was not running — ${next}`);
    }
    // What the first restart learns: the address of the very process it stops (read inside the claim, before the stop,
    // so it survives a start that fails) and the process it launched. A failed update restarts a second time, and then
    // nothing answers any more.
    const restarted: RestartRecord = { incumbent: undefined, launched: undefined };
    const copiesBefore = new Set((await this.#copies()).map(copy => copy.name));
    const failure = await this.#restartInto(intent, applied.daemonPath, installed, options, restarted);
    if (failure !== undefined)
      return await this.#rollBack(intent, applied, failure, options, {
        incumbent: restarted.incumbent,
        copiesBefore,
        installed,
      });
    const moved = await this.deps.lifecycle.movedFrom?.(restarted.incumbent);
    if (moved !== undefined) this.deps.out.warn(moved);
    const took = formatElapsed(this.deps.clock.now() - intent.startedAt);
    const copy = copyOfThisUpdate(copiesBefore, await this.#copies(), intent.current, installed);
    const where =
      copy === undefined
        ? ''
        : `; a copy of your data from before it lies in ${this.#folderOf(copy)} (only you can read it; delete that folder to remove it)`;
    return await this.#commit(applied, `${name} updated ${intent.current} → ${installed}${newer} in ${took}${where}`);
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
    restarted: RestartRecord,
  ): Promise<string | undefined> {
    try {
      if (daemonPath === intent.daemon.path) {
        const ferretsKeepRunning = await this.#midTurn();
        this.#guardRestart(intent, daemonPath, options);
        restarted.launched = await this.deps.lifecycle.restart({
          ferretsKeepRunning,
          onIncumbent: bind => {
            restarted.incumbent = bind;
          },
        });
      } else {
        this.#guardRestart(intent, daemonPath, options);
        await this.deps.lifecycle.installAt(daemonPath);
      }
    } catch (error: unknown) {
      if (error instanceof DaemonUpdateRefusedError) throw error;
      return `the new ${this.deps.daemonName} did not start: ${errorText(error)}`;
    }
    const health = await this.#serves(installed, this.deps.lifecycle, restarted.launched);
    if (health === undefined)
      return `the new ${this.deps.daemonName} did not report ${installed} within ${String(Math.round(this.healthTimeoutMs / 1_000))}s`;
    // Healthy is the right version AND no more stores refused than before: a build that serves while it cannot read what
    // the old one read is not an update, whatever it says about its version.
    if (intent.refusedBefore !== undefined && (health.refusedStores ?? 0) > intent.refusedBefore)
      return `the new ${this.deps.daemonName} reports ${installed} but refuses ${String(health.refusedStores)} stores of your data (${String(intent.refusedBefore)} before the update)`;
    return undefined;
  }

  /**
   * Poll `/healthz` until it reports `version`, or the health deadline passes: the answer, or `undefined`. With `launched`
   * (the process a restart started) only that process counts, wherever else something answers; `at` asks at exactly the
   * saved address.
   *
   * The deadline is for a daemon that is starting, not for one that is copying the home or putting a copy back: while the
   * home is being worked on (`workInProgress` changes) the clock restarts at every sign of life, and the whole wait is
   * bounded by {@link WORK_ON_HOME_CAP_MS}. A stalled copy therefore costs one health deadline, not the cap.
   */
  async #serves(
    version: string,
    lifecycle = this.deps.lifecycle,
    launched?: DaemonStartHandle,
    at?: RecordedBind,
    home = this.deps.home,
  ): Promise<Awaited<ReturnType<IUpdateLifecyclePort['probe']>>> {
    const started = this.deps.clock.now();
    let deadline = started + this.healthTimeoutMs;
    const first = await lifecycle.probe(launched, at);
    if (first?.version === version) return first;
    this.progress.start(`Waiting for ${this.deps.daemonName} to report ${version}`);
    let lastSign = started;
    let lastWork: number | undefined;
    let looked = false;
    while (true) {
      const seen = await lifecycle.probe(launched, at);
      if (seen?.version === version) {
        this.progress.succeed();
        return seen;
      }
      const now = this.deps.clock.now();
      const work = await this.deps.wayBack?.workInProgress(home);
      // Work that is only THERE (a copy a dead process left, a journal nobody advances) is no sign of life: only a change is.
      // The first look is the baseline, so a stale folder costs one health deadline and not the cap.
      if (looked && work !== undefined && work !== lastWork) lastSign = now;
      lastWork = work;
      looked = true;
      deadline = Math.max(deadline, Math.min(lastSign + this.healthTimeoutMs, started + this.healthTimeoutMs + WORK_ON_HOME_CAP_MS));
      if (now >= deadline) {
        this.progress.fail();
        return undefined;
      }
      await this.deps.clock.sleep(this.pollMs);
    }
  }

  /** Every whole copy in this home's `backups/`; none when no way back is wired. */
  async #copies(): Promise<readonly WayBackCopy[]> {
    return (await this.deps.wayBack?.copies(this.deps.home)) ?? [];
  }

  #folderOf(copy: WayBackCopy): string {
    return `${this.deps.home}/backups/${copy.name}`;
  }

  async #rollBack(
    intent: UpdateIntent,
    applied: Extract<Applied, { kind: 'applied' }>,
    why: string,
    options: DaemonUpdateOptions,
    restart?: {
      readonly incumbent: RecordedBind | undefined;
      readonly copiesBefore: ReadonlySet<string>;
      readonly installed: string;
    },
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    const incumbent = restart?.incumbent;
    this.progress.start(`Rolling back to ${intent.current}`);
    let launched: DaemonStartHandle | undefined;
    // The copy THIS update's new daemon made before it opened the home, when it got that far. Only that copy is ever put back.
    const copy =
      restart === undefined
        ? undefined
        : copyOfThisUpdate(restart.copiesBefore, await this.#copies(), intent.current, restart.installed);
    const client = this.deps.clientName;
    const copyWords =
      copy === undefined
        ? ''
        : ` Nothing is lost: the copy of your data from before the update is in ${this.#folderOf(copy)} (only you can read it).`;
    const wayOut =
      copy === undefined || restart === undefined
        ? ''
        : ` Install ${restart.installed} again with \`${client} update --to ${restart.installed}\`.`;
    const cannot = await applied.undo();
    if (cannot !== undefined) {
      return { outcome: 'failed', message: `${why}; ${cannot} — see ${client} daemon logs${copyWords === '' ? '' : `.${copyWords}`}` };
    }
    if (!intent.running) {
      if (intent.method.kind === 'standalone') await this.deps.standalone.completeRecovery?.(intent.method.directory);
      return { outcome: 'rolled-back', message: `${why}; ${intent.current} is back in place` };
    }
    let requested: number | undefined;
    try {
      if (applied.daemonPath === intent.daemon.path) {
        this.#guardRestart(intent, applied.daemonPath, options);
        // The old build still serves (a restart refused before the stop never touched it): it is not restarted again.
        // It is asked at the SAVED address and must be the very process that was serving: with no home named and its run
        // record gone, the general lookup falls back to 7457, where ANOTHER daemon of the old version may answer.
        const standing = await this.deps.lifecycle.probe(undefined, incumbent);
        if (standing?.version !== intent.current || (incumbent !== undefined && standing.pid !== incumbent.pid)) {
          // The request the OLD daemon reads at its start: put this copy back, under the lock, before opening anything.
          if (copy !== undefined && copy.list.from !== undefined && this.deps.wayBack !== undefined) {
            requested = this.deps.clock.now();
            await this.deps.wayBack.request(this.deps.home, {
              format: 1,
              copy: copy.name,
              for: copy.list.from,
              at: requested,
            });
          }
          launched = await this.deps.lifecycle.restart(incumbent === undefined ? undefined : { returnTo: incumbent });
        }
      }
    } catch (error: unknown) {
      return {
        outcome: 'failed',
        message: `${why}; rolled back, but ${intent.current} did not start: ${errorText(error)}${copyWords === '' ? '' : `.${copyWords}${wayOut}`}`,
      };
    }
    // The old build may write no run record (v4): it is asked at the SAVED address and judged by the process launched.
    const health = await this.#serves(intent.current, this.deps.lifecycle, launched, incumbent);
    // What the old daemon did with the request: consumed (and a result of this copy) or left standing.
    let stood = false;
    let result: Awaited<ReturnType<IWayBackPort['lastPutBack']>>;
    if (requested !== undefined && this.deps.wayBack !== undefined) {
      // Only a daemon that SERVES has had its say: one that stopped at its start keeps the request, because its sentence tells
      // the person to do one thing and start again, and that only works if the request is still there.
      if (health !== undefined) stood = await this.deps.wayBack.withdraw(this.deps.home);
      const last = await this.deps.wayBack.lastPutBack(this.deps.home);
      result = last?.copy === copy?.name && last !== undefined && last.at >= requested ? last : undefined;
    }
    if (health === undefined) {
      const said = result?.outcome === 'stopped' && result.sentence !== undefined ? ` ${result.sentence}` : '';
      return {
        outcome: 'failed',
        // The daemon's own sentence already ends with the one thing to do; a second way out would be two.
        message: `${why}; rolled back, but ${intent.current} is not serving — see ${client} daemon logs${said === '' && copyWords === '' ? '' : `.${said}${copyWords}${said === '' || result?.retry !== true ? wayOut : ''}`}`,
      };
    }
    if (intent.method.kind === 'standalone') await this.deps.standalone.completeRecovery?.(intent.method.directory);
    // The same measure the new build was judged by: no more refused stores than before the update.
    const refusing =
      intent.refusedBefore !== undefined && (health.refusedStores ?? 0) > intent.refusedBefore
        ? health.refusedStores
        : undefined;
    if (copy !== undefined) {
      if (requested === undefined || stood || result?.outcome !== 'done' || refusing !== undefined)
        return {
          outcome: 'failed',
          message: `${why}; rolled back to ${intent.current}, which is serving, but your data could not be put back${refusing === undefined ? '' : ` (it refuses ${String(refusing)} stores)`}.${copyWords}${wayOut}`,
        };
      const kept =
        result.aside === undefined ? '' : `; what the new version wrote since is kept in ${this.deps.home}/backups/${result.aside}, which may hold whole chats, can be read only by you and is never removed by ${this.deps.product}: delete it when you no longer need it`;
      return {
        outcome: 'rolled-back',
        message: `${why}; rolled back to ${intent.current}, which is serving, and your data from before the update is back (${String(result.restored)} files${kept}).${copyWords}`,
      };
    }
    if (refusing !== undefined)
      return {
        outcome: 'failed',
        message: `${why}; rolled back to ${intent.current}, which is serving, but it refuses ${String(refusing)} stores of your data that the new version changed, and no copy of it was made.`,
      };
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
