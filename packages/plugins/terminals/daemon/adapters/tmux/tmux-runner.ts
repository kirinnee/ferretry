import {
  type AttachRefusal,
  type FerretId,
  type DeliveryOutcome,
  FORM_KEYS,
  type FormKey,
  PICKER_KEYS,
  type PickerKey,
  HARNESS_STOP_KEYS,
  type RunnerFormCapture,
  type QueueOutcome,
  type RunnerComposerCleared,
  type RunnerComposerSubmitted,
  type RunnerHeldAt,
  type RunnerDescendant,
  type RunnerPaneIdentity,
  type RunnerPaneObservation,
  type RunnerReplyPane,
  RUNNER_REPLY_PANE_LINES,
  type Runner,
  type RunnerDelivery,
  type RunnerDeliveryFailure,
  type RunnerExit,
  type RunnerHandle,
  type RunnerLook,
  type RunnerQueueOptions,
  type RunnerStop,
  type RunnerStopOutcome,
  runnerDeliveryFailure,
  type RunningFerret,
  type RunSpec,
  shouldPressStopKey,
  type StartRefusal,
} from '@ferretry/core-ferrets/contract';
import type { RunnerKey } from '@ferretry/core-ferrets/contract';
import {
  type ActRunner,
  type Log,
  type Redaction,
  type RefusalCode,
  REFUSAL_SENTENCES,
  type SpawnPort,
} from '@ferretry/kernel/contract';
import { targetRef } from '@ferretry/core-vault/contract';
import type { WorktreeGuard } from '../../lib/terminal/worktree-guard.ts';
import { err, type Instant, ok, type Result } from '@ferretry/std';
import { followPane, type GuardPane } from '../../lib/cgroups/pane-placement.ts';
import { agentScopeInCommand, LAUNCH_WRAPPER_PROGRAMS } from '../../lib/cgroups/scope.ts';
import { sessionTarget } from '../../lib/tmux/address.ts';
import { maskedScreen } from '../../lib/tmux/screen-mask.ts';
import { DEAD_REPLY_PANE, FreshReads, parsePaneSize, replyPaneOf } from '../../lib/tmux/reply-pane.ts';
import { PANE_EXIT_FACTS, type PaneExitFacts, parsePaneExits } from '../../lib/tmux/pane-exit.ts';
import { killSessionArguments, paneActivityFormat, remainOnExitArguments } from '../../lib/tmux/commands.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../lib/tmux/contracts.ts';
import { harnessController, harnessTurnLook, launchChainOf, type LaunchChain } from '../../lib/tmux/harness-screen.ts';
import type { ProcessTreeRead } from '../../lib/session/processes/ports.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { scriptLine } from '../../lib/tmux/script.ts';
import { guardedWriteArguments, GUARD_REFUSED } from '../../lib/tmux/write-guard.ts';
import { DEV_CHANNELS_ON_SCREEN, switchOnScreen } from '../../lib/tmux/startup.ts';
import { TERMINAL_TMUX_PREFIX } from '../../lib/terminal/runtime-policy.ts';
import { paneBlockingDialog, readDialogFrame } from '../../lib/tmux/harness-dialog.ts';
import { paneBlockingPermission } from '../../lib/tmux/permission-prompt.ts';
import { LaunchGuardRefusal, RealHarnessRefusedError, type TmuxLaunchGuard } from '../../lib/tmux/harness-guard.ts';
import { TMUX_PROGRAM } from './kernel-tmux-process.ts';
import { ENVIRONMENT_NAME, type ServerLauncher, TmuxServerLauncher } from './server-launch.ts';
import {
  DEFAULT_TREE_END_TIMES,
  type DoomedProcess,
  endFromTheTop,
  nameDoomed,
  type ProcessSnapshot,
  StillRunningError,
} from './session-tree-end.ts';
import { SessionStop } from './session-stop.ts';
import { PaneMovedError } from '../../lib/tmux/controller.ts';
import { ComposerUnconfirmedError, type DeliverySleep } from './composer-fill.ts';
import { observePane } from './pane-observation.ts';
import type { TypingHold } from '../../lib/session/console/index.ts';
import {
  type CapturedFrame,
  capturedFrameIsCurrent,
  paneShowsActiveWork,
  paneShowsQuestionForm,
  paneShowsStartupWait,
  paneStateFrom,
  parsePaneActivity,
} from '../../lib/tmux/pane.ts';
import type { FrameDigest } from '../../lib/tmux/turn-look.ts';
import {
  PaneDeliveryError,
  type PaneNotReadyCause,
  PaneNotReadyError,
  STARTING_MOVED_LOOKS,
  blockedByDialog,
  PaneStrandedError,
  TmuxPaneDelivery,
} from './pane-delivery.ts';
import { TmuxPaneQueue } from './pane-queue.ts';
import { ComposerActs } from './composer-acts.ts';

const noSleep: DeliverySleep = async () => undefined;

/**
 * Why the binding itself wrote nothing for one write: the pane behind the handle is not the one first bound (it died,
 * or its session, process, birth or foreground program changed) — `gone` — or it is, but its cursor row moved between
 * the frame read and the write, so the screen was redrawing under the write — `moved`.
 */
type BindingBlock = 'gone' | 'moved';

/** What a binding block means for a write that typed nothing: a gone pane exited; a redrawing one was busy. */
const BLOCKED_WHY: Readonly<Record<BindingBlock, PaneNotReadyCause>> = { gone: 'exited', moved: 'busy' };

/** What the guarded binding knows about why a write did not happen (read when a delivery or a stop fails). */
interface WriteRecord {
  readonly typings: number;
  /** The closed code of the first write this binding's act refused, if any. */
  readonly refused: RefusalCode | undefined;
  /** The last write the binding itself refused because the pane changed, if any (a redrawing pane is written to again). */
  readonly blocked: BindingBlock | undefined;
}

/**
 * A failure after something was typed is reported as typed-but-unconfirmed, never as a loss a retry should re-type;
 * `ComposerUnconfirmedError` and `PaneStrandedError` already say so and pass through unchanged. With nothing typed, a
 * hold that refused a write is the answer, then a failure that already knows its cause, then a write the binding
 * refused because the pane changed: that one is `not_ready` (nothing typed), never an unclassified rejection.
 */
function typedNotLost(error: unknown, written: WriteRecord): unknown {
  const { typings, refused, blocked } = written;
  if (typings > 0 && !(error instanceof ComposerUnconfirmedError) && !(error instanceof PaneStrandedError))
    return new ComposerUnconfirmedError('the payload was typed but delivery could not be confirmed', typings);
  if (typings > 0) return error;
  // Nothing typed and a hold refused a write: the hold is why, said as its closed code (never the tmux error's text).
  if (refused !== undefined) return new PaneHeldError(refused);
  if (runnerDeliveryFailure(error) !== undefined) return error;
  if (blocked !== undefined) return new PaneNotReadyError(BLOCKED_SENTENCES[blocked], BLOCKED_WHY[blocked]);
  return error;
}

/** How long a stop looks again while the screen moves under its key, and how long it waits before each new look. */
const STOP_FOR_MS = 1_000;
const STOP_LOOK_MS = 10;

/** The fixed sentence for a write the binding refused (never the tmux error's text). */
const BLOCKED_SENTENCES: Readonly<Record<BindingBlock, string>> = {
  gone: 'the ferret pane is no longer live',
  moved: 'the ferret pane changed before the write, so nothing was typed',
};

/**
 * A write the runner's own act was refused (a Vault hold, an input card, or no hold check at all), with
 * NOTHING of the payload typed: the kernel's closed code, carried as the runner contract's `held` failure and said in
 * the kernel's fixed sentence.
 */
class PaneHeldError extends PaneDeliveryError {
  readonly deliveryFailure: RunnerDeliveryFailure;
  constructor(readonly code: RefusalCode) {
    super(REFUSAL_SENTENCES[code]);
    this.name = 'PaneHeldError';
    this.deliveryFailure = { kind: 'held', code };
  }
}

const STOP_KEYS: ReadonlySet<string> = new Set(HARNESS_STOP_KEYS);

/**
 * Tmux runner on the daemon's private server; persisted pane ids identify launches and attach adopts them (spine D15).
 * The Vault opens the opaque environment for ONE launch client; update-environment copies its named values into the
 * pane. The server is started from a client without that handle, so its global environment never holds those values.
 */

/** tmux session names for ferrets (today's `tmuxSessionPrefix` and `maxTmuxSessionNameLength`). */
const FERRET_TMUX_PREFIX = 'fy-';
const MAX_TMUX_SESSION_NAME_LENGTH = 80;

/** A pane id as tmux prints one. */
const PANE_ID = /^%(?:0|[1-9][0-9]*)$/u;
/** The two manager names a launch keeps in the server's `update-environment` (owned by the launcher). */
export { PANE_MANAGER_NAMES } from './server-launch.ts';

/** What tmux is asked about a pane: id, process, dead, the session holding it, and when that session began. */
const PANE_FACTS = '#{pane_id}|#{pane_pid}|#{pane_dead}|#{session_name}|#{session_created}';
const DELIVERY_FACTS = `${PANE_FACTS}|#{pane_current_command}|#{cursor_y}`;
/** The only tmux commands a startup wait may run: questions about the pane. Anything else is refused before tmux. */
const STARTUP_READS: ReadonlySet<string> = new Set(['has-session', 'display-message', 'capture-pane']);

/** `port` narrowed to questions: any other command is answered `refusal` (exit 1) and never reaches tmux. */
const onlyReads = (port: TmuxCommandPort, refusal: string): TmuxCommandPort => ({
  execute: async (args, stdin) =>
    STARTUP_READS.has(args[0] ?? '') ? await port.execute(args, stdin) : { code: 1, stdout: '', stderr: refusal },
});

export function ferretTmuxSession(ferret: string): string {
  return sessionTarget(`${FERRET_TMUX_PREFIX}${ferret}`.slice(0, MAX_TMUX_SESSION_NAME_LENGTH));
}

export interface PaneFacts {
  readonly paneId: string;
  readonly pid: number;
  readonly dead: boolean;
  readonly session: string;
  readonly created: number;
  readonly command?: string;
  readonly cursorRow?: number;
}

function parsePaneFacts(line: string): PaneFacts | undefined {
  const [paneId = '', pid = '', dead = '', session = '', created = '', command, cursorRow] = line.trim().split('|');
  if (!PANE_ID.test(paneId) || session === '') return undefined;
  const process = Number(pid);
  const began = Number(created);
  return {
    paneId,
    pid: Number.isInteger(process) && process > 0 ? process : 0,
    dead: dead === '1',
    session,
    created: Number.isInteger(began) && began > 0 ? began : 0,
    ...(command === undefined ? {} : { command }),
    ...(cursorRow !== undefined && /^(?:0|[1-9][0-9]*)$/u.test(cursorRow) ? { cursorRow: Number(cursorRow) } : {}),
  };
}

/**
 * Whether the pane read now is still the exact pane a binding was made for: live, same session, process, birth and
 * foreground program, with a cursor row to compare. The row itself may differ; the write's own guard compares it.
 */
/**
 * The programs a launch passes through on its way to the harness, at the pane's one pid: the tmux child before its exec,
 * then the planner's own wrappers (`LAUNCH_WRAPPER_PROGRAMS`, the one list the launch planner draws on).
 */
const LAUNCH_CHAIN: ReadonlySet<string> = new Set([TMUX_PROGRAM, ...LAUNCH_WRAPPER_PROGRAMS]);

/**
 * Whether `current` is the next step of the launch `original` was bound mid-way through: the same pane, process and
 * session, alive, bound while the pane ran a program of the launch chain, and now running another program of it or the
 * EXPECTED harness. Anything else — a shell, another program, a harness that was never the one launched — is not a step
 * of the launch. A pane with no chain recorded (not launched here, or a spec that named none) has no steps.
 */
function launchStep(current: PaneFacts, original: PaneFacts, chain: LaunchChain | undefined): boolean {
  if (chain === undefined || original.command === undefined || current.command === undefined) return false;
  const onTheWay = (program: string): boolean => LAUNCH_CHAIN.has(program) || chain.through.has(program);
  return (
    !current.dead &&
    current.session === original.session &&
    current.pid === original.pid &&
    current.created === original.created &&
    current.cursorRow !== undefined &&
    onTheWay(original.command) &&
    (onTheWay(current.command) || current.command === chain.harness)
  );
}

function sameBinding(current: PaneFacts, original: PaneFacts): boolean {
  return (
    !current.dead &&
    current.session === original.session &&
    current.pid === original.pid &&
    current.created === original.created &&
    current.command === original.command &&
    current.cursorRow !== undefined
  );
}

/** `#{cursor_x}|#{cursor_y}` as two whole numbers, or nothing when tmux answered something else. */
function cursorOf(stdout: string): readonly [number, number] | readonly [] {
  const match = /^(\d+)\|(\d+)\s*$/u.exec(stdout);
  return match === null ? [] : [Number(match[1]), Number(match[2])];
}

/** Whether a tmux session is a ferret's: `fy-…`, and not one of Terminals' own shells (`fy-webterm-…`). */
/**
 * Whether a targeted command's refusal says the server holds NO session at all (measured, tmux 3.7b): a server kept up
 * with `exit-empty` off and nothing in it cannot even resolve a "current" session to start the lookup from, so
 * `has-session -t =<name>` answers `no current target` instead of `can't find session`. With any session there the
 * lookup proceeds and the ordinary `can't find session` answers. Either way the named session is not there.
 */
export function isServerEmpty(stderr: string): boolean {
  return /^no current target\b/imu.test(stderr);
}

/**
 * Whether a refusal PROVES that the session asked for by its exact name is not there (measured, tmux 3.7b, while another session runs):
 * `has-session` and `kill-session` say "can't find session", `list-panes -s`, whose target is a window, "can't find window".
 */
export function isSessionAbsent(stderr: string): boolean {
  return /can't find (?:session|window)/iu.test(stderr) || isServerEmpty(stderr) || isTmuxServerAbsent(stderr);
}

export function isFerretSession(session: string): boolean {
  return session.startsWith(FERRET_TMUX_PREFIX) && !session.startsWith(TERMINAL_TMUX_PREFIX);
}

/**
 * What the runner asks of the machine to identify a pane's root process and to signal one proved descendant of it (c58-37).
 * Every member is a read except `signal`, which sends ONE signal to ONE pid and throws as `process.kill` does.
 */
export interface PaneProcessHost {
  /** The start value of `pid` now, read fresh (Linux start ticks, macOS epoch seconds); `undefined` once it exited. */
  startOf(pid: number): Promise<number | undefined>;
  /** Descendants of `rootPid`, parents before children, each with its own start. */
  tree(rootPid: number): Promise<ProcessTreeRead>;
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** This daemon FIRST, then every parent: never signal any of them. Read fresh per call. */
  protectedPids(): Promise<readonly number[]>;
  /** Recorded launch identities, proved against the original ferret id; absent id permits no Linux sweep. */
  scopeMembers?(scope: string, ferret?: string): Promise<readonly DoomedProcess[]>;
  /** A pane descendant's pinned identity and exact manager-verified ownership, independently of any stored record. */
  ownedProcess?(pid: number, ferret: string): Promise<ProcessSnapshot | undefined>;
  /** Linux: start, parent and exact cgroup from one pinned proc directory. */
  processOf?(pid: number): Promise<ProcessSnapshot | undefined>;
  /** Linux: the command line, to tell a browser a program drives from the person's own. Read for that alone: never said, never logged. */
  commandOf?(pid: number): Promise<string | undefined>;
}

export interface TmuxRunnerOptions {
  /** Terminals' durable launch scopes, keyed by exact tmux session name; independent of the pane's lifetime. */
  readonly scopes?: {
    scopeOf(session: string): Promise<string | undefined>;
    recordScope(session: string, scope: string | undefined): Promise<void>;
  };
  readonly worktrees?: WorktreeGuard;
  readonly tmux: TmuxCommandPort;
  /** Whether a person is typing into a pane; every observation says so. */
  readonly typing?: TypingHold;
  readonly spawn: SpawnPort;
  /**
   * The daemon's ONE launcher with its ONE queue (`server-launch.ts`), shared with the held pipes. Absent: this runner makes its own,
   * which is only right where nothing else launches panes on this tmux server.
   */
  readonly launcher?: ServerLauncher;
  /**
   * Where a bare program name is on the DAEMON's own PATH (`kernel.paths.which`: a lookup, nothing is run). A launch hands the
   * tmux client the ferret's environment, and a program name is found on THAT environment's PATH: a project shell's PATH holds
   * its own folders only, so `tmux` was not found and a shell that carries a `tmux` of its own would have been the one that
   * started the server holding every pane. The launch client is therefore started by the path found here. Absent, or no answer:
   * the bare name, as before.
   */
  readonly locate?: (name: string) => Promise<string | undefined>;
  /** Why no ferret can start on this computer now ({@link Runner.unavailable}); absent: this runner is never said to be blocked. */
  readonly unavailable?: () => Promise<string | undefined>;
  readonly socketPath: string;
  readonly instantOf: (epochSeconds: number) => Instant;
  readonly now: () => Instant;
  /** The argv the pane execs: the harness's command inside the ferret's limits (docs/ferret-limits.md). */
  readonly wrap?: (ferret: string, command: readonly string[]) => Promise<readonly string[]>;
  readonly guardPane?: GuardPane;
  /** Told of every pane this runner started or adopted, with the ferret it runs (the processes and attach proof). */
  readonly remember?: (ferret: string, running: RunningFerret) => Promise<void>;
  /** The kernel guards every delivery write; sleeps use its clock. Absent: delivery refuses before any keys. */
  readonly delivery?: { readonly act: ActRunner; readonly sleep: DeliverySleep; readonly nowMs: () => number };
  /**
   * Armed under test mode (the kernel's `hostFacts.launchGuard()`): consulted before ANY tmux command of a launch, so a
   * real harness is never reached and no server is started for it. A refusal is LOUD: its sentence (a harness name, a
   * filesystem path and an install name, never an environment value) is logged as a warning, and the start answers
   * the closed refusal `real_harness`, which Ferrets turns into the start's reason. Anything else the guard throws
   * (a locator that failed) still rejects the start: it fails closed, never open.
   */
  readonly launchGuard?: TmuxLaunchGuard;
  /**
   * The machine reads behind `identify` (a pid's start) and `signalDescendant` (the tree, the protected pids, the one
   * signal). Absent: `identify` names the pane without a start, and `signalDescendant` signals nothing.
   */
  readonly processes?: PaneProcessHost;
  /** Waits `ms` (the kernel clock in the daemon). Absent: no waiting, so a stop's grace and steps pass at once (a fixture). Only a stop's waits use it. */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * How long a POLITE stop waits, after the harness's interrupt, for the session to end by itself before it ends it as a
   * `now` stop does (default 5 s). A stop is only ever reported done once the session and every process under it are gone.
   */
  readonly politeGraceMs?: number;
  /** How long each step of ending a stubborn process tree waits (default 2 s per step); tests shorten it. */
  readonly treeEnd?: { readonly stepMs: number; readonly pollMs: number };
  /** Where a refused launch is said. */
  readonly log?: Pick<Log, 'warn'>;
  /** Told once a stop of `ferret` has ended its session: its pane leaves Terminals' state and its ring is compacted. A failure is only logged. */
  readonly ended?: (ferret: string) => Promise<void>;
  /**
   * The turn watch's read (`Runner.look`, U4): every look is an act on the pane (`kernel.act(terminal %n, 'read')`, so a
   * hold refuses it), its screen masked inside one `Redaction.read` before it is parsed. Absent: `look` answers nothing.
   */
  readonly look?: {
    readonly act: ActRunner;
    readonly redaction: Redaction;
    readonly digest: FrameDigest;
    /** Gives the event loop back between a big screen's readings (the kernel clock's zero sleep); absent: no yield. */
    readonly yieldToLoop?: () => Promise<void>;
  };
}

/** Which of the harness's blocking surfaces a frame is: a tool-permission prompt, a dialog, or neither (a question form is neither). */
function blockingOf(frame: string): 'permission' | 'dialog' | undefined {
  if (paneBlockingPermission(frame) !== undefined) return 'permission';
  return paneBlockingDialog(frame) !== undefined ? 'dialog' : undefined;
}

/**
 * A dead pane tmux has given NO status and NO signal for. Measured on Ubuntu's tmux 3.4 (the walk of 24 Dec, a real Claude
 * 2.1.353 ended with TERM or KILL while it thought): tmux says the pane is dead but keeps its exit status back until ANY later
 * child of that server ends — waiting alone never brings it (longest seen 107 s), one small child does (the code was there 0.3 s
 * later). So the runner reads again, steps of {@link EXIT_STATUS_STEP_MS} for at most {@link EXIT_STATUS_STEPS} steps (5 s), and
 * starts ONE small child on that same server (`run-shell true`, never into a pane) at the first look and again at step
 * {@link EXIT_STATUS_POKE_AGAIN_STEP}. Still empty after that: "not recorded" (the Warden still takes that for a crash until its own outcome exists).
 */
const EXIT_STATUS_STEP_MS = 250;
const EXIT_STATUS_STEPS = 20;
const EXIT_STATUS_POKE_AGAIN_STEP = 8;
/** The longest one such child is waited for, so a server that hangs holds the reader for this long and nobody else. */
const EXIT_STATUS_POKE_LIMIT_MS = 2_000;

export class TmuxRunner implements Runner {
  readonly key = 'tmux' as RunnerKey;
  /** One launch at a time: `update-environment` is a server-wide option, set and put back inside one launch. */
  #launching: Promise<unknown> = Promise.resolve();
  /** Frames by pane id: recaptured when activity changes, remasked on every look, forgotten when gone or stopped. */
  readonly #frames = new Map<string, CapturedFrame>();
  /** Panes that stayed dead with no status through the whole wait: asked again, they answer at once (the settle asks twice). */
  readonly #exitUnknown = new Set<string>();
  /** The one small child being run on the server right now, shared by every pane that asks while it runs. */
  #poking: Promise<void> | undefined;
  /** A stop increments this after forgetting its frame: an in-flight look may never put that frame back. */
  #stopEpoch = 0;
  /** One capture per pane for a pane draft, held for 150 ms (`replyPane`). */
  readonly #replyReads = new FreshReads<RunnerReplyPane | undefined>();

  readonly #launches = new Map<string, LaunchChain>();
  readonly #stopper: SessionStop;
  readonly #launcher: ServerLauncher;
  private controller(port: TmuxCommandPort, handle: RunnerHandle) {
    return harnessController(port, this.#launches.get(handle));
  }

  constructor(private readonly options: TmuxRunnerOptions) {
    this.#stopper = new SessionStop(options, handle => this.facts(handle));
    this.#launcher =
      options.launcher ??
      new TmuxServerLauncher({
        tmux: options.tmux,
        spawn: options.spawn,
        socketPath: options.socketPath,
        ...(options.locate === undefined ? {} : { locate: options.locate }),
      });
  }

  async start(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>> {
    const launch = this.#launching.then(async () =>
      this.options.worktrees === undefined
        ? await this.launch(spec)
        : await this.options.worktrees.launch<Result<RunningFerret, StartRefusal>>(
            spec.cwd,
            () => err('failed'),
            async () => await this.launch(spec),
          ),
    );
    this.#launching = launch.catch(() => undefined);
    return await launch;
  }

  async resume(spec: RunSpec, _harnessConversationId: string): Promise<Result<RunningFerret, StartRefusal>> {
    // The harness plugin built `spec.command` to resume its conversation; the runner starts it like any other.
    return await this.start(spec);
  }

  async attach(
    handle: RunnerHandle,
    harness?: string,
    screenReader?: RunSpec['screenReader'],
    ferret?: FerretId,
  ): Promise<Result<RunningFerret, AttachRefusal>> {
    if (!PANE_ID.test(handle)) return err('unsupported');
    const facts = await this.facts(handle);
    if (facts === undefined || facts.dead) return err('gone');
    if (!isFerretSession(facts.session)) return err('not-a-ferret');
    if (!TmuxRunner.owns(facts, ferret)) return err('mismatch');
    if (harness !== undefined && (this.#launches.get(handle)?.key !== harness || screenReader !== undefined))
      this.#launches.set(handle, {
        through: new Set(),
        harness: facts.command ?? '',
        key: harness,
        screenReader,
      });
    // Adopted as it is: nothing is sent to the pane, nothing restarted.
    const running: RunningFerret = {
      handle,
      ...(facts.pid > 0 ? { pid: facts.pid } : {}),
      startedAt: facts.created > 0 ? this.options.instantOf(facts.created) : this.options.now(),
    };
    if (ferret !== undefined) this.#stopper.rememberPane(ferret, handle);
    await this.options.remember?.(ferret ?? facts.session.slice(FERRET_TMUX_PREFIX.length), running);
    return ok(running);
  }

  async unavailable(): Promise<string | undefined> {
    return await this.options.unavailable?.();
  }

  async alive(handle: RunnerHandle, ferret?: FerretId): Promise<boolean> {
    if (!PANE_ID.test(handle)) return false;
    const facts = await this.facts(handle);
    // Another ferret's live pane behind a stale handle is not THIS ferret's liveness.
    return facts !== undefined && !facts.dead && TmuxRunner.owns(facts, ferret);
  }

  /**
   * Whether the ferret's own tmux session is PROVEN not there (W2-a, today's `TmuxSessionExitObserver.exitOf` `gone`):
   * tmux answers that it cannot find the session, that the private server holds no session at all (`no current
   * target`: a server kept up empty, e.g. one started before the daemon with `exit-empty` off), or that the private
   * server is not running (which takes every pane with it). Asked by the ferret's session name, never by the handle: pane ids start again when the server does, so a
   * stale handle can name another ferret's pane. A live session, one tmux kept with a dead pane, and every refusal that
   * proves nothing (a socket this daemon may not open, a server that went away mid-request) answer false. Only asks.
   */
  async gone(ferret: FerretId): Promise<boolean> {
    let session: string;
    try {
      session = ferretTmuxSession(ferret);
    } catch {
      return false;
    }
    // `=` is tmux's exact-name match: without it `fy-abc` would also find a session named `fy-abcdef`.
    const present = await this.options.tmux.execute(['has-session', '-t', `=${session}`]).catch(() => undefined);
    if (present === undefined || present.code === 0) return false;
    return isSessionAbsent(present.stderr);
  }

  /**
   * The live pane of the ferret's own session (`Runner.paneOf`): asked by the session name, every target the exact `=name`.
   * A server or session that is proved not there, or one that holds only dead panes, is `'gone'`; any refusal that proves
   * nothing (a socket this daemon may not open, a server that went away mid-request) is `undefined`. Only asks. It trusts
   * the session name alone: ids carry random bytes, and only a process on the daemon's own tmux socket could pre-create `fy-<id>`,
   * which could already drive every pane there.
   */
  async paneOf(ferret: FerretId): Promise<RunnerHandle | 'gone' | undefined> {
    let session: string;
    try {
      session = ferretTmuxSession(ferret);
    } catch {
      return undefined;
    }
    const listed = await this.options.tmux
      .execute(['list-panes', '-s', '-t', `=${session}`, '-F', '#{pane_id}|#{pane_dead}'])
      .catch(() => undefined);
    if (listed === undefined) return undefined;
    if (listed.code !== 0) return isSessionAbsent(listed.stderr) ? 'gone' : undefined;
    const live = listed.stdout
      .split('\n')
      .map(line => line.trim().split('|'))
      .find(([id, dead]) => id !== undefined && PANE_ID.test(id) && dead === '0');
    return live === undefined ? 'gone' : (live[0] as RunnerHandle);
  }

  /**
   * Whether the pane `handle` of `ferret` is PROVEN to be there with its program ended (`Runner.exited`): the session is
   * the ferret's own (named by the ferret, every target the exact `=name`), and `list-panes -s` lists that exact pane id
   * with `pane_dead` 1. A live pane, a pane id the session does not hold (a relaunch replaced it), a session that is not
   * there (that is {@link TmuxRunner.gone}) and every refusal that proves nothing answer `undefined`. It answers the
   * status and signal only, never what the pane shows ({@link TmuxRunner.deadScreen}). A dead pane tmux has given no status or
   * signal for yet is asked for (one small child on the server, see {@link EXIT_STATUS_STEPS}) and waited for up to 5 s through the
   * runner's sleep port; this wait is outside the ferret's queue, so a person's Stop never waits for it.
   */
  async exited(ferret: FerretId, handle: RunnerHandle): Promise<RunnerExit | undefined> {
    if (!PANE_ID.test(handle)) return undefined;
    let session: string;
    try {
      session = ferretTmuxSession(ferret);
    } catch {
      return undefined;
    }
    const key = `${ferret}|${handle}`;
    const look = async (): Promise<PaneExitFacts | undefined> => {
      const listed = await this.options.tmux
        .execute(['list-panes', '-s', '-t', `=${session}`, '-F', PANE_EXIT_FACTS])
        .catch(() => undefined);
      if (listed === undefined || listed.code !== 0) return undefined;
      const pane = parsePaneExits(listed.stdout).find(candidate => candidate.paneId === handle);
      return pane === undefined || !pane.dead ? undefined : pane;
    };
    const answer = (pane: PaneExitFacts): RunnerExit => ({
      ...(pane.status === undefined ? {} : { status: pane.status }),
      ...(pane.signal === undefined ? {} : { signal: pane.signal }),
    });
    const known = (pane: PaneExitFacts): boolean => pane.status !== undefined || pane.signal !== undefined;
    let pane = await look();
    if (pane === undefined) {
      this.#exitUnknown.delete(key);
      return undefined;
    }
    if (known(pane)) {
      this.#exitUnknown.delete(key);
      return answer(pane);
    }
    if (this.#exitUnknown.has(key)) return {};
    // Dead and nothing known: tmux holds the status back until another child of its server ends, so it is asked for, not waited for.
    const wait = this.options.sleep;
    for (let step = 0; step < (wait === undefined ? 1 : EXIT_STATUS_STEPS); step++) {
      if (step === 0 || step === EXIT_STATUS_POKE_AGAIN_STEP) await this.#poke();
      else await wait?.(EXIT_STATUS_STEP_MS);
      pane = await look();
      if (pane === undefined) {
        this.#exitUnknown.delete(key);
        return undefined;
      }
      if (known(pane)) {
        this.#exitUnknown.delete(key);
        return answer(pane);
      }
    }
    this.#exitUnknown.add(key);
    return {};
  }

  /** One small child on this runner's tmux server, never into a pane; bounded; shared while it runs; a failure is no answer. */
  async #poke(): Promise<void> {
    if (this.#poking === undefined) {
      const run = this.options.tmux.execute(['run-shell', 'true']).then(
        () => undefined,
        () => undefined,
      );
      const limit = this.options.sleep?.(EXIT_STATUS_POKE_LIMIT_MS) ?? Promise.resolve();
      this.#poking = Promise.race([run, limit]).finally(() => {
        this.#poking = undefined;
      });
    }
    await this.#poking;
  }

  /**
   * The masked screen of a pane {@link TmuxRunner.exited} proves dead (`Runner.deadScreen`), for the ferret's stored last
   * screen and nothing else: the proof is asked again here (a pane that is live, another ferret's or replaced answers
   * `undefined`), the screen is read through the same act and redaction a look uses, so a hold refuses it, and the whole
   * masked frame is returned (the keeper bounds it). `undefined` with no look wiring, a hold, or an unreadable screen.
   */
  async deadScreen(ferret: FerretId, handle: RunnerHandle): Promise<string | undefined> {
    if ((await this.exited(ferret, handle)) === undefined) return undefined;
    const watch = this.options.look;
    if (watch === undefined) return undefined;
    const acted = await watch
      .act(targetRef('terminal', handle), 'read', async () => {
        const captured = await this.options.tmux.execute(['capture-pane', '-p', '-t', handle]);
        if (captured.code !== 0) return { kind: 'content' as const };
        return await watch.redaction.read(async scope => ({
          kind: 'content' as const,
          data: (await maskedScreen(scope, captured.stdout, watch.yieldToLoop)) as never,
        }));
      })
      .catch(() => undefined);
    if (acted === undefined || !acted.ok || typeof acted.value.data !== 'string') return undefined;
    return acted.value.data;
  }

  /**
   * The pane behind `handle` now, read only (`list-panes -a`: the one question tmux answers EXACTLY by pane id, where
   * `display-message -t %n` answers the current pane for an id that is gone). `'gone'` only when a server that answered
   * does not list the pane, or tmux says it has no server; every other failure proves nothing and is `undefined`. A pane
   * outside a ferret's session, or (with `ferret` named) in another ferret's, is not vouched for (`undefined`). A dead pane
   * tmux keeps has no pid.
   */
  async identify(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneIdentity | 'gone' | undefined> {
    if (!PANE_ID.test(handle)) return undefined;
    const listed = await this.options.tmux.execute(['list-panes', '-a', '-F', PANE_FACTS]).catch(() => undefined);
    if (listed === undefined) return undefined;
    if (listed.code !== 0) return isTmuxServerAbsent(listed.stderr) ? 'gone' : undefined;
    const facts = listed.stdout
      .split('\n')
      .map(parsePaneFacts)
      .find(candidate => candidate?.paneId === handle);
    if (facts === undefined) return 'gone';
    // Another ferret's pane behind a stale handle: it is not THIS ferret's pane, so nothing about it (its process tree
    // above all) is told for this ferret. Not `'gone'` either: the ferret's own pane may be elsewhere, so it is unknown.
    if (!isFerretSession(facts.session)) {
      this.options.log?.warn(
        `Not telling which process pane ${handle} runs: its tmux session name "${facts.session}" is not a ferret's session.`,
        { handle },
      );
      return undefined;
    }
    if (!TmuxRunner.owns(facts, ferret)) {
      this.options.log?.warn(
        `Not telling which process pane ${handle} runs: its tmux session name "${facts.session}" is not this ferret's session "${ferret === undefined ? '' : ferretTmuxSession(ferret)}", so the handle is stale and the pane belongs to another ferret.`,
        { handle },
      );
      return undefined;
    }
    if (facts.dead || facts.pid <= 0) return { handle };
    const start = await this.options.processes?.startOf(facts.pid).catch(() => undefined);
    if (start === undefined && this.options.processes !== undefined)
      this.options.log?.warn(
        `Pane ${handle} is named without a process start: the start ticks of its process (pid ${String(facts.pid)}) could not be read, so a later signal cannot prove it is the same process.`,
        { handle },
      );
    return { handle, pid: facts.pid, ...(start === undefined ? {} : { processStart: String(start) }) };
  }

  /**
   * ONE signal to ONE pid, and only a pid PROVED to be a descendant of this pane's root with this start at this moment.
   * The proof is the tree read now (`rootPid`'s descendants, each with its own start), never what the caller remembers;
   * the start is read again immediately before the signal, and the root must be the same run on both sides of the tree
   * read. Refused (`false`, nothing sent): no process host, a signal other than SIGTERM or SIGKILL, a pid that is not a
   * plain pid above init, a caller that could not read the start, a pane that is gone, dead or not a ferret's, a tree that
   * could not be read, a pid that is the root, not below it or reused, and a protected pid (the daemon or a parent of
   * it, which a daemon started from inside a ferret's pane would otherwise be). Nothing is written to the pane. The
   * `ferret` is required: a pane that is another ferret's (a stale handle a restarted server handed out again) is refused
   * as `identify` refuses it, so its process tree is never read or signalled for this ferret.
   */
  async signalDescendant(
    handle: RunnerHandle,
    pid: number,
    start: string | undefined,
    signal: 'SIGTERM' | 'SIGKILL',
    ferret: FerretId,
  ): Promise<boolean> {
    const host = this.options.processes;
    if (host === undefined || (signal !== 'SIGTERM' && signal !== 'SIGKILL')) return false;
    if (!Number.isSafeInteger(pid) || pid <= 1 || start === undefined || start === '') return false;
    // The type says the ferret is there; a caller that is not typed (or a cast) must not turn "no ferret" into "any ferret".
    if ((ferret as FerretId | undefined) === undefined) return false;
    const pane = await this.identify(handle, ferret);
    if (pane === undefined || pane === 'gone' || pane.pid === undefined || pane.processStart === undefined)
      return false;
    if (pid === pane.pid || (await host.protectedPids()).includes(pid)) return false;
    const tree = await host.tree(pane.pid).catch(() => undefined);
    if (tree === undefined || tree.kind !== 'read') return false;
    const target = tree.rows.find(candidate => candidate.pid === pid && String(candidate.start) === start);
    if (target === undefined) return false;
    // The pane root must still be the run identified above, and the target still the run proved below it.
    const rootNow = await host.startOf(pane.pid).catch(() => undefined);
    const targetNow = await host.startOf(pid).catch(() => undefined);
    if (rootNow === undefined || String(rootNow) !== pane.processStart) return false;
    if (targetNow === undefined || String(targetNow) !== start) return false;
    try {
      host.signal(pid, signal);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ESRCH' || code === 'EPERM') return false;
      throw error;
    }
  }

  /**
   * Ends the named descendants of this pane, each with all it started and from the top down, so that no shell goes on with the next command
   * of its line, over the very steps a stop of the pane takes (`session-tree-end.ts`): SIGTERM, then SIGKILL, every one by number and start with a fresh read right before each signal, never a
   * protected process, another ferret's, or a program of the person's own. The proof that a target stands below THIS pane is
   * {@link signalDescendant}'s. No scope is swept: what is not below a proved target is not this call's.
   */
  async endDescendants(
    handle: RunnerHandle,
    targets: readonly RunnerDescendant[],
    ferret: FerretId,
  ): Promise<readonly number[]> {
    const every = targets.map(target => target.pid);
    const host = this.options.processes;
    // The type says the ferret is there; a caller that is not typed must not turn "no ferret" into "any ferret".
    if (host === undefined || (ferret as FerretId | undefined) === undefined) return every;
    const pane = await this.identify(handle, ferret);
    if (pane === undefined || pane === 'gone' || pane.pid === undefined || pane.processStart === undefined)
      return every;
    const root = pane.pid;
    const chain = await host.protectedPids();
    const tree = await host.tree(root);
    if (tree.kind !== 'read' || String(await host.startOf(root)) !== pane.processStart) return every;
    const proved = targets.flatMap(({ pid, start }): DoomedProcess[] => {
      const row = tree.rows.find(candidate => candidate.pid === pid && String(candidate.start) === start);
      return row === undefined || pid <= 1 || pid === root || chain.includes(pid) ? [] : [{ pid, start: row.start }];
    });
    const name = async (roots: readonly DoomedProcess[]) => await nameDoomed(host, roots, undefined, ferret);
    // A naming that fails here fails the call: no signal went out yet.
    const doomed = await name(proved);
    // FROM HERE ON IT NEVER THROWS: a signal may have gone out, and "it failed" would be read as "nothing was stopped".
    const unended = new Set<number>();
    const leaves = (left: readonly DoomedProcess[]): void => {
      // What is left belongs to the target it was named below; one found later, below no target any more, counts for all of them.
      for (const { root: above } of left)
        for (const { pid } of proved) if (above === pid || !every.includes(above ?? 0)) unended.add(pid);
    };
    /** Only a sure answer says that a process is gone: one that cannot be read still runs. */
    const runs = async (pid: number, start: string | number): Promise<boolean> => {
      try {
        // One that has ended and that its parent has not read yet still has a start: it runs no more, and only the second look can tell.
        const now = host.processOf === undefined ? await host.startOf(pid) : (await host.processOf(pid))?.start;
        return now !== undefined && String(now) === String(start);
      } catch {
        return true;
      }
    };
    const sleep = this.options.sleep ?? (async () => {});
    const times = this.options.treeEnd ?? DEFAULT_TREE_END_TIMES;
    try {
      await endFromTheTop(host, doomed, `the jobs of ${ferret}`, sleep, times, name);
    } catch (error) {
      if (error instanceof StillRunningError) leaves(error.left);
      else {
        // It broke off half way (a tree that could not be read again): each process that was named is looked at anew. One that got its
        // signal needs a moment to go, so it is given the time a step has: "still runs" is said of what then still does.
        const { stepMs, pollMs } = times;
        const running = async (): Promise<readonly DoomedProcess[]> => {
          const found = await Promise.all(doomed.map(async each => ((await runs(each.pid, each.start)) ? [each] : [])));
          return found.flat();
        };
        let left = await running();
        for (let waited = 0; left.length > 0 && waited < stepMs; waited += pollMs) {
          await sleep(pollMs);
          left = await running();
        }
        leaves(left);
      }
    }
    const still: number[] = [];
    for (const { pid, start } of targets)
      if (unended.has(pid) || start === undefined || (await runs(pid, start))) still.push(pid);
    return still;
  }

  async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: FerretId): Promise<DeliveryOutcome> {
    const pane = await this.guardedPane(handle, ferret);
    // In particular, ComposerUnconfirmedError and PaneStrandedError propagate without a retry: typed is not lost.
    try {
      const movedLooks = delivery.starting === true ? STARTING_MOVED_LOOKS : 0;
      return await new TmuxPaneDelivery(this.controller(pane.port, handle), pane.sleep, { movedLooks }).deliver(
        pane.session,
        delivery.text,
        { resumeMenuChoice: delivery.resumeMenuChoice, harness: this.#launches.get(handle)?.key ?? '' },
        delivery.beforeWrite,
      );
    } catch (error) {
      throw typedNotLost(error, pane.written());
    }
  }

  /**
   * Puts one message into a BUSY ferret pane's own queue (today's `TmuxPaneQueue`, unchanged), through the SAME guarded
   * binding `deliver` uses: every write is acted on under `kernel.act(terminal %n, 'keys')` by this runner itself (a hold
   * types nothing), re-checked against the exact live pane in the write, and never raw. A caller must not wrap it again.
   * `options.sendNow` is the harness's chord (Claude Code: `C-x C-s`): pressed ONCE, as one key press, in place of Enter.
   */
  async queue(
    handle: RunnerHandle,
    text: string,
    ferret?: FerretId,
    options?: RunnerQueueOptions,
  ): Promise<QueueOutcome> {
    if (this.#launches.get(handle)?.screenReader !== undefined)
      throw new PaneNotReadyError('This harness exposes no native queue', 'busy');
    const pane = await this.guardedPane(handle, ferret);
    try {
      return await new TmuxPaneQueue(this.controller(pane.port, handle), pane.sleep).queue(
        pane.session,
        text,
        options?.sendNow,
        options?.beforeWrite,
      );
    } catch (error) {
      throw typedNotLost(error, pane.written());
    }
  }

  /**
   * Today's interrupt (`SessionSendService.interruptLocked` over `TmuxSendTerminal.pressStopKey`): reads the exact
   * ferret pane, and presses the HARNESS's stop key — one keystroke, never a second — only when `shouldPressStopKey`
   * says so for what it read; then reads the pane again so the caller can tell a turn interrupted from a pane handed
   * back. Through the same guarded binding `deliver` uses: the keystroke is acted on under
   * `kernel.act(terminal %n, 'keys')` by this runner itself (a hold presses nothing) and re-checked against the live
   * pane in the write. NEVER `C-c`: that is `signal`'s raw interrupt, which quits Codex at an idle prompt.
   *
   * A press refused because the screen moved (a new line of the answer came between the read and the key) is known to
   * have pressed nothing, so the pane is read and judged anew, for about a second; then it is `not_ready`/`busy`.
   *
   * Every other failure before the press is answered as `not_ready`/`exited` with NOTHING pressed: a first read that
   * failed, a pane not live, or a press the binding refused because the pane is another one now (a stop at a pane that
   * is no longer the one bound is a stop at a gone ferret pane). A hold that refused the press is its closed code.
   */
  async stopTurn(handle: RunnerHandle, stop: RunnerStop, ferret?: FerretId): Promise<RunnerStopOutcome> {
    return await this.#stop(handle, stop, stop.refuseOverPrompt === true, ferret);
  }

  /**
   * `stopTurn`'s press. `overPrompt: false` is the person's own interrupt (today's rule: pressed whenever
   * `shouldPressStopKey` says so). `true` is a send-now's stop and an unattended caller's (`RunnerStop.refuseOverPrompt`): the frame read INSIDE the act must also show no
   * blocking prompt and no startup wait, since a permission that came up after the caller's own read can sit beneath a
   * still-drawn active-work line, and Escape would then answer it "no" for the person. Nothing is pressed then.
   */
  async #stop(
    handle: RunnerHandle,
    stop: RunnerStop,
    overPrompt: boolean,
    ferret?: FerretId,
  ): Promise<RunnerStopOutcome> {
    // Closed by the contract's type; refused here as well, so no caller can make this press another key.
    if (!STOP_KEYS.has(stop.key)) throw new PaneDeliveryError('that is not a harness stop key');
    const pane = await this.guardedPane(handle, ferret);
    const tmux = this.controller(pane.port, handle);
    try {
      const until = pane.nowMs() + STOP_FOR_MS;
      for (;;) {
        // The screen alone, never the composer's ink: the fewer reads a look makes, the more looks fit in.
        const before = await tmux.state(pane.session, { history: false }).catch(() => undefined);
        if (before === undefined || !before.alive || before.dead)
          throw new PaneNotReadyError('the ferret pane is no longer live', 'exited');
        const working = paneShowsActiveWork(before.visible);
        // EVERY stop, the person's own and voice's included: an open structured-question form takes the stop key as its
        // cancel, so it is withheld whatever the idle rule says, and the caller is told the form is why.
        if (paneShowsQuestionForm(before.visible) !== undefined) return { pressed: false, working, questionOpen: true };
        // Where only the log speaks for a running turn, a prompt on the screen is what the key would answer.
        const guarded = overPrompt || (stop.turnRuns === true && !working);
        if (guarded && (blockedByDialog(before.visible) || paneShowsStartupWait(before.visible)))
          return { pressed: false, working };
        if (!shouldPressStopKey(working, stop)) return { pressed: false, working };
        const pressed = await tmux.sendKey(pane.session, stop.key).then(
          () => true,
          (error: unknown) => {
            // Only tmux's own word that it sent no key allows another try: a second Escape opens something else in Claude.
            if (error instanceof PaneMovedError) return false;
            throw error;
          },
        );
        if (pressed) break;
        if (pane.nowMs() >= until)
          throw new PaneNotReadyError('the screen kept moving under the stop key, so nothing was pressed', 'busy');
        await pane.sleep(STOP_LOOK_MS);
      }
      const after = await tmux.state(pane.session, { history: false }).catch(() => undefined);
      return {
        pressed: true,
        ...(after === undefined || !after.alive || after.dead ? {} : { working: paneShowsActiveWork(after.visible) }),
      };
    } catch (error) {
      const written = pane.written();
      if (written.refused === undefined && written.blocked !== undefined && runnerDeliveryFailure(error) === undefined)
        throw new PaneNotReadyError(BLOCKED_SENTENCES[written.blocked], BLOCKED_WHY[written.blocked]);
      throw typedNotLost(error, { ...written, typings: 0 });
    }
  }

  /**
   * Today's `TmuxSessionLifecycleLauncher.settled`: waits, boundedly, for the harness to finish its own startup now
   * that its first turn is in (`TmuxPaneDelivery.waitStartupSettled`, unchanged). It reads the SAME exact pane
   * `deliver` bound, through that binding (every read re-proves the pane is the one first seen, so a pane that died or
   * was replaced reads as exited), and it writes NOTHING: any write it asked for would be refused before tmux saw it.
   * Its reads are not acted on, exactly like `deliver`'s own frame reads. A pane that dies rejects with
   * `PaneStartupExitedError`, whose `parked` says whether a frame showed the first turn parked first.
   */
  async settled(handle: RunnerHandle, ferret?: FerretId): Promise<'settled' | 'timed-out'> {
    const pane = await this.guardedPane(handle, ferret);
    const reading = onlyReads(pane.port, 'a startup wait writes nothing');
    return await new TmuxPaneDelivery(this.controller(reading, handle), pane.sleep).waitStartupSettled(pane.session);
  }

  /**
   * `Runner.answerDevChannels`: Claude Code's development-channels confirm, answered at launch through the SAME guarded
   * binding a delivery uses (its one key is acted on under `kernel.act(terminal %n, 'keys')`), and nothing else.
   */
  async answerDevChannels(handle: RunnerHandle, ferret?: FerretId): Promise<'answered' | 'absent'> {
    // The key is written only if tmux still finds the dialog on screen IN the write: a screen redrawn since the frame
    // that recognised it (the selection moved, another dialog drawn over it) is declined, never answered blind.
    const pane = await this.guardedPane(handle, ferret, DEV_CHANNELS_ON_SCREEN);
    try {
      return await new TmuxPaneDelivery(this.controller(pane.port, handle), pane.sleep).answerDevChannels(pane.session);
    } catch (error) {
      // The pane is the same but the screen is not the dialog any more: nothing was pressed, and nothing is answered.
      if (pane.written().blocked === 'moved') return 'absent';
      throw error;
    }
  }

  /**
   * `Runner.answerModelSwitch`: Claude Code's "Switch model?" or "Change effort level?" confirm, answered Yes through the SAME guarded binding the
   * development-channels answer uses (one key, acted on under `kernel.act(terminal %n, 'keys')`), and only for the model
   * `requested` — the model or level a Ferretry-sent command named. No second key-presser exists for it.
   */
  async answerModelSwitch(
    handle: RunnerHandle,
    requested: string,
    ferret?: FerretId,
  ): Promise<'answered' | 'absent' | 'awaiting'> {
    // The key is written only if tmux still finds the dialog and its selected first row on screen IN the write.
    const pane = await this.guardedPane(handle, ferret, switchOnScreen(requested));
    try {
      return await new TmuxPaneDelivery(this.controller(pane.port, handle), pane.sleep).answerModelSwitch(
        pane.session,
        requested,
        pane.expectRows,
      );
    } catch (error) {
      if (pane.written().blocked === 'moved') return 'absent';
      throw error;
    }
  }

  /**
   * Today's `PaneScreenReader.text`: the visible screen of the ferret pane behind `handle`, dead or alive, for its
   * harness to explain a failed start. Only a ferret's own pane is read (a person's shell answers `''`), only by its
   * exact id, and nothing is written. The text goes to the caller and is never logged here.
   */
  async lastScreen(handle: RunnerHandle, ferret?: FerretId): Promise<string> {
    if (!PANE_ID.test(handle)) return '';
    const facts = await this.facts(handle);
    if (facts === undefined || !isFerretSession(facts.session) || !TmuxRunner.owns(facts, ferret)) return '';
    const captured = await this.options.tmux.execute(['capture-pane', '-p', '-t', handle]);
    return captured.code === 0 ? captured.stdout : '';
  }

  /**
   * ONE read-only binding of the exact live ferret pane behind `handle` for a read: only questions reach tmux (anything
   * else is refused before it), and every read re-proves the pane is the one first seen. Not an act, like `settled`'s.
   */
  private async readingPane(
    handle: RunnerHandle,
    ferret?: FerretId,
  ): Promise<{ readonly tmux: ReturnType<typeof harnessController>; readonly session: string }> {
    const pane = await this.guardedPane(handle, ferret);
    return {
      tmux: this.controller(onlyReads(pane.port, 'a pane read writes nothing'), handle),
      session: pane.session,
    };
  }

  /** Today's `TmuxSendTerminal.observe`: one read of the pane for a send. Total: nothing live reads `undefined`. */
  async observe(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneObservation | undefined> {
    try {
      const ports = { tmux: this.options.tmux, redaction: this.options.look?.redaction, typing: this.options.typing };
      return await observePane(ports, await this.readingPane(handle, ferret), handle);
    } catch {
      return undefined;
    }
  }

  /** Today's `TmuxSendTerminal.heldAt`: rejects when the pane cannot be read (an unread pane proves nothing). */
  async heldAt(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerHeldAt | undefined> {
    const { tmux, session } = await this.readingPane(handle, ferret);
    return await new ComposerActs(tmux, session, noSleep).heldAt(text);
  }

  /** Today's `TmuxSendTerminal.clearComposer`, every `C-u` through the guarded binding (`kernel.act` on the pane). */
  async clearComposer(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerComposerCleared> {
    const pane = await this.guardedPane(handle, ferret);
    try {
      return await new ComposerActs(this.controller(pane.port, handle), pane.session, pane.sleep).clearComposer(text);
    } catch (error) {
      throw typedNotLost(error, { ...pane.written(), typings: 0 });
    }
  }

  /** Today's `TmuxSendTerminal.submitComposer`: one Enter through the guarded binding. */
  async submitComposer(
    handle: RunnerHandle,
    text: string,
    strict = false,
    ferret?: FerretId,
  ): Promise<RunnerComposerSubmitted> {
    const pane = await this.guardedPane(handle, ferret);
    try {
      return await new ComposerActs(this.controller(pane.port, handle), pane.session, pane.sleep).submitComposer(
        text,
        strict,
      );
    } catch (error) {
      throw typedNotLost(error, { ...pane.written(), typings: 0 });
    }
  }

  /**
   * Today's `TmuxSendTerminal.stopActiveTurn`: the harness's stop under `stopTurn`'s rule (one keystroke, never `C-c`),
   * then a bounded wait for a prompt that is NOT a failure when it gives up, then one read of the pane.
   */
  async stopActiveTurn(
    handle: RunnerHandle,
    stop: RunnerStop,
    ferret?: FerretId,
  ): Promise<RunnerPaneObservation | undefined> {
    const stopped = await this.#stop(handle, stop, true, ferret);
    if (!stopped.pressed) return await this.observe(handle, ferret);
    const pane = await this.guardedPane(handle, ferret).catch(() => undefined);
    if (pane !== undefined)
      await new TmuxPaneDelivery(this.controller(pane.port, handle), pane.sleep)
        .waitReady(pane.session)
        .catch(() => undefined);
    return await this.observe(handle, ferret);
  }

  /**
   * Structured questions: ONE capture of the live ferret pane for the question-form driver (today's `TmuxController.state`):
   * the visible screen and the scrollback, each masked inside one `Redaction.read` (the scrollback tailed to what the masker
   * takes, at a line boundary) and only then handed on, everything inside ONE `kernel.act(terminal %n, 'read')` so a hold
   * refuses the whole read. Reads only. Total: a pane that is gone, not a ferret's own, unreadable or held reads `undefined`.
   */
  async formCapture(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerFormCapture | undefined> {
    const watch = this.options.look;
    if (watch === undefined || !PANE_ID.test(handle)) return undefined;
    const tmux = this.options.tmux;
    const acted = await watch
      .act(targetRef('terminal', handle), 'read', async () => {
        const facts = await this.facts(handle);
        if (facts === undefined || !isFerretSession(facts.session) || !TmuxRunner.owns(facts, ferret))
          return { kind: 'content' as const };
        if (facts.dead)
          return {
            kind: 'content' as const,
            data: { alive: true, dead: true, promptReady: false, activeWork: false, visible: '', history: '' } as never,
          };
        const [visible, history, cursor] = await Promise.all([
          tmux.execute(['capture-pane', '-p', '-t', handle]),
          tmux.execute(['capture-pane', '-p', '-S', `-${String(FORM_HISTORY_LINES)}`, '-t', handle]),
          tmux.execute(['display-message', '-p', '-t', handle, '#{cursor_x}|#{cursor_y}']),
        ]);
        const [cursorX, cursorY] = cursor.code === 0 ? cursorOf(cursor.stdout) : [];
        if (visible.code !== 0) return { kind: 'content' as const };
        const earlier = history.code === 0 ? tailAtLine(history.stdout, FORM_HISTORY_CHARS) : '';
        return await watch.redaction.read(async scope => {
          const shown = await maskedScreen(scope, visible.stdout, watch.yieldToLoop);
          const state = paneStateFrom(
            { dead: false },
            shown,
            earlier === '' ? '' : await maskedScreen(scope, earlier, watch.yieldToLoop),
          );
          return {
            kind: 'content' as const,
            data: {
              alive: true,
              dead: false,
              promptReady: state.promptReady,
              activeWork: paneShowsActiveWork(shown),
              visible: state.visible,
              history: state.history,
              ...(blockingOf(shown) === undefined ? {} : { blocking: blockingOf(shown) }),
              ...(blockingOf(shown) === 'dialog' ? { dialog: readDialogFrame(shown) } : {}),
              ...(cursorX === undefined || cursorY === undefined ? {} : { cursorX, cursorY }),
            } satisfies RunnerFormCapture as never,
          };
        });
      })
      .catch(() => undefined);
    if (acted === undefined || !acted.ok) return undefined;
    return acted.value.data === undefined ? undefined : (acted.value.data as unknown as RunnerFormCapture);
  }

  /**
   * Reply streaming: ONE masked capture of the live ferret pane for a pane draft (`Runner.replyPane`), like
   * {@link TmuxRunner.formCapture} in every guard (one `read` act, a pane that is gone, dead, held or not the ferret's own
   * answers `undefined`/dead, nothing written) but holding its answer for 150 ms so any number of readers cost one capture.
   */
  async replyPane(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerReplyPane | undefined> {
    const watch = this.options.look;
    if (watch === undefined || !PANE_ID.test(handle)) return undefined;
    return await this.#replyReads.get(`${handle}|${ferret ?? ''}`, Date.parse(this.options.now()), async () => {
      const tmux = this.options.tmux;
      const acted = await watch
        .act(targetRef('terminal', handle), 'read', async () => {
          const facts = await this.facts(handle);
          if (facts === undefined || !isFerretSession(facts.session) || !TmuxRunner.owns(facts, ferret))
            return { kind: 'content' as const };
          if (facts.dead) return { kind: 'content' as const, data: DEAD_REPLY_PANE as never };
          const [shown, size] = await Promise.all([
            tmux.execute(['capture-pane', '-p', '-S', `-${String(RUNNER_REPLY_PANE_LINES)}`, '-t', handle]),
            tmux.execute(['display-message', '-p', '-t', handle, '#{pane_width}|#{pane_height}']),
          ]);
          const shape = size.code === 0 ? parsePaneSize(size.stdout) : undefined;
          if (shown.code !== 0 || shape === undefined) return { kind: 'content' as const };
          return await watch.redaction.read(async scope => ({
            kind: 'content' as const,
            data: replyPaneOf(await maskedScreen(scope, shown.stdout, watch.yieldToLoop), shape) as never,
          }));
        })
        .catch(() => undefined);
      if (acted === undefined || !acted.ok) return undefined;
      return acted.value.data === undefined ? undefined : (acted.value.data as unknown as RunnerReplyPane);
    });
  }

  /**
   * Structured questions: ONE key of the closed {@link FORM_KEYS} typed at the pane through the guarded binding (every
   * write is `kernel.act(terminal %n, 'keys')`, so a Vault hold types nothing and rejects `held`), exactly as `deliver`'s.
   */
  async formKey(
    handle: RunnerHandle,
    key: FormKey,
    ferret?: FerretId,
    options?: Pick<RunnerStop, 'refuseOverPrompt'> & { readonly last?: () => boolean },
  ): Promise<void> {
    if (!(FORM_KEYS as readonly string[]).includes(key))
      throw new TypeError('that key is not one a form is driven with');
    if (options?.refuseOverPrompt === true) {
      // The unattended Escape has its own final refusal inside `stopTurn`; a last look cannot be run right before ITS send, so it is refused.
      if (options.last !== undefined)
        throw new PaneNotReadyError('a last look cannot guard the unattended stop', 'busy');
      if (key !== 'Escape')
        throw new PaneNotReadyError('prompt refusal is supported only for the Escape stop key', 'dialog');
      const stopped = await this.stopTurn(handle, { key, whenIdle: false, refuseOverPrompt: true }, ferret);
      if (!stopped.pressed)
        throw new PaneNotReadyError(
          'the runner withheld the unattended Escape',
          stopped.questionOpen === true || stopped.working === true ? 'dialog' : 'busy',
        );
      return;
    }
    // The caller's last word is run by the binding itself, inside its write, after EVERY read the write makes (the pane
    // metadata is read again there) and immediately before tmux gets the key, with nothing awaited between.
    const pane = await this.guardedPane(handle, ferret, undefined, options?.last);
    try {
      await this.controller(pane.port, handle).sendKey(pane.session, key);
    } catch (error) {
      if (pane.calledOff()) throw new PaneNotReadyError('the key was called off at the last moment', 'busy');
      throw typedNotLost(error, { ...pane.written(), typings: 0 });
    }
  }

  /** Live model switch: ONE row digit of the closed {@link PICKER_KEYS}, guarded exactly as {@link TmuxRunner.formKey}. */
  async pickerKey(handle: RunnerHandle, key: PickerKey, ferret?: FerretId): Promise<void> {
    if (!(PICKER_KEYS as readonly string[]).includes(key))
      throw new TypeError('that key is not one a model picker is driven with');
    const pane = await this.guardedPane(handle, ferret);
    try {
      await this.controller(pane.port, handle).sendKey(pane.session, key);
    } catch (error) {
      throw typedNotLost(error, { ...pane.written(), typings: 0 });
    }
  }

  /** Structured questions: `text` pasted as one bracketed paste through the guarded binding, as {@link TmuxRunner.formKey}. */
  async formPaste(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<void> {
    const pane = await this.guardedPane(handle, ferret);
    try {
      await this.controller(pane.port, handle).paste(pane.session, text);
    } catch (error) {
      throw typedNotLost(error, pane.written());
    }
  }
  /**
   * One look at the live ferret pane behind `handle` for the turn watch (`Runner.look`): the activity stamp, the screen
   * captured again only when it may have changed (re-proving then that the pane is still a live ferret's own), masked
   * by `maskedScreen` (a value wrapped at the pane's edge, or broken by the harness UI inside its indent or box,
   * included) and only then parsed. Everything inside ONE act on the pane: a hold refuses the whole read and nothing is captured. Total: a
   * pane that is gone, dead, not a ferret's, unreadable or held answers `undefined`. Never writes.
   */
  async look(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerLook | undefined> {
    const watch = this.options.look;
    if (watch === undefined || !PANE_ID.test(handle)) return undefined;
    const tmux = this.options.tmux;
    const nothing = { kind: 'content' as const };
    const epoch = this.#stopEpoch;
    const acted = await watch
      .act(targetRef('terminal', handle), 'read', async () => {
        const asked = await tmux.execute(['display-message', '-p', '-t', handle, paneActivityFormat]);
        const activity = asked.code === 0 ? parsePaneActivity(asked.stdout) : undefined;
        if (activity === undefined || activity.dead || activity.paneId !== handle) {
          this.#frames.delete(handle);
          return nothing;
        }
        let frame = this.#frames.get(handle);
        // A cached frame is keyed by the pane id, which another ferret's pane can take over: a look FOR a ferret proves the
        // pane is that ferret's own before the cache is used (a fresh capture proves it below).
        if (ferret !== undefined && frame !== undefined && capturedFrameIsCurrent(frame, activity)) {
          const facts = await this.facts(handle);
          if (facts === undefined || !TmuxRunner.owns(facts, ferret)) {
            this.#frames.delete(handle);
            return nothing;
          }
        }
        if (frame === undefined || !capturedFrameIsCurrent(frame, activity)) {
          // A fresh capture re-proves the pane is a live ferret's own: a person's shell is never read.
          const facts = await this.facts(handle);
          if (facts === undefined || facts.dead || !isFerretSession(facts.session) || !TmuxRunner.owns(facts, ferret)) {
            this.#frames.delete(handle);
            return nothing;
          }
          const capturedAtSecond = Math.floor(Date.parse(this.options.now()) / 1_000);
          const captured = await tmux.execute(['capture-pane', '-p', '-t', handle]);
          if (captured.code !== 0) {
            this.#frames.delete(handle);
            return nothing;
          }
          frame = { activity, visible: captured.stdout, capturedAtSecond };
          if (this.#stopEpoch === epoch) this.#frames.set(handle, frame);
        }
        const visible = frame.visible;
        return await watch.redaction.read(async scope => ({
          kind: 'content' as const,
          data: harnessTurnLook(
            paneStateFrom(activity, await maskedScreen(scope, visible, watch.yieldToLoop)),
            watch.digest,
            this.#launches.get(handle),
          ) as never,
        }));
      })
      .catch(() => undefined);
    if (acted === undefined || !acted.ok) return undefined;
    return acted.value.data === undefined ? undefined : (acted.value.data as unknown as RunnerLook);
  }

  /**
   * The exact live ferret pane behind `handle`, bound for writing: every target is rebound to this handle, every read
   * re-proves the pane is the one first seen, and every write is acted on under `kernel.act` and guarded in the server.
   */
  private async guardedPane(
    handle: RunnerHandle,
    ferret?: FerretId,
    /** Text every write of this binding requires to still be on the screen, re-proved by tmux in the write itself. */
    onScreen?: readonly string[],
    /** A synchronous last word on a write: run right before tmux gets it, after every read of the write; `false` sends nothing. */
    last?: () => boolean,
  ): Promise<{
    readonly port: TmuxCommandPort;
    /** Whether the `last` look called a write off (it was not sent). */
    readonly calledOff: () => boolean;
    /** Whole rows every LATER write of this binding requires on screen too, learned from the frame that recognised the dialog. */
    readonly expectRows: (rows: readonly string[]) => void;
    readonly session: string;
    readonly sleep: DeliverySleep;
    readonly nowMs: () => number;
    /** What this binding's writes did so far: payload typings, an act's refusal, a write the binding refused. */
    readonly written: () => WriteRecord;
  }> {
    const gone = (): PaneNotReadyError => new PaneNotReadyError('the ferret pane is no longer live', 'exited');
    if (!PANE_ID.test(handle)) throw gone();
    const original = await this.facts(handle, true);
    if (
      original === undefined ||
      original.dead ||
      !isFerretSession(original.session) ||
      // Another ferret's pane behind a stale handle: nothing is typed, pressed or read, as for a pane that is gone.
      !TmuxRunner.owns(original, ferret) ||
      original.command === undefined ||
      original.cursorRow === undefined
    )
      throw gone();
    const guard = this.options.delivery;
    // No act runner bound: nothing may write here (fail closed), said as the kernel's own code for it.
    if (guard === undefined) throw new PaneHeldError('holds_unavailable');
    // The binding's program is the one the pane runs when the FIRST key is sent, not when the binding was made: a first
    // turn is bound while the launch's wrappers are still exec'ing at the pane's one pid (`systemd-run --user --scope`
    // takes ~60 ms to reach the harness), and a program pinned then made the harness's own first frame read as a pane
    // that was no longer live, so every limited ferret's first turn failed untyped. Until a write is attempted, a pane
    // bound while it ran a launch wrapper moves along the launch chain only: another wrapper keeps waiting and the
    // harness the launch spec named is pinned. Any other program (a shell, a harness that exited) is not adopted and the
    // read answers "no longer live". From the first write on the program is fixed, and the server compares every write.
    const chain = this.#launches.get(handle);
    let binding = original;
    let wrote = false;
    let observed = original;
    let typings = 0;
    let refused: RefusalCode | undefined;
    let blocked: BindingBlock | undefined;
    let calledOff = false;
    let onScreenRows: readonly string[] = [];
    /** After the server's guard refused a write: `moved` when only the cursor row differs from the bound pane. */
    const whyRefused = async (): Promise<BindingBlock> => {
      const now = await this.facts(handle, true).catch(() => undefined);
      return now !== undefined && sameBinding(now, binding) ? 'moved' : 'gone';
    };
    // Reuse today's delivery unchanged. Its commands use a validated session name, but every target is rebound to
    // this exact live handle, so a changed active pane or a replacement session cannot receive the message.
    const bound: TmuxCommandPort = {
      execute: async (args, stdin) => {
        const writing = ['load-buffer', 'paste-buffer', 'send-keys'].includes(args[0] ?? '');
        const run = async (): Promise<TmuxCommandResult> => {
          // Cleanup must still work after a disappearing pane or a refused paste.
          if (args[0] === 'delete-buffer') return await this.options.tmux.execute(args, stdin);
          const current = await this.facts(handle, true);
          if (!writing && !wrote && current !== undefined && launchStep(current, binding, chain)) binding = current;
          if (writing) wrote = true;
          if (current === undefined || !sameBinding(current, binding)) {
            if (writing) blocked = 'gone';
            return { code: 1, stdout: '', stderr: 'the ferret pane is no longer live' };
          }
          if (args[0] === 'has-session') return { code: 0, stdout: '', stderr: '' };
          const rebound = args.map((arg, i) => (args[i - 1] === '-t' ? handle : arg));
          if (!writing) {
            observed = current;
            return await this.options.tmux.execute(rebound, stdin);
          }
          // Keep the row from the frame delivery validated, including across load and paste. The server compares
          // it again with the foreground and ownership IN the write, closing the final observation/write gap.
          const guarded = guardedWriteArguments(
            handle,
            {
              panePid: original.pid,
              command: binding.command ?? '',
              cursorRow: observed.cursorRow ?? -1,
              session: original.session,
              sessionCreated: original.created,
              ...(onScreen === undefined ? {} : { onScreen }),
              ...(onScreenRows.length === 0 ? {} : { onScreenRows }),
            },
            scriptLine(
              args[0] === 'load-buffer'
                ? // if-shell's stdin belongs to its script. Carry the buffer value in that script too, never in argv.
                  ['set-buffer', '-b', args[2] ?? '', '--', stdin ?? '']
                : rebound,
            ),
          );
          if (guarded === undefined) return { code: 1, stdout: '', stderr: 'the ferret pane binding changed' };
          // THE last step: the caller's synchronous look, after the metadata read above, with nothing awaited before the send.
          if (last?.() === false) {
            calledOff = true;
            return { code: 1, stdout: '', stderr: 'the write was called off at the last moment' };
          }
          // This write speaks for itself: an earlier refusal must not say "nothing was typed" about it if it fails otherwise.
          blocked = undefined;
          const result = await this.options.tmux.execute(guarded);
          if (result.stdout.includes(GUARD_REFUSED)) {
            blocked = await whyRefused();
            return {
              code: 1,
              stdout: '',
              stderr: 'the ferret pane binding changed',
              ...(blocked === 'moved' ? { moved: true } : {}),
            };
          }
          if (result.code === 0 && (args[0] === 'paste-buffer' || (args[0] === 'send-keys' && args.includes('-l'))))
            typings++;
          return result;
        };
        if (!writing) return await run();
        let result: TmuxCommandResult | undefined;
        const acted = await guard.act(targetRef('terminal', handle), 'keys', async () => {
          result = await run();
          return { status: 'done' };
        });
        if (!acted.ok) {
          refused ??= acted.error.refused;
          return { code: 1, stdout: '', stderr: REFUSAL_SENTENCES[acted.error.refused] };
        }
        if (result === undefined) throw new PaneDeliveryError('terminal delivery did not run');
        return result;
      },
    };
    return {
      port: bound,
      expectRows: rows => {
        onScreenRows = rows;
      },
      session: original.session,
      sleep: guard.sleep,
      nowMs: guard.nowMs,
      calledOff: () => calledOff,
      written: () => ({ typings, refused, blocked }),
    };
  }

  /**
   * The exact session proves ownership; a reused pane ID does not. Omitted `ferret` trusts a newly launched handle.
   */
  private static owns(facts: PaneFacts, ferret: FerretId | undefined): boolean {
    return ferret === undefined || facts.session === ferretTmuxSession(ferret);
  }

  async stop(
    handle: RunnerHandle,
    how: 'polite' | 'now',
    ferret?: FerretId,
    asksAgain: readonly string[] = [],
  ): Promise<void> {
    if (!PANE_ID.test(handle)) return;
    this.#frames.delete(handle);
    this.#launches.delete(handle);
    try {
      await this.#stopper.stop(handle, how, ferret, asksAgain);
      if (ferret !== undefined) await this.#forgetEnded(ferret);
    } finally {
      this.#stopEpoch += 1;
      this.#frames.delete(handle);
    }
  }

  /** An agent that has no pane of this runner's (it is held over a pipe) runs as `pid`: its end is the same as a pane's ({@link SessionStop}). */
  async agentBegan(ferret: string, pid: number, command: readonly string[] | undefined): Promise<void> {
    await this.#stopper.agentBegan(ferret, pid, command);
  }

  async endWithAgent(ferret: string, endAgent: () => Promise<void>): Promise<void> {
    await this.#stopper.endWithAgent(ferret, endAgent);
  }

  async noteStarted(ferret: string): Promise<void> {
    await this.#stopper.noteStarted(ferret);
  }

  /** The stop proved the session and every helper gone: the launch scope and the pane's state go too. Never fails the stop. */
  async #forgetEnded(ferret: string): Promise<void> {
    try {
      await this.#stopper.recordScope(ferret, undefined);
      await this.options.ended?.(ferret);
    } catch (error) {
      this.options.log?.warn('could not drop an ended pane from terminals.json', {
        ferret,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async signal(handle: RunnerHandle, signal: 'interrupt' | 'terminate', ferret?: FerretId): Promise<void> {
    if (!PANE_ID.test(handle)) return;
    const facts = await this.facts(handle);
    if (facts === undefined || facts.dead || !isFerretSession(facts.session) || !TmuxRunner.owns(facts, ferret)) return;
    if (signal === 'interrupt') await this.options.tmux.execute(['send-keys', '-t', handle, 'C-c']);
    else await this.options.tmux.execute(killSessionArguments(facts.session));
  }

  private async facts(paneId: string, delivery = false): Promise<PaneFacts | undefined> {
    const result = await this.options.tmux.execute([
      'display-message',
      '-p',
      '-t',
      paneId,
      delivery ? DELIVERY_FACTS : PANE_FACTS,
    ]);
    if (result.code !== 0) return undefined;
    const facts = parsePaneFacts(result.stdout);
    // tmux answers `-t %n` for a pane that is gone with the CURRENT pane; only the exact id is an answer.
    return facts?.paneId === paneId ? facts : undefined;
  }

  private async launch(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>> {
    const command = this.options.wrap === undefined ? spec.command : await this.options.wrap(spec.ferret, spec.command);
    const [program, ...args] = command;
    if (program === undefined) return err('failed');
    const names = spec.env.names.filter(name => ENVIRONMENT_NAME.test(name));
    if (names.length !== spec.env.names.length) return err('failed');
    const session = ferretTmuxSession(spec.ferret);
    // Only names this launch carries, and only plain names (the same test as above): nothing else is ever removed.
    const scrub = (spec.sessionScrub ?? []).filter(name => names.includes(name));
    try {
      await this.options.launchGuard?.check({
        session,
        cwd: spec.cwd,
        command: [program, ...args],
        envNames: names,
        handle: spec.env,
      });
    } catch (error) {
      if (!(error instanceof LaunchGuardRefusal)) throw error;
      this.options.log?.warn(error.message, {
        ferret: spec.ferret,
        ...(error instanceof RealHarnessRefusedError ? { harness: error.harness } : {}),
      });
      return err('real_harness');
    }
    // A session that is still there is refused (it is somebody's ferret), EXCEPT the corpse of this ferret's last run: a
    // polite stop only sends the interrupt and `remain-on-exit` keeps the dead pane, so a Resume / Restart would otherwise
    // meet its own old session and fail "duplicate session" for ever. Only a session whose every pane, in EVERY window
    // (`list-panes -s`), is dead is cleared. Every target is the EXACT name (`=`): a bare name is a tmux prefix match, so
    // `fy-abc` could name `fy-abcd` and the check or the kill would land on another ferret's session.
    const exact = `=${session}`;
    if ((await this.options.tmux.execute(['has-session', '-t', exact])).code === 0) {
      const panes = await this.options.tmux.execute(['list-panes', '-s', '-t', exact, '-F', '#{pane_dead}']);
      const flags = panes.stdout
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== '');
      if (panes.code !== 0 || flags.length === 0 || !flags.every(flag => flag === '1')) return err('failed');
      await this.options.tmux.execute(['kill-session', '-t', exact]);
    }
    // The server dance (start-server, `update-environment` borrowed for this one client and put back, the session, the scrub) is
    // the daemon's ONE launcher with ONE queue, shared with the held pipes: two launches never overlap inside it.
    const started = await this.#launcher.launch({
      ferret: spec.ferret,
      session,
      cwd: spec.cwd,
      startDirectory: spec.cwd,
      command: [program, ...args],
      env: spec.env,
      names,
      scrub,
      prepare: async () => await this.#stopper.recordScope(spec.ferret, agentScopeInCommand(command)),
    });
    if (!started.ok) return err(started.error);
    const { paneId, pid } = started.value;
    await this.options.tmux.execute(remainOnExitArguments(session));
    const process = Number(pid);
    const running: RunningFerret = {
      handle: paneId as RunnerHandle,
      ...(Number.isInteger(process) && process > 0 ? { pid: process } : {}),
      startedAt: this.options.now(),
    };
    const chain = launchChainOf(spec);
    this.#stopper.rememberPane(spec.ferret, running.handle);
    if (chain === undefined) this.#launches.delete(paneId);
    else this.#launches.set(paneId, chain);
    await this.options.remember?.(spec.ferret, running);
    followPane(this.options.guardPane, spec.ferret, running.pid, command, scope =>
      this.#stopper.recordScopeIf(spec.ferret, agentScopeInCommand(command), scope),
    );
    return ok(running);
  }
}

/** The most scrollback characters a form capture masks: the masker refuses a screen past its cap, so the tail is kept. */
const FORM_HISTORY_CHARS = 200_000;

/**
 * The scrollback LINES a form capture asks tmux for (the tail only, not the whole history): the characters above
 * at 80 columns (D: 200,000 / 80); a wider pane reaches the character cap first, and `tailAtLine` still applies it.
 */
const FORM_HISTORY_LINES = 2_500;

/** The last `max` characters of `text`, starting at a line boundary so no half line is read. */
function tailAtLine(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const newline = cut.indexOf('\n');
  return newline < 0 ? '' : cut.slice(newline + 1);
}
