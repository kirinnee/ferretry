import { dirname, resolve } from 'node:path';
import { DAEMON_RUNTIME_TUNING } from './runtime-tuning.ts';
import type { DaemonLayout } from './layout.ts';
import { isBinaryPlist } from './plist.ts';
import type {
  DaemonLaunchChoice,
  DaemonStartHandle,
  DaemonSupervisorReport,
  IDaemonProcessPort,
  IDaemonSupervisor,
  IServiceDefinitionSupervisor,
  IServiceFilePort,
  IStateHomeClaimPort,
  StopRequest,
} from './ports.ts';
import { parseLaunchdPrint, parseSystemdProperties, readLaunchdReport, readSystemdReport } from './probe.ts';
import {
  launchAgentProcessType,
  launchAgentStateHome,
  renderLaunchAgentPlist,
  renderSystemdUnit,
  systemdUnitStateHome,
} from './unit-file.ts';

/** Raised when a verb needs a service manager this host does not have. */
export class UnsupportedServiceManagerError extends Error {
  constructor() {
    super('service install supports launchd on macOS and systemd user services on Linux');
    this.name = 'UnsupportedServiceManagerError';
  }
}

/**
 * Raised before an install touches anything when the service manager cannot be driven from here (no user session bus, a
 * manager that does not answer). Nothing has been stopped, written or started when this is thrown.
 */
export class ServiceManagerUnreachableError extends Error {
  constructor(manager: string, reason: string) {
    super(
      `${manager} does not answer from here (${reason}), so nothing was stopped or changed and the running daemon is untouched; ` +
        `run this from a login session of the user the daemon runs as`,
    );
    this.name = 'ServiceManagerUnreachableError';
  }
}

/** Raised when a service-manager command fails; carries whatever it said. */
class ServiceManagerCommandError extends Error {
  constructor(argv: readonly string[], stderr: string) {
    super(stderr.trim() === '' ? `${argv.join(' ')} failed` : stderr.trim());
    this.name = 'ServiceManagerCommandError';
  }
}

/**
 * Raised when a lifecycle verb would act on a daemon it cannot tie to the state home it was asked
 * about. Nothing has been stopped, signalled or rewritten when this is thrown.
 */
class DaemonOwnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaemonOwnershipError';
  }
}

/**
 * Throw unless `pid` provably serves `layout`'s state home, by holding that home's daemon lock open.
 *
 * A pid that answered a health probe is a NUMBER somebody sent over HTTP. A forwarded container port,
 * a second installation on the default address or a daemon in another pid namespace all report a pid
 * that names some unrelated local process here — and signalling it, then escalating to SIGKILL, is
 * the defect this exists to prevent. The lock is held for the daemon's whole life and by nothing else,
 * so it is the one identity none of those can share.
 *
 * `allowUnknown` is for a caller that will never signal the pid itself: a service manager stops its
 * own unit, so a host that cannot answer the question costs that caller nothing. A `false` is refused
 * by every caller, because a daemon that is provably someone else's must not be stopped or reset.
 */
async function assertPidServes(
  processes: IDaemonProcessPort,
  layout: DaemonLayout,
  pid: number,
  allowUnknown: boolean,
): Promise<void> {
  const holds = await processes.holdsOpen(pid, layout.daemonLockFile);
  if (holds === true || (holds === undefined && allowUnknown)) return;
  if (holds === false) {
    throw new DaemonOwnershipError(
      `the daemon answering for ${layout.stateHome} reports pid ${String(pid)}, but that process does not hold ` +
        `${layout.daemonLockFile}, so it is not this state home's ${layout.daemonName} — it may be a forwarded ` +
        `port, a container or another installation; nothing was signalled. Stop that daemon where it runs`,
    );
  }
  throw new DaemonOwnershipError(
    `cannot check which state home pid ${String(pid)} serves: this host offers neither /proc nor lsof, so ` +
      `nothing was signalled. Stop ${layout.daemonName} from the terminal it runs in, or check it with ` +
      `\`ps -p ${String(pid)}\` and end it with \`kill ${String(pid)}\` yourself`,
  );
}

/**
 * Throw unless the installed service definition supervises `layout`'s state home.
 *
 * ONE UNIT NAME PER HOST, whatever `FY_HOME` says: `fyd.service` and `com.ferretry.fyd` are spelled
 * from the daemon name alone. So `FY_HOME=/other fy daemon reset` used to stop the PRIMARY daemon's
 * unit and `start` used to rewrite it to serve `/other`. The definition is the only record of which
 * home it supervises, so it is read back; one that names none was not written by this CLI and is
 * refused rather than guessed about.
 */
async function assertDefinitionServes(
  read: () => Promise<string | undefined>,
  layout: DaemonLayout,
  definitionPath: string,
  stateHomeOf: (definition: string) => string | undefined,
  removal: string,
): Promise<void> {
  const definition = await read();
  if (definition === undefined) return;
  const supervised = stateHomeOf(definition);
  if (supervised === undefined) {
    throw new DaemonOwnershipError(
      `${definitionPath} names no FY_HOME, so it cannot be tied to ${layout.stateHome}; it was not written by ` +
        `this client — remove it, then install again: \`${removal}; rm ${definitionPath}; fy daemon install\``,
    );
  }
  if (resolve(supervised) === resolve(layout.stateHome)) return;
  throw new DaemonOwnershipError(
    `${definitionPath} supervises the ${layout.daemonName} for ${supervised}, not ${layout.stateHome}, and there ` +
      `is one per host; nothing was changed. Run this again with FY_HOME=${supervised} to manage that daemon, ` +
      `or uninstall it that way first to supervise ${layout.stateHome} instead`,
  );
}

/** The description both service definitions carry. */
const description = (daemonName: string): string => `${daemonName} — per-host agent daemon`;

/** Validate the format-1 home before creating its log directory. */
async function claimThenCreateLogDirectory(
  claims: Pick<IStateHomeClaimPort, 'claim'>,
  files: IServiceFilePort,
  layout: DaemonLayout,
): Promise<void> {
  await claims.claim(layout.stateHome);
  await files.ensureDirectory(layout.logDirectory);
}

/** Drives a systemd user unit. */
export class SystemdSupervisor implements IServiceDefinitionSupervisor {
  readonly manager = 'systemd' as const;

  constructor(
    private readonly layout: DaemonLayout,
    private readonly processes: IDaemonProcessPort,
    private readonly files: IServiceFilePort,
    private readonly claims: Pick<IStateHomeClaimPort, 'claim'>,
  ) {}

  /** Where systemd reads this unit from, so an installer can name the file it wrote. */
  get definitionPath(): string {
    return this.layout.systemdUnitFile;
  }

  async installed(): Promise<boolean> {
    return await this.files.exists(this.definitionPath);
  }

  async install(executable: string): Promise<void> {
    await this.#refresh(executable);
    await this.#require(['enable', this.layout.systemdUnitName]);
    await this.#require(['restart', this.layout.systemdUnitName]);
  }

  async #refresh(executable: string): Promise<void> {
    await this.files.ensureDirectory(dirname(this.layout.systemdUnitFile));
    await claimThenCreateLogDirectory(this.claims, this.files, this.layout);
    await this.files.writePrivate(
      this.layout.systemdUnitFile,
      renderSystemdUnit({
        daemonBinary: executable,
        stateHome: this.layout.stateHome,
        userHome: this.layout.homeDirectory,
        logFile: this.layout.logFile,
        searchPath: this.layout.searchPath,
        locale: this.layout.locale,
        runtime: DAEMON_RUNTIME_TUNING,
        description: description(this.layout.daemonName),
      }),
    );
    await this.#require(['daemon-reload']);
  }

  async uninstall(): Promise<void> {
    // A `disable --now` on an already-absent unit is a non-zero no-op, so it is tolerated on purpose.
    await this.#systemctl(['disable', '--now', this.layout.systemdUnitName]);
    await this.files.remove(this.layout.systemdUnitFile);
    await this.#require(['daemon-reload']);
  }

  async start(executable: string): Promise<DaemonStartHandle> {
    await this.#refresh(executable);
    await this.#require(['start', this.layout.systemdUnitName]);
    return {};
  }

  /**
   * `systemctl --user restart`, after the definition is rewritten for `executable`.
   *
   * One command rather than a stop this CLI watches and a start it issues: systemd then owns the whole
   * transition, escalates a stuck stop under its own timeout, and never has a window in which the unit
   * is down and something else can start a daemon beside it.
   */
  async restartInPlace(executable: string): Promise<void> {
    await this.#refresh(executable);
    await this.#require(['restart', this.layout.systemdUnitName]);
  }

  /**
   * A polite `stop`, or — escalated — a SIGKILL aimed at the DAEMON ALONE.
   *
   * `--kill-who=main` is the whole point of the escalation's argv. `systemctl kill` signals every
   * process in the unit's control group by default, and the tmux server hosting every session's pane is
   * spawned from this unit and so lives in that group: a stuck stop escalated without it SIGKILLed the
   * server and every agent on the machine with it. The unit's `KillMode=process` protects a `stop` and a
   * `restart`, never a `kill`. (`--kill-who` is the spelling every systemd accepts; 252 renamed it
   * `--kill-whom` and still reads this one.)
   */
  async stop(request: StopRequest): Promise<void> {
    await this.#require(
      request.escalate
        ? ['kill', '--kill-who=main', '--signal=SIGKILL', this.layout.systemdUnitName]
        : ['stop', this.layout.systemdUnitName],
    );
  }

  identify(pid: number): Promise<string | undefined> {
    return this.processes.identify(pid);
  }

  async assertServes(pidHint: number | undefined): Promise<void> {
    await assertDefinitionServes(
      () => this.files.read(this.definitionPath),
      this.layout,
      this.definitionPath,
      systemdUnitStateHome,
      `systemctl --user disable --now ${this.layout.systemdUnitName}`,
    );
    if (pidHint !== undefined) await assertPidServes(this.processes, this.layout, pidHint, true);
  }

  async inspect(): Promise<DaemonSupervisorReport> {
    const present = await this.installed();
    const outcome = await this.#systemctl([
      'show',
      this.layout.systemdUnitName,
      '--property=LoadState',
      '--property=ActiveState',
      '--property=MainPID',
    ]);
    if (outcome.code !== 0) {
      return { manager: 'systemd', state: present ? 'stopped' : 'absent', detail: outcome.stderr.trim() };
    }
    return readSystemdReport(parseSystemdProperties(outcome.stdout), present);
  }

  /**
   * `systemctl --user show-environment` answers whenever the user manager does, and fails with the manager's own words
   * ("Failed to connect to bus") when it does not, so one cheap read tells an install it would strand the daemon.
   */
  readonly unreachableBecause = async (): Promise<string | undefined> => {
    const outcome = await this.#systemctl(['show-environment']);
    if (outcome.code === 0) return undefined;
    return outcome.stderr.trim() === '' ? 'systemctl --user show-environment failed' : outcome.stderr.trim();
  };

  async #systemctl(args: readonly string[]): ReturnType<IDaemonProcessPort['run']> {
    return await this.processes.run(['systemctl', '--user', ...args]);
  }

  async #require(args: readonly string[]): Promise<void> {
    const outcome = await this.#systemctl(args);
    if (outcome.code !== 0) throw new ServiceManagerCommandError(['systemctl', '--user', ...args], outcome.stderr);
  }
}

/** Drives a launchd user agent. */
export class LaunchdSupervisor implements IServiceDefinitionSupervisor {
  readonly manager = 'launchd' as const;

  constructor(
    private readonly layout: DaemonLayout,
    private readonly processes: IDaemonProcessPort,
    private readonly files: IServiceFilePort,
    private readonly claims: Pick<IStateHomeClaimPort, 'claim'>,
  ) {}

  /** Where launchd reads this agent from, so an installer can name the file it wrote. */
  get definitionPath(): string {
    return this.layout.launchAgentFile;
  }

  async installed(): Promise<boolean> {
    return await this.files.exists(this.definitionPath);
  }

  async install(executable: string): Promise<void> {
    await this.#reload(executable);
  }

  /** Rewrite and reload: launchd caches ProgramArguments from bootstrap, not from the plist path. */
  async #reload(executable: string): Promise<void> {
    await this.#writeDefinition(executable);
    // An unloaded job cannot be booted out, so this failure is expected and ignored.
    await this.processes.run(['launchctl', 'bootout', this.layout.launchdServiceTarget]);
    await this.#require(['bootstrap', this.layout.launchdDomain, this.layout.launchAgentFile]);
  }

  async #writeDefinition(executable: string): Promise<void> {
    await this.files.ensureDirectory(dirname(this.layout.launchAgentFile));
    await claimThenCreateLogDirectory(this.claims, this.files, this.layout);
    await this.files.writePrivate(
      this.layout.launchAgentFile,
      renderLaunchAgentPlist({
        label: this.layout.launchdLabel,
        daemonBinary: executable,
        stateHome: this.layout.stateHome,
        userHome: this.layout.homeDirectory,
        logFile: this.layout.logFile,
        searchPath: this.layout.searchPath,
        locale: this.layout.locale,
        runtime: DAEMON_RUNTIME_TUNING,
        description: description(this.layout.daemonName),
      }),
    );
  }

  /**
   * The plist as XML text. `plutil` can leave a binary plist, which no text reader can parse, so one is
   * converted by `plutil -convert xml1` — present on every macOS — and a conversion that fails is
   * refused with its reason rather than read as "names no FY_HOME".
   */
  async #definitionText(): Promise<string | undefined> {
    const text = await this.files.read(this.definitionPath);
    if (text === undefined || !isBinaryPlist(text)) return text;
    const converted = await this.processes.run(['plutil', '-convert', 'xml1', '-o', '-', this.definitionPath]);
    if (converted.code === 0) return converted.stdout;
    throw new DaemonOwnershipError(
      `${this.definitionPath} is a binary property list and \`plutil -convert xml1\` could not read it` +
        (converted.stderr.trim() === '' ? '' : ` (${converted.stderr.trim()})`) +
        `; remove it, then install again: \`launchctl bootout ${this.layout.launchdServiceTarget}; rm ` +
        `${this.definitionPath}; fy daemon install\``,
    );
  }

  async uninstall(): Promise<void> {
    await this.processes.run(['launchctl', 'bootout', this.layout.launchdServiceTarget]);
    await this.files.remove(this.layout.launchAgentFile);
  }

  async start(executable: string): Promise<DaemonStartHandle> {
    await this.#reload(executable);
    return {};
  }

  async stop(request: StopRequest): Promise<void> {
    await this.#require(
      request.escalate
        ? ['kill', 'SIGKILL', this.layout.launchdServiceTarget]
        : ['bootout', this.layout.launchdServiceTarget],
    );
  }

  identify(pid: number): Promise<string | undefined> {
    return this.processes.identify(pid);
  }

  async assertServes(pidHint: number | undefined): Promise<void> {
    await assertDefinitionServes(
      () => this.#definitionText(),
      this.layout,
      this.definitionPath,
      launchAgentStateHome,
      `launchctl bootout ${this.layout.launchdServiceTarget}`,
    );
    if (pidHint !== undefined) await assertPidServes(this.processes, this.layout, pidHint, true);
  }

  /**
   * The job's state, and — read from the plist rather than from `launchctl print`, whose wording is not
   * a contract — the `ProcessType` it declares, so `status` can say when macOS is throttling it.
   */
  async inspect(): Promise<DaemonSupervisorReport> {
    const present = await this.installed();
    const plist = present ? await this.#definitionText().catch(() => undefined) : undefined;
    const declared = plist === undefined ? {} : { processType: launchAgentProcessType(plist) ?? null };
    const outcome = await this.processes.run(['launchctl', 'print', this.layout.launchdServiceTarget]);
    const file = present ? { definition: this.definitionPath } : {};
    if (outcome.code !== 0) {
      // 113 is launchd's "could not find service": the job is simply not loaded. Anything else (launchctl absent, a
      // refusal) says nothing about the job, so it is reported as unreadable rather than as a stopped daemon.
      const notLoaded = outcome.code === 113 || /could not find (?:specified )?service/iu.test(outcome.stderr);
      const why = outcome.stderr.trim();
      return {
        manager: 'launchd',
        state: present ? 'stopped' : 'absent',
        detail: why,
        loaded: false,
        ...file,
        ...(notLoaded
          ? {}
          : { unreadable: `launchctl print failed (exit ${String(outcome.code)})${why === '' ? '' : `: ${why}`}` }),
        ...declared,
      };
    }
    const job = parseLaunchdPrint(outcome.stdout);
    return {
      ...readLaunchdReport(job, present),
      loaded: true,
      ...(job.lastExitStatus === undefined ? {} : { lastExit: job.lastExitStatus }),
      ...(job.lastSignal === undefined ? {} : { lastSignal: job.lastSignal }),
      ...file,
      // Exit 0 with no `state` line is not a job listing: nothing in it can be believed.
      ...(job.state === undefined
        ? { unreadable: 'launchctl print answered, but not in a form this fy understands' }
        : {}),
      ...declared,
    };
  }

  async #require(args: readonly string[]): Promise<void> {
    const outcome = await this.processes.run(['launchctl', ...args]);
    if (outcome.code !== 0) throw new ServiceManagerCommandError(['launchctl', ...args], outcome.stderr);
  }
}

/**
 * Runs the daemon as a plain detached child, for a host with no service manager and for an operator
 * who has not installed one.
 *
 * Nothing here reads a pid file. kteam's stop read `paths.pid`, signalled whatever it found, and then
 * deleted the file whether or not the kill worked — so a failed stop left `status` claiming the daemon
 * was down while it was still serving. The pid comes from the daemon's own health response instead,
 * which cannot be stale, and the readiness wait watches the child this invocation actually spawned.
 */
export class DirectSupervisor implements IDaemonSupervisor {
  readonly manager = 'direct' as const;

  constructor(
    private readonly layout: DaemonLayout,
    private readonly processes: IDaemonProcessPort,
    private readonly files: IServiceFilePort,
    private readonly claims: Pick<IStateHomeClaimPort, 'claim'>,
  ) {}

  installed(): Promise<boolean> {
    return Promise.resolve(false);
  }

  install(_executable: string): Promise<void> {
    return Promise.reject(new UnsupportedServiceManagerError());
  }

  uninstall(): Promise<void> {
    return Promise.reject(new UnsupportedServiceManagerError());
  }

  async start(executable: string, launch: DaemonLaunchChoice = {}): Promise<DaemonStartHandle> {
    await claimThenCreateLogDirectory(this.claims, this.files, this.layout);
    return await this.processes.spawnDetached({
      argv: [executable, ...(launch.argv ?? [])],
      // `HOME` is the home this CLI resolved, so the daemon looks for harness logins where `fy` does
      // rather than in whichever home the user database names.
      environment: {
        FY_HOME: this.layout.stateHome,
        HOME: this.layout.homeDirectory,
        PATH: this.layout.searchPath,
        ...this.layout.locale,
        ...DAEMON_RUNTIME_TUNING,
        ...launch.environment,
      },
      logFile: this.layout.logFile,
    });
  }

  /**
   * Signal the daemon, but only once its pid is proved to serve this state home.
   *
   * Checked HERE, on every press including the escalation, rather than trusted from the controller:
   * this is the one place a pid that arrived over HTTP turns into a SIGKILL, so it is the place that
   * has to be unable to send one to a stranger. A host that cannot answer refuses too, because there
   * is no service manager behind this to stop the right thing instead.
   *
   * Every signal is tied to the daemon's ORIGINAL identity (`request.identity`, its pid plus start identity as seen
   * before the stop began). A pid that now answers with another identity, or with none, is the daemon having exited
   * (and its number perhaps reused): there is nothing of ours left to signal, so nothing is, and the caller's next
   * check of the listener and the process settles the stop. The lock proves the first press; an escalation is decided
   * by ONE look at the identity, because the lock is released as the daemon exits and a second look would read that
   * clean exit as a stranger.
   */
  async stop(request: StopRequest): Promise<void> {
    const { pidHint: pid, identity } = request;
    if (pid === undefined) return;
    if (identity === undefined || !request.escalate) await this.assertServes(pid);
    if (identity !== undefined && (await this.processes.identify(pid)) !== identity) return;
    this.processes.signal(pid, request.escalate ? 'SIGKILL' : 'SIGTERM');
  }

  identify(pid: number): Promise<string | undefined> {
    return this.processes.identify(pid);
  }

  async assertServes(pidHint: number | undefined): Promise<void> {
    if (pidHint !== undefined) await assertPidServes(this.processes, this.layout, pidHint, false);
  }

  async inspect(handle?: DaemonStartHandle): Promise<DaemonSupervisorReport> {
    const pid = handle?.pid;
    if (pid === undefined) {
      return { manager: 'direct', state: 'absent', detail: 'no service manager owns the daemon on this host' };
    }
    // A pid that is alive but is another process now (its number reused) is not the daemon: it has exited.
    const running =
      this.processes.alive(pid) &&
      (handle?.identity === undefined || (await this.processes.identify(pid)) === handle.identity);
    return running
      ? { manager: 'direct', state: 'running', pid, detail: 'started directly by this command' }
      : { manager: 'direct', state: 'failed', pid, detail: 'the process this command started has exited' };
  }
}
