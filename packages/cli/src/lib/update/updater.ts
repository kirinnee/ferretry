import { instantFromEpochMs, type LosingFerret, nixLine } from '@ferretry/std';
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
import { compareLooks, type FormsFile, type FormsVerdict, type LookResult } from './forms.ts';
import { formatElapsed, type IProgress, NO_PROGRESS } from './progress.ts';
import { installerCommand } from './release-files.ts';
import { MidTurnUnreadableError, passMidTurn } from './mid-turn.ts';
import type {
  IDaemonUpdateViewPort,
  IFormsPort,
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
  /**
   * How the stored data is looked at, so a way back is taken only when no stored form changed. Absent, every way back is
   * taken as it always was (the production composition always provides it).
   */
  readonly forms?: IFormsPort;
  /** How much longer a new daemon that changes how the data is stored is waited for, after the health deadline. */
  readonly lateMs?: number;
}

/** What the first restart of an update learned, for its way back. */
interface RestartRecord {
  incumbent: RecordedBind | undefined;
  launched: DaemonStartHandle | undefined;
  /** The old daemon was stopped and the data looked at once more: from here the new build may have started on it. */
  stopped: boolean;
}

/** Raised for an update refused before anything changed; the message is the whole story. */
class DaemonUpdateRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaemonUpdateRefusedError';
  }
}

const DEFAULT_POLL_MS = 1_000;
/** A new daemon that is rewriting its data is waited for this much longer than the health deadline. */
const DEFAULT_LATE_MS = 120_000;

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
  private readonly lateMs: number;
  private readonly progress: IProgress;

  constructor(private readonly deps: DaemonUpdaterDeps) {
    this.lateMs = deps.lateMs ?? DEFAULT_LATE_MS;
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
      let stoppedForLook = false;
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
        // A cut-short update is put back only when no stored form changed under it: this stays, or says it stopped a daemon.
        stoppedForLook = await this.#guardRecovery(method.directory);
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
        const journalRunning = original?.running ?? health !== undefined;
        // A daemon this run stopped to look at the data is started again, whatever the journal says.
        const wasRunning = journalRunning || stoppedForLook;
        // A daemon the owner started after the crash from the build that never proved itself runs bytes recovery just undid,
        // whatever the journal says about the original: it is moved onto the restored set. A stopped one stays stopped.
        const unverified =
          !wasRunning && original !== undefined && ((await lifecycle.probe())?.version ?? version) !== version;
        if (journalRunning && original !== undefined)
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
    if (intent.running) await this.#passMidTurn(options);
    await this.#confirm(intent, options);
    // BEFORE anything is replaced: the old daemon may still run, and a form does not change under it. The look is on disk
    // (synced) first, so a power cut that lets the service start on the new programs leaves it for the next run to read.
    await this.#recordBefore();
    const applied = await this.#upgradeStepped(intent, options);
    if (applied.kind === 'failed') {
      await this.#clearForms();
      return { outcome: 'failed', message: applied.message };
    }
    const result = await this.#prove(intent, applied, options);
    // A way back that was taken, or an update that worked, needs no record; a stay keeps it for the next run.
    if (result.outcome !== 'failed') await this.#clearForms();
    return result;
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
    let losing: readonly LosingFerret[] | undefined;
    await passMidTurn(
      {
        midTurn: async () => {
          // Only asked while the daemon is up: a view that is not there is a count that could not be read.
          const view = await this.deps.updateView.view();
          if (view === undefined) throw new MidTurnUnreadableError();
          losing = view.losing;
          return view.midTurn;
        },
        losing: async () => losing,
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
          return failedCommand(nixLine(`profile upgrade ${method.element}`), outcome.stderr, outcome.code);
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
            ? nixLine('profile rollback')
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
          ? `start it with ${this.deps.clientName} daemon start`
          : `run ${this.deps.clientName} daemon install from a new shell to point the service at ${applied.daemonPath}`;
      return await this.#commit(applied, `${name} updated to ${installed}${newer}; it was not running — ${next}`);
    }
    // What the first restart learns: the address of the very process it stops (read inside the claim, before the stop,
    // so it survives a start that fails) and the process it launched. A failed update restarts a second time, and then
    // nothing answers any more.
    const restarted: RestartRecord = { incumbent: undefined, launched: undefined, stopped: false };
    const failure = await this.#restartInto(intent, applied.daemonPath, installed, options, restarted);
    if (failure !== undefined) return await this.#failedStart(intent, applied, failure, installed, options, restarted);
    const moved = await this.deps.lifecycle.movedFrom?.(restarted.incumbent);
    if (moved !== undefined) this.deps.out.warn(moved);
    const took = formatElapsed(this.deps.clock.now() - intent.startedAt);
    return await this.#commit(applied, `${name} updated ${intent.current} → ${installed}${newer} in ${took}`);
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
    // Once the old daemon is stopped and before the new one starts: the data is looked at a second time, and written down.
    const afterStop =
      this.deps.forms === undefined
        ? undefined
        : async (): Promise<void> => {
            restarted.stopped = await this.#lookAtStop();
          };
    try {
      if (daemonPath === intent.daemon.path) {
        const ferretsKeepRunning = await this.#midTurn();
        this.#guardRestart(intent, daemonPath, options);
        restarted.launched = await this.deps.lifecycle.restart({
          ferretsKeepRunning,
          onIncumbent: bind => {
            restarted.incumbent = bind;
          },
          ...(afterStop === undefined ? {} : { afterStop }),
        });
      } else {
        this.#guardRestart(intent, daemonPath, options);
        await this.deps.lifecycle.installAt(daemonPath, afterStop === undefined ? undefined : { afterStop });
      }
    } catch (error: unknown) {
      if (error instanceof DaemonUpdateRefusedError) throw error;
      return `the new ${this.deps.daemonName} did not start: ${errorText(error)}`;
    }
    return (await this.#serves(installed, this.deps.lifecycle, restarted.launched))
      ? undefined
      : `the new ${this.deps.daemonName} did not report ${installed} within ${String(Math.round(this.healthTimeoutMs / 1_000))}s`;
  }

  /**
   * Poll `/healthz` until it reports `version`, or the health deadline passes. With `launched` (the process a restart
   * started) only that process counts, wherever else something answers; `at` asks at exactly the saved address.
   */
  async #serves(
    version: string,
    lifecycle = this.deps.lifecycle,
    launched?: DaemonStartHandle,
    at?: RecordedBind,
    within: number = this.healthTimeoutMs,
  ): Promise<boolean> {
    const deadline = this.deps.clock.now() + within;
    if ((await lifecycle.probe(launched, at))?.version === version) return true;
    this.progress.start(`Waiting for ${this.deps.daemonName} to report ${version}`);
    while (true) {
      if ((await lifecycle.probe(launched, at))?.version === version) {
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

  #forms(): IFormsPort {
    if (this.deps.forms === undefined) throw new Error('the update guard has no way to look at the data');
    return this.deps.forms;
  }

  /** The look before the programs are replaced, on disk before anything changes. A home with no stored data has none to keep. */
  async #recordBefore(): Promise<void> {
    const forms = this.deps.forms;
    if (forms === undefined || !(await forms.tracked(this.deps.home))) return;
    // The old daemon writes while this is copied, so a copy that fails is tried again (an unreadable first look always means stay).
    let look = await forms.look(this.deps.home);
    for (let again = 0; !look.ok && again < 2; again += 1) {
      await this.deps.clock.sleep(this.pollMs);
      look = await forms.look(this.deps.home);
    }
    try {
      await forms.write(this.deps.home, { format: 1, before: look.ok ? look.look : { unreadable: look.why } });
    } catch (error: unknown) {
      throw new DaemonUpdateRefusedError(
        `could not write down how your data is stored, so nothing was changed: ${errorText(error)}`,
      );
    }
  }

  async #clearForms(): Promise<void> {
    try {
      await this.deps.forms?.clear(this.deps.home);
    } catch {
      // A record that stays is read only by a pending journal, and then it is at worst a reason to stay.
    }
  }

  /** The look with the old daemon stopped, kept beside the first one. Answers whether it was written (no data: nothing to guard). */
  async #lookAtStop(): Promise<boolean> {
    const forms = this.#forms();
    const home = this.deps.home;
    if (!(await forms.tracked(home))) return false;
    const found = await forms.read(home);
    const look = await forms.look(home);
    const base: FormsFile =
      found === undefined || found === 'damaged'
        ? { format: 1, before: { unreadable: 'the look made before the update is missing' } }
        : found;
    await forms.write(home, { ...base, atStop: look.ok ? look.look : { unreadable: look.why } });
    return true;
  }

  /** Whether the data is stored as it was when the new build could first have started, with nothing of ours still running. */
  async #judge(home: string): Promise<FormsVerdict> {
    const forms = this.#forms();
    const file = await forms.read(home);
    if (file === undefined)
      return {
        same: false,
        reason: 'no record of how your data was stored before the update was found',
        unchecked: true,
      };
    if (file === 'damaged')
      return {
        same: false,
        reason: 'the record of how your data was stored before the update cannot be read',
        unchecked: true,
      };
    const held = await forms.holders(home);
    if (held !== undefined) return { same: false, reason: held, unchecked: true };
    return this.#sameAsBoth(file, await forms.look(home));
  }

  /**
   * The same only when BOTH looks equal what is stored now. The look at the stop alone is not enough: between the swap and the
   * stop the service can start the NEW programs by itself (a crash and a restart, `fy daemon restart`), and a look taken after
   * that change would hide it. A missing look at the stop (the new one never reached it) is fine.
   */
  #sameAsBoth(file: FormsFile, now: LookResult): FormsVerdict {
    const first = compareLooks(file.before, now);
    if (!first.same || file.atStop === undefined) return first;
    return compareLooks(file.atStop, now);
  }

  /** The same while the new daemon still runs: it may be writing, so a look that fails is tried again, and never ends anything. */
  async #judgeLive(home: string): Promise<FormsVerdict> {
    const forms = this.#forms();
    const file = await forms.read(home);
    if (file === undefined || file === 'damaged') return await this.#judge(home);
    let now = await forms.look(home);
    for (let again = 0; !now.ok && again < 2; again += 1) {
      await this.deps.clock.sleep(this.pollMs);
      now = await forms.look(home);
    }
    return this.#sameAsBoth(file, now);
  }

  /**
   * The new build did not report in time, and the old daemon was stopped so it may have started on the data. The old programs
   * come back ONLY when no stored form changed; the new daemon is looked at BEFORE anything is stopped, because a slow first
   * start is often a rewrite and a stopped daemon means nothing reaches the machine.
   */
  async #failedStart(
    intent: UpdateIntent,
    applied: Extract<Applied, { kind: 'applied' }>,
    failure: string,
    installed: string,
    options: DaemonUpdateOptions,
    restarted: RestartRecord,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    if (this.deps.forms === undefined || !restarted.stopped)
      return await this.#rollBack(intent, applied, failure, options, restarted.incumbent);
    const name = this.deps.daemonName;
    const home = this.deps.home;
    const lifecycle = this.deps.lifecycle;
    let verdict = await this.#judgeLive(home);
    if (!verdict.same) {
      // Never cut a rewrite in half: wait on, and a daemon that answers in the end made an update that worked, late.
      this.deps.out.warn(`The new ${name} is not answering yet; waiting on it before anything is changed`);
      if (await this.#serves(installed, lifecycle, restarted.launched, undefined, this.lateMs)) {
        const took = formatElapsed(this.deps.clock.now() - intent.startedAt);
        return await this.#commit(
          applied,
          `${name} updated ${intent.current} → ${installed} in ${took}; the first start was slow${verdict.added === true || verdict.unchecked === true ? '' : ' because it changed how your data is stored'}`,
        );
      }
      // Only a look that could not be made is looked at again, with the daemon stopped; a form that CHANGED stays.
      if (!verdict.unchecked) return await this.#stay(applied, failure, verdict, installed);
    }
    const stopped = await lifecycle.stopNew(restarted.launched);
    if (!stopped.stopped)
      return await this.#stay(
        applied,
        failure,
        { same: false, reason: `the new ${name} would not stop (${stopped.why})`, unchecked: true },
        installed,
      );
    verdict = await this.#judge(home);
    if (verdict.same) return await this.#rollBack(intent, applied, failure, options, restarted.incumbent);
    // It changed the data after all, between the look and the stop: the new one goes on, and the old one is not put back.
    try {
      await lifecycle.restart();
    } catch (error: unknown) {
      return await this.#stay(applied, failure, verdict, installed, ` It did not start again: ${errorText(error)}.`);
    }
    return await this.#stay(applied, failure, verdict, installed);
  }

  /** The new programs stay: the update's own record is made final (a later run must not put the old ones over it) and it is said why. */
  async #stay(
    applied: Extract<Applied, { kind: 'applied' }>,
    failure: string,
    verdict: Extract<FormsVerdict, { same: false }>,
    installed: string,
    extra = '',
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    let recorded = '';
    try {
      await applied.commit?.();
    } catch (error: unknown) {
      recorded = ` It could not be written down that the new version stays: ${errorText(error)}.`;
    }
    const lead = `${failure.charAt(0).toUpperCase()}${failure.slice(1)}.`;
    return {
      outcome: 'failed',
      message: `${lead} ${this.#stayWords(verdict, installed)}${extra}${recorded}`,
    };
  }

  #stayWords(verdict: Extract<FormsVerdict, { same: false }>, installed: string): string {
    const client = this.deps.clientName;
    const why = verdict.unchecked
      ? `because it could not check whether your data was changed (${verdict.reason})`
      : verdict.added === true
        ? `because new files were written since the update began (${verdict.reason})`
        : `because it already changed how your data is stored (${verdict.reason})`;
    return `${client} left ${installed} in place ${why}. Nothing is lost. \`${client} daemon status\` says why; run ${client} update again when a newer version is out.`;
  }

  /**
   * An update that was cut short is put back (as it always was) only when no stored form changed under it. Answers whether a
   * daemon was stopped to look (it is started again); throws the words when the new programs stay.
   */
  async #guardRecovery(directory: string): Promise<boolean> {
    const forms = this.deps.forms;
    if (forms === undefined) return false;
    const pending = await this.deps.standalone.pendingState?.(directory);
    if (pending !== 'swapping' && pending !== 'activated') return false;
    const original = await this.deps.standalone.recoveryDaemon?.(directory);
    const home = original?.home ?? this.deps.home;
    if (!(await forms.tracked(home))) return false;
    const lifecycle = original === undefined ? this.deps.lifecycle : this.deps.lifecycleForHome(original.home);
    const up = (await lifecycle.probe()) !== undefined;
    // The program has really ended before a database is read with its write-ahead file.
    const stopped = await lifecycle.stopNew();
    const verdict: FormsVerdict = stopped.stopped
      ? await this.#judge(home)
      : { same: false, reason: `the daemon would not stop (${stopped.why})`, unchecked: true };
    if (verdict.same) return up;
    const settled = (await this.deps.standalone.settle?.(directory)) ?? { ok: true as const };
    const name = this.deps.daemonName;
    if (!settled.ok)
      throw new DaemonUpdateRefusedError(
        `An earlier update of ${name} was cut short, and the programs are a mix of old and new: ${settled.why}. ` +
          `Nothing in your data is lost. Install again with: ${await this.#installerLine()}`,
      );
    let again = '';
    if (up || original?.running === true) {
      try {
        await lifecycle.restart();
      } catch (error: unknown) {
        again = ` It did not start again: ${errorText(error)}.`;
      }
    }
    throw new DaemonUpdateRefusedError(
      `An earlier update of ${name} was cut short. ${this.#stayWords(verdict, 'the new version')}${again}`,
    );
  }

  /** The installer line for the newest release, or the place to find it. */
  async #installerLine(): Promise<string> {
    const installed = this.deps.lifecycle.installed().version;
    const answer = await this.deps.latest.latest(installed ?? '0.0.0').catch(() => undefined);
    return answer?.kind === 'found'
      ? installerCommand(answer.release.version)
      : `the installer from https://github.com/${RELEASE_SLUG}/releases`;
  }

  async #rollBack(
    intent: UpdateIntent,
    applied: Extract<Applied, { kind: 'applied' }>,
    why: string,
    options: DaemonUpdateOptions,
    incumbent?: RecordedBind,
  ): Promise<Omit<UpdateReport, 'from' | 'target' | 'finishedAt'>> {
    this.progress.start(`Rolling back to ${intent.current}`);
    let launched: DaemonStartHandle | undefined;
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
        // The old build still serves (a restart refused before the stop never touched it): it is not restarted again.
        // It is asked at the SAVED address and must be the very process that was serving: with no home named and its run
        // record gone, the general lookup falls back to 7457, where ANOTHER daemon of the old version may answer.
        const standing = await this.deps.lifecycle.probe(undefined, incumbent);
        if (standing?.version !== intent.current || (incumbent !== undefined && standing.pid !== incumbent.pid))
          launched = await this.deps.lifecycle.restart(incumbent === undefined ? undefined : { returnTo: incumbent });
      }
    } catch (error: unknown) {
      return {
        outcome: 'failed',
        message: `${why}; rolled back, but ${intent.current} did not start: ${errorText(error)}`,
      };
    }
    // The old build may write no run record (v4): it is asked at the SAVED address and judged by the process launched.
    if (!(await this.#serves(intent.current, this.deps.lifecycle, launched, incumbent))) {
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
