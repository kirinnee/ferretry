import { type FencedPath, type FerretId, REFUSAL_CODES, type RefusalCode } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import type { Brand, Instant, JsonValue, Result } from '@ferretry/std';
import type { RunnerKey } from '../ids.ts';

// ─── runner (§4.6, spine D15) ─────────────────────────────────────────────────────────────────────────────────────

/** Where a running ferret is, as its runner names it (Terminals: the tmux pane id, `%12`). Not a secret. */
export type RunnerHandle = Brand<string, 'RunnerHandle'>;

/** A harness reads its own composer. A runner never selects this reader from screen text. */
export interface HarnessScreenReading {
  readonly working: boolean;
  readonly atPrompt: boolean;
  /** null means unreadable: no legacy parser may replace this answer. */
  readonly composer: {
    readonly text: string;
    readonly placeholder: boolean | undefined;
    readonly pasted: boolean;
  } | null;
  /**
   * A hint, never a verdict: the exact sentence the harness printed when its sign-in is gone. It makes the observer's look
   * carry a `login-ended` dialog so Logins reads the login's own file now; the file, not the screen, decides.
   */
  readonly loginEnded?: string;
}
export interface HarnessScreenReader {
  readonly key: string;
  read(frame: {
    readonly visible: string;
    readonly attributed?: string;
    readonly cursorX?: number;
    readonly cursorY?: number;
  }): HarnessScreenReading;
}

/** What a runner starts: the harness's command, in the work folder, with the Vault-resolved environment. */
export interface RunSpec {
  readonly ferret: FerretId;
  readonly command: readonly string[];
  readonly cwd: FencedPath;
  readonly env: ChildEnvironment;
  /**
   * Env NAMES (a subset of `env.names`) a runner that keeps a session environment removes from it right after the pane is
   * made: the pane has already copied them, and a secret handed over as environment (Claude's 1-year token) must not stay
   * readable to every client of the runner's server. Absent: nothing is removed.
   */
  readonly sessionScrub?: readonly string[];
  /**
   * The programs `command` execs through at the pane's one pid, in order, by the name the kernel reports for each,
   * ending in the harness itself (Claude: `env`, `sh`, `claude`). A runner may bind a first turn to the pane while it is
   * still on this chain and pin the harness once it runs; absent, a pane is bound to whatever it runs when first read.
   */
  readonly execChain?: readonly string[];
  /**
   * The registered key of the harness this pane runs (`claude-code`, `codex`, or a third plugin's own): the ONE identity
   * a runner may key a harness-specific answer on. Absent, or a key the family table has no row for, and the runner
   * answers none of a harness's own screens: what the pane prints may confirm a known family, never choose one.
   */
  readonly harness?: string;
  /** Provided by that exact registered harness; a mismatched key is refused as unreadable. */
  readonly screenReader?: HarnessScreenReader;
  /** The ferret's limits (`limits.yaml`), as the kernel's spawn port applies them. */
  readonly limits?: JsonValue;
  /** Only for a harness whose {@link Harness.runner} is `acp`: how the agent is spoken to. The runner parses it again. */
  readonly acp?: AcpLaunch;
}

/** One MCP server an ACP agent is told about on `session/new` and `session/resume`. Env and header values may be `${secret:NAME}` references. */
export type AcpMcpServer =
  | {
      readonly name: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>>;
    }
  | {
      readonly name: string;
      readonly type: 'http' | 'sse';
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

/**
 * What a harness says about HOW its agent is spoken to over ACP (the `acp` runner's whole launch input beyond the
 * command): the MCP servers handed over with the session, how a stored session is reopened, whether a permission is
 * asked of a person or the one-time allow is taken, and the config options set once the session exists.
 */
export interface AcpLaunch {
  readonly mcpServers: readonly AcpMcpServer[];
  /** `session/resume` restores a session without replaying it; `session/load` replays it (the runner drops the replay). */
  readonly resume: 'session/resume' | 'session/load';
  /** `ask`: a person answers every request. `allow-once`: the runner takes the agent's one-time allow, never an `always`. */
  readonly permissions: 'ask' | 'allow-once';
  /** This agent may outlive the daemon (held pipes + a run file): said only by a harness whose agent was tried that way for real. Absent or false: a child of the daemon. */
  readonly runsOn?: boolean;
  /** Config options set once the session exists: `model` and `reasoning_effort` (dsh), `thought_level` (Antigravity) and `effortLevel` (Kiro) are the ids a harness may name. */
  readonly config?: {
    readonly model?: string;
    readonly reasoning_effort?: string;
    readonly thought_level?: string;
    readonly effortLevel?: string;
  };
}

/** A person's answer to a held permission request: one of the choices its card showed, or a refusal. */
export type RunnerRequestAnswer = { readonly kind: 'choice'; readonly number: number } | { readonly kind: 'deny' };

/** What answering a held request did: it went to the agent, the request is no longer the one held, or the choice is not one offered. */
export type RunnerRequestOutcome = 'answered' | 'gone' | 'invalid_choice';

export interface RunningFerret {
  readonly handle: RunnerHandle;
  readonly pid?: number;
  readonly startedAt: Instant;
}

/**
 * Why a runner did not start a ferret: CLOSED, so a runner can never mint a reason. `real_harness` is a daemon a test
 * booted refusing a launch that would reach (or could not be proved not to reach) the owner's real Claude Code or
 * Codex; Ferrets answers it with {@link REAL_HARNESS_REFUSED} as the start's reason.
 */
export type StartRefusal = 'unavailable' | 'failed' | 'limits' | 'real_harness';

/** The start failure's reason for a `real_harness` refusal; the runner logs the harness and the path it found. */
export const REAL_HARNESS_REFUSED =
  'test mode refused to launch a real claude/codex: a test must put a fake claude/codex first on the daemon PATH, ' +
  'and set no PATH of its own, before it starts a session';

/**
 * One message for a running ferret's pane (today's `TmuxPaneDelivery.deliver`): the text pasted and submitted, the
 * answer to Claude Code's large-session resume gate (`full`, the default, keeps fidelity; `summary` saves quota;
 * option 3 is never chosen), and an optional step run immediately before the write lands.
 */
export interface RunnerDelivery {
  readonly text: string;
  readonly resumeMenuChoice?: 'full' | 'summary';
  readonly beforeWrite?: () => Promise<void>;
  /**
   * The harness was launched for this very message and may still be drawing its first screen: a key that met a redraw is
   * tried again on a fresh look. Left out, such a key fails the delivery at once.
   */
  readonly starting?: true;
}

/** Today's `InjectionOutcome`: the text started a turn, or the harness handled it locally (a slash command). */
export type DeliveryOutcome = 'turn-started' | 'handled-local';

/**
 * What putting a message into a BUSY pane's own queue proved (today's `PaneQueueOutcome`): `held`, the harness shows it
 * in its queue; `typed`, it is still in the composer after the submit and queue keys (a TUI will not send it on its own
 * when the turn ends); `left`, it left the composer and no queue shows it, so only the transcript can say where it went.
 */
export type QueueOutcome = 'held' | 'typed' | 'left';
/** What a pane that never came to a prompt was doing instead (today's `SendNotReadyCause`): at work, behind a dialog, gone. */
export const PANE_NOT_READY_REASONS = ['busy', 'dialog', 'exited'] as const;
export type PaneNotReadyReason = (typeof PANE_NOT_READY_REASONS)[number];

/**
 * Why a runner's delivery, queue or stop did not do what was asked, CLOSED (today's `SendComposerOccupied`,
 * `SendComposerUnreadable`, `SendPaneNotReady` and `SendLandingUnconfirmed`, plus the hold the runner's own act met).
 * Every kind but `unconfirmed` typed NOTHING of the message, so the same message may go again; `unconfirmed` typed it and
 * nothing proved it landed (`stranded`: it is still in the composer after every Enter), so it must never be typed again.
 * `draft` is what the person had in the composer, carried only so a refusal can show it back to them as today does.
 */
export type RunnerDeliveryFailure =
  | { readonly kind: 'not_ready'; readonly why: PaneNotReadyReason }
  | { readonly kind: 'composer_occupied'; readonly draft: string }
  | { readonly kind: 'composer_unreadable' }
  | { readonly kind: 'held'; readonly code: RefusalCode }
  | { readonly kind: 'unconfirmed'; readonly stranded: boolean };

const RunnerDeliveryFailureSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('not_ready'), why: z.enum(PANE_NOT_READY_REASONS) }),
  z.strictObject({ kind: z.literal('composer_occupied'), draft: z.string() }),
  z.strictObject({ kind: z.literal('composer_unreadable') }),
  z.strictObject({ kind: z.literal('held'), code: z.enum(REFUSAL_CODES) }),
  z.strictObject({ kind: z.literal('unconfirmed'), stranded: z.boolean() }),
]);

/**
 * The closed failure a runner's rejection carries on its `deliveryFailure` field, or `undefined` for any other
 * rejection (one that says nothing about whether keys went). Parsed, never trusted: a field that is not exactly one of
 * the closed kinds reads as no answer at all, so a runner can never mint a reason (as {@link diedParked} reads `parked`).
 */
export function runnerDeliveryFailure(error: unknown): RunnerDeliveryFailure | undefined {
  if (typeof error !== 'object' || error === null || !('deliveryFailure' in error)) return undefined;
  const parsed = RunnerDeliveryFailureSchema.safeParse(error.deliveryFailure);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The stop keys a runner may press for a harness, CLOSED: `Escape` ends the current turn in both harness TUIs. `C-c`
 * is deliberately absent — it is the QUIT path (Codex exits on it at an idle prompt), so no harness can ask for it.
 */
export const HARNESS_STOP_KEYS = ['Escape'] as const;
export type HarnessStopKey = (typeof HARNESS_STOP_KEYS)[number];

/**
 * The chords a runner may press to SEND a message to a BUSY pane NOW (cut the running turn and submit), CLOSED: Claude
 * Code's `chat:sendNow`, `C-x C-s`. Each is a PAIR, pressed as one guarded key press: a lone `C-s` is Claude's
 * `chat:stash` (it stashes the draft), so no harness can ask for one key, and nothing but a member of this list is pressed.
 */
export const SEND_NOW_CHORDS = [['C-x', 'C-s']] as const;
export type SendNowChord = (typeof SEND_NOW_CHORDS)[number];

/** What a queue may carry beyond its text: the chord that sends it now instead of Enter (the harness's own, closed), and a last step. */
export interface RunnerQueueOptions {
  /** The send the words are, for a runner that keeps a queue of its own (see `Runner.neverSent`). */
  readonly sendId?: string;
  readonly sendNow?: SendNowChord;
  /** As {@link RunnerDelivery.beforeWrite}: awaited right before the first key; one that rejects types nothing. */
  readonly beforeWrite?: () => Promise<void>;
}

/** How a harness's turn is stopped: its key, and whether that key is harmless at an idle prompt. */
export interface HarnessStop {
  readonly key: HarnessStopKey;
  /**
   * The key does nothing harmful at an idle prompt (Claude Code: it clears a half-typed composer or closes a menu,
   * which is what "stop" means to the person at an interactive pane). `false` for Codex, which can QUIT on it there.
   */
  readonly safeWhenIdle: boolean;
}

/** One stop a runner is asked to press: the key, and whether it may be pressed at a pane that shows no active work. */
export interface RunnerStop {
  readonly key: HarnessStopKey;
  readonly whenIdle: boolean;
  /**
   * The harness's own log says that a turn runs. Codex takes its status line away while it writes the answer, so its screen looks at rest then:
   * the key goes there too, but never to a prompt, a dialog or a startup wait.
   */
  readonly turnRuns?: true;
  /**
   * Press nothing when the pane the key would land on shows a blocking prompt or a startup wait, read INSIDE the act: a
   * permission that came up beneath a still-drawn work line would take Escape as "no". What an unattended caller asks for.
   */
  readonly refuseOverPrompt?: true;
}

/**
 * What a stop did: whether the key was pressed, and whether the pane still showed active work after (unread: absent).
 * `questionOpen` says the key was withheld because the pane showed an open structured-question form, whose cancel it is.
 */
export interface RunnerStopOutcome {
  readonly pressed: boolean;
  readonly working?: boolean;
  readonly questionOpen?: true;
}

/**
 * Today's `shouldPressStopKey`, the rule every stop obeys: press only while the pane shows active work or the harness's
 * own log says that a turn runs, or where the key is harmless at an idle prompt. IT IS A SAFETY RULE: a stop key sent to a pane that was merely believed to be working
 * can QUIT the agent it was asked to pause.
 */
export function shouldPressStopKey(working: boolean, stop: RunnerStop): boolean {
  return working || stop.whenIdle || stop.turnRuns === true;
}

/** Why `attach` would not adopt a handle: nothing there, not a ferret of ours, or not the ferret named. */
export type AttachRefusal = 'gone' | 'not-a-ferret' | 'mismatch' | 'unsupported';

/**
 * The value of `runners:<key>`. `attach` adopts an existing live process or pane by its handle WITHOUT restarting it
 * (spine D15): the 5.0 switch hands v5 the handles of running ferrets from outside the product.
 */
/** One process below a pane's root, by number and start (a number alone may be another process by now). */
export interface RunnerDescendant {
  readonly pid: number;
  /** As the kernel gives it; absent where the host shows none, and then the process is never signalled. */
  readonly start?: string | undefined;
}

/** The pane behind a handle, as {@link Runner.identify} reads it. Values-free: ids and instants, no path, no text. */
export interface RunnerPaneIdentity {
  readonly handle: RunnerHandle;
  /** The pane's root process; absent for a dead pane the runner keeps. */
  readonly pid?: number;
  /** That root's start (procfs starttime, or `ps` lstart): with the handle and pid it is the pane's identity. */
  readonly processStart?: string;
}

/**
 * A pane id is not an identity (see {@link Runner.stop}). Every member below that reads, types, presses a key at, or
 * answers about the pane behind a handle takes the `ferret` it is for as its LAST argument: given, the runner acts ONLY
 * when the pane's session is that ferret's own and otherwise does what it does for a pane that is gone (a rejection with
 * `not_ready`/`exited` for a write, `undefined`/`''`/`false` for a read) with NOTHING typed, pressed or read. Omitted, the
 * handle alone is trusted (a launch that has just made the pane). Every caller that holds a ferret passes it.
 */
export interface Runner {
  readonly key: RunnerKey;
  start(spec: RunSpec): Promise<Result<RunningFerret, StartRefusal>>;
  /**
   * Stops the pane behind `handle`. A pane id is not an identity: a private tmux server hands `%0` out again after it
   * restarts, so a handle a record kept (a converted v4 ferret's, one from before a restart) can name ANOTHER ferret's
   * pane. With `ferret` the runner stops the pane ONLY when it is that ferret's own and otherwise stops nothing; without
   * it the handle alone is trusted (a launch cleanup that has just made the pane). Every caller that holds a ferret passes it.
   *
   * `asksAgain` is the harness's own word: how the screen row BEGINS with which it says that it wants the interrupt key once more. A polite stop presses
   * it again only while such a row stands and the same program runs in the same pane; without one it waits its grace after the one press.
   */
  stop(handle: RunnerHandle, how: 'polite' | 'now', ferret?: FerretId, asksAgain?: readonly string[]): Promise<void>;
  /**
   * Additive (a done that waits for its turn to end): names NOW what `ferret` started, for its next {@link stop} to end. A program put in
   * the background hangs below the shell that started it only while that shell runs; after the turn nothing leads to it any more where
   * the ferret has no group of its own. Ends nothing. Rejects when it could not be read. Absent: the runner keeps no such note.
   */
  noteStarted?(ferret: FerretId): Promise<void>;
  resume(spec: RunSpec, harnessConversationId: string): Promise<Result<RunningFerret, StartRefusal>>;
  /** The harness owner supplies the reader. A persisted binding must also prove the pane belongs to `ferret`. */
  attach(
    handle: RunnerHandle,
    harness?: string,
    screenReader?: HarnessScreenReader,
    ferret?: FerretId,
  ): Promise<Result<RunningFerret, AttachRefusal>>;
  alive(handle: RunnerHandle, ferret?: FerretId): Promise<boolean>;
  /**
   * Additive: why this runner cannot START a ferret right now, as ONE sentence a person reads (the app and `fy` show it as it
   * is), or `undefined` when it can. Ferrets asks it BEFORE a start, a resume or a revive writes anything, and never of a
   * ferret that already runs; the asking is not cached by Ferrets, so a program installed a minute later is seen by the next
   * start with no restart. It must run nothing that could hurt. An absent method, `undefined`, a rejection and an answer later
   * than about two seconds all mean "not blocked": the start goes on as before and a later failure is told by `explained`.
   */
  unavailable?(): Promise<string | undefined>;
  /**
   * A raw process signal: `interrupt` is the runner's own interrupt key (tmux: `C-c`), which can QUIT a harness at an
   * idle prompt. Never a harness's turn stop: that is {@link Runner.stopTurn}.
   */
  signal(handle: RunnerHandle, signal: 'interrupt' | 'terminate', ferret?: FerretId): Promise<void>;
  /**
   * Delivers one message into the ferret's pane (today's tmux paste-and-keys delivery, which Conversation and the
   * harnesses call). A handle with nothing behind it rejects; it never starts anything. A rejection that knows what
   * happened carries a {@link RunnerDeliveryFailure} on its `deliveryFailure` field (read it with
   * {@link runnerDeliveryFailure}): every kind but `unconfirmed` typed nothing of the message.
   */
  deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: FerretId): Promise<DeliveryOutcome>;
  /**
   * Additive (U3): puts one message into a BUSY pane's own queue (today's tmux `TmuxPaneQueue`), so the harness takes
   * it when its turn ends. Like `deliver`, the runner guards EVERY write it makes with `kernel.act` on that pane itself,
   * so a caller must not wrap it in a second act (the two would wait on each other). A handle with nothing behind it
   * rejects; it never starts anything. Absent: the runner cannot queue, and the harness seam answers `plugin_unavailable`.
   * `options.sendNow` (a harness that names a send-now chord): the text is typed and sent with that chord, pressed once as one
   * guarded key press, in place of Enter; the outcome is then `left` (or `typed` when the chord did not take it).
   * Its rejections carry a {@link RunnerDeliveryFailure} exactly as `deliver`'s do.
   */
  queue?(handle: RunnerHandle, text: string, ferret?: FerretId, options?: RunnerQueueOptions): Promise<QueueOutcome>;
  /**
   * Additive (harness-refusals, today's `TmuxSendTerminal.pressStopKey` under `shouldPressStopKey`): reads the ferret's
   * pane ONCE and presses `stop.key` — exactly one keystroke, never `C-c`, never retried — only when
   * {@link shouldPressStopKey} says so for what it read; then reads the pane again for `working`. Like `deliver`, the
   * runner guards the write with `kernel.act` on that pane itself, so a caller must not wrap it in a second act. A pane
   * that is gone rejects with `not_ready`/`exited`, a hold its act meets with `held` (nothing pressed), both on
   * `deliveryFailure`. Absent: the runner cannot stop a turn safely, and the harness seam refuses `plugin_unavailable`.
   */
  stopTurn?(handle: RunnerHandle, stop: RunnerStop, ferret?: FerretId): Promise<RunnerStopOutcome>;
  /**
   * Additive (U3, today's `SessionLifecycleLauncher.settled`): waits, boundedly, until the harness has finished its OWN
   * startup after the first turn was delivered. Delivery is not startup: Codex takes a submission while it is still
   * starting and parks it until its account check answers. Answers `settled` when the harness is up and `timed-out`
   * when the bound passes first (not a failure). Rejects when the pane dies first, with an error that carries
   * `parked: true` (see {@link diedParked}) when a frame showed the first turn parked before the pane died. It only
   * reads: no key is ever written. Absent: the runner cannot tell, and a start does not wait.
   */
  settled?(handle: RunnerHandle, ferret?: FerretId): Promise<'settled' | 'timed-out'>;
  /**
   * Additive (P0): Claude Code's "WARNING: Loading development channels" confirm, which every launch that loads
   * Ferretry's channel shows, answered with its first row ("I am using this for local development") and NOTHING else.
   * Watches the pane behind `handle`, boundedly, from its launch: `answered` once that exact dialog took its one key,
   * `absent` when the pane reached its prompt or the bound passed (nothing pressed); any OTHER screen that asks something is
   * waited out with nothing pressed, because the confirm is drawn after it is answered. Rejects when the pane is gone. The key goes through the runner's guarded binding like any write. Absent:
   * the confirm waits for a first turn's delivery, or a person, to answer it.
   */
  answerDevChannels?(handle: RunnerHandle, ferret?: FerretId): Promise<'answered' | 'absent'>;
  /**
   * Additive (ST-C): Claude Code's "Switch model? … 1. Yes, switch to <model> / 2. No, go back" confirm, which it draws after a
   * `/model` on a conversation whose cache would be lost, and its twin "Change effort level?" after an `/effort`, answered Yes through the same guarded binding as
   * {@link Runner.answerDevChannels} and ONLY for `requested`, the model or level a Ferretry-sent command asked for: a screen naming
   * another, or one nobody asked for, is left alone. Watches boundedly: `answered` once it took its one key, `awaiting`
   * when the confirm IS on the screen but is not the one proved for `requested` (another model, or the model spelled in a
   * form the proof does not equate): nothing was pressed and it still waits for a person, `absent` when no confirm was
   * on the screen (the pane stayed idle, the bound passed, or the screen moved under the write). Rejects when the pane is gone.
   */
  answerModelSwitch?(
    handle: RunnerHandle,
    requested: string,
    ferret?: FerretId,
  ): Promise<'answered' | 'absent' | 'awaiting'>;
  /**
   * Additive (U3, today's `PaneScreenReader.text`): what the pane behind `handle` last showed, dead or alive, so a
   * harness can explain a start that failed ({@link Harness.startFailure}). It only reads, and the text is handed to the
   * harness only: it is never logged, stored or quoted in any answer. A handle with nothing behind it answers `''`.
   */
  lastScreen?(handle: RunnerHandle, ferret?: FerretId): Promise<string>;
  /**
   * Additive (c58-37, Restart CLI and Move): the pane behind `handle` RIGHT NOW, read-only (unlike {@link Runner.attach},
   * which adopts and remembers). It is what a move addresses a pane by: the triple handle, pid and start, because pane ids
   * restart with the runner's server and pids are reused, so a bare handle could name another pane later. `'gone'` ONLY when
   * the pane is PROVED absent; `undefined` when the runner cannot tell, which a caller must treat as unknown, never as
   * gone. It never writes, and it names no path, credential or screen text. Absent: the runner cannot say, and a move
   * finds the pane unknown (it refuses unless the person forces it). With `ferret` named, a pane that is another
   * ferret's (a stale handle) is unknown too (`undefined`): its process tree is not told for this ferret.
   */
  identify?(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneIdentity | 'gone' | undefined>;
  /**
   * Additive (ACP): the same sentence, read again and never consumed, for as long as the cut-off turn is still the ferret's last word
   * (until its next prompt). It is what the live readout shows for a ferret a restart cut off, after it was resumed too: the
   * proof is the runner's own durable record, not a cause that a resume clears. Absent: nothing to say.
   */
  interrupted?(ferret: FerretId): Promise<string | undefined>;
  /**
   * Additive (c58-37, the Warden's "ask to stop background jobs"): ONE signal to ONE pid, delivered only if that pid, with
   * this start, descends from this pane's root at the moment of the call. `false`: not delivered (not a descendant, the
   * pid was reused, it is protected, or the pane is gone). Never init, the daemon or its parents. It is the narrowest
   * kill there is: the runner proves descent, so core holds no capability to signal an arbitrary pid. Absent: nothing is
   * signalled, and the job's own pane is left to the person. The `ferret` is REQUIRED: a call that names none would match
   * ANY ferret's pane, so a stale handle (the private server hands pane ids out again after a restart) could signal another
   * ferret's process tree. A pane that is another ferret's is refused as {@link Runner.identify} refuses it (`false`).
   */
  signalDescendant?(
    handle: RunnerHandle,
    pid: number,
    start: string | undefined,
    signal: 'SIGTERM' | 'SIGKILL',
    ferret: FerretId,
  ): Promise<boolean>;
  /**
   * Additive (the Warden's stop of a ferret's own jobs before it moves it): ends each named process below this pane's root and
   * everything below THAT, as a stop ends a pane: asked first (SIGTERM), forced after a few seconds (SIGKILL), each by its number and
   * start, both read again right before every signal. What started under one of them meanwhile ends with it. Resolves with the numbers
   * of the named ones that STILL RUN; a target that is not proved (no start, not below this pane, the pane's own root, protected, a
   * pane that is another ferret's) is never signalled and is in that list while it runs. Absent: this runner ends no single process.
   * It rejects only before the first signal; once one may have gone out it answers, and what it could not read again counts as running.
   */
  endDescendants?(
    handle: RunnerHandle,
    targets: readonly RunnerDescendant[],
    ferret: FerretId,
  ): Promise<readonly number[]>;
  /**
   * Additive (U4, today's `StorageTurnPorts.pane` over `PaneFrames`): ONE look at the live ferret pane behind `handle`,
   * read as turn evidence, for Ferrets' turn watch. The runner reads the pane inside `kernel.act(terminal %n, 'read')`
   * itself (a Vault hold refuses it: `undefined`, nothing read), masks the screen inside one `Redaction.read` before it
   * parses it, and keeps no unmasked text in what it answers. It only reads: no key is typed, no size changed. A handle
   * with nothing live behind it, or a pane that is not a ferret's own, answers `undefined`. Absent: the runner cannot be
   * watched, and the ferret's turn is decided from what else is known.
   */
  look?(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerLook | undefined>;
  /**
   * Additive (the move gate, for an agent that keeps no log to read): whether the agent behind `handle` is at rest: no turn, no tool,
   * no question to a person, no message held or being written, no extension call under way. `undefined`: nothing live behind the
   * handle (or it is another ferret's). ABSENT: the runner cannot say, and a caller must read that as NOT at rest, never as free.
   */
  quiet?(handle: RunnerHandle, ferret: FerretId): Promise<'idle' | 'busy' | undefined>;
  /**
   * Additive (send path, today's `TmuxSendTerminal.observe`): ONE read of what the ferret's pane shows for a send to
   * decide where a message may go (type it, queue it, revive first). Reads only: no key is typed. The runner reads
   * inside the pane's own binding and masks `blockingPrompt` before it leaves; `draft` is the person's OWN unsent text
   * (as `composer_occupied` carries it) and goes only to the send that must refuse around it. A handle with nothing
   * live behind it answers `undefined`. Absent: the runner cannot be read, so a send cannot prove a pane safe to type
   * into and Conversation refuses (`plugin_unavailable`).
   */
  observe?(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerPaneObservation | undefined>;
  /**
   * Additive (send path, today's `TmuxSendTerminal.heldAt`): where the pane still shows `text` held, in the composer or
   * in the harness's visible queue and nowhere else on screen; `undefined` when it shows it in neither. REJECTS when the
   * pane cannot be read, or its queue runs past what the pane shows: an unread pane proves nothing, and "not held" is
   * what licenses typing a message again. Reads only.
   */
  heldAt?(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerHeldAt | undefined>;
  /**
   * Additive (send path): whether this runner took the send into its own queue (`queue` answered `held`, with its `sendId`) and
   * let it go UNSENT because the agent ended. Asked after the end, so by the ferret and never by a handle; by the id and never by the
   * words, for two messages may say the same. `true` is proof that the agent never had it, so every doubt is `false`: a runner that
   * has started anew, a send it was since given again. Reads only. Absent: the runner cannot say.
   */
  neverSent?(ferret: FerretId, sendId: string): Promise<boolean>;
  /**
   * Additive (send path, today's `TmuxSendTerminal.clearComposer`): erases `text` from the composer ONLY when the
   * composer holds exactly that and nothing else, one `C-u` at a time, reading the composer before each key; a person's
   * own draft is never erased (`foreign`). Like `deliver`, the runner guards every write with `kernel.act` on that pane
   * itself, so a caller must not wrap it in a second act. Its rejections carry a {@link RunnerDeliveryFailure}.
   */
  clearComposer?(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<RunnerComposerCleared>;
  /**
   * Additive (send path, today's `TmuxSendTerminal.submitComposer`): presses Enter ONCE, only when the composer holds
   * exactly `text` at a pane that is not mid-turn or behind a prompt (`strict` also refuses a clipped drawing of it),
   * then watches it leave or not. Guarded and rejecting as {@link Runner.clearComposer} is.
   */
  submitComposer?(
    handle: RunnerHandle,
    text: string,
    strict?: boolean,
    ferret?: FerretId,
  ): Promise<RunnerComposerSubmitted>;
  /**
   * Additive (send path, today's `TmuxSendTerminal.stopActiveTurn`, the send-now's stop): presses the harness's stop
   * key under {@link shouldPressStopKey} exactly as {@link Runner.stopTurn} does, waits boundedly for the pane to come
   * back to a prompt (a wait that gives up is not a failure: the answer is what a READ afterwards shows) and answers that
   * read, or `undefined` when the pane could not be read. Guarded and rejecting as `stopTurn` is.
   */
  stopActiveTurn?(
    handle: RunnerHandle,
    stop: RunnerStop,
    ferret?: FerretId,
  ): Promise<RunnerPaneObservation | undefined>;
  /**
   * Additive (structured questions): ONE capture of the pane behind `handle` for the question-form driver, inside
   * `kernel.act(terminal %n, 'read')` (a hold refuses it: `undefined`), masked before it leaves. Reads only. `undefined`
   * for a handle with nothing live behind it or a pane that is not a ferret's own. Absent: the form cannot be read.
   */
  formCapture?(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerFormCapture | undefined>;
  /**
   * Additive (reply streaming, `docs/reply-streaming.md`): ONE capture of the live ferret pane behind `handle` for a
   * harness's PANE DRAFT: the screen and at most {@link RUNNER_REPLY_PANE_LINES} lines of scrollback, MASKED inside one
   * `Redaction.read` before they leave, everything inside ONE `kernel.act(terminal %n, 'read')` (a hold refuses it:
   * `undefined`). Reads only. It is asked about every 150 ms while a reader watches a working turn, so the runner holds one
   * capture per pane for at most 150 ms: any number of readers cost one. `undefined` for a handle with nothing live behind
   * it, a pane that is not a ferret's own, or a held or unreadable read. It is a SEPARATE member from {@link Runner.formCapture}, whose
   * use is the question form's alone. Absent: the pane's reply cannot be drafted.
   */
  replyPane?(handle: RunnerHandle, ferret?: FerretId): Promise<RunnerReplyPane | undefined>;
  /**
   * Additive (structured questions): ONE key of {@link FORM_KEYS} typed at the pane, guarded exactly as `deliver`'s
   * writes are (`kernel.act(terminal %n, 'keys')` by the runner itself, so a Vault hold types NOTHING). Rejects with a
   * {@link RunnerDeliveryFailure} as `deliver` does. Absent: the form cannot be driven.
   */
  formKey?(
    handle: RunnerHandle,
    key: FormKey,
    ferret?: FerretId,
    /**
     * `refuseOverPrompt` must honor the existing unattended stop guard or refuse; never silently ignore it. `last` is a synchronous
     * check run after every read and immediately before the key is sent: `false` sends nothing (rejects as not ready).
     */
    options?: Pick<RunnerStop, 'refuseOverPrompt'> & { readonly last?: () => boolean },
  ): Promise<void>;
  /**
   * Additive (live model switch): ONE row digit of {@link PICKER_KEYS} typed at the pane for a numbered model picker,
   * guarded exactly as {@link Runner.formKey} is. A SEPARATE member, never a widening of {@link FORM_KEYS}. Absent: a
   * numbered picker cannot be driven.
   */
  pickerKey?(handle: RunnerHandle, key: PickerKey, ferret?: FerretId): Promise<void>;
  /** Additive (structured questions): `text` pasted into the pane as one bracketed paste; guarded as {@link Runner.formKey}. */
  formPaste?(handle: RunnerHandle, text: string, ferret?: FerretId): Promise<void>;
  /**
   * Additive (W2-a, today's `TmuxSessionExitObserver.exitOf` `gone` proof): whether the runner PROVES that `ferret`'s own
   * terminal is not there at all (tmux: the ferret's session cannot be found, or the private server is not running,
   * which takes every pane with it). `false` for a live terminal, one tmux kept dead with an exit status (an agent that
   * ended on its own), and for ANY answer that proves nothing (a refused socket, a server that went away mid-request).
   * Asked by the ferret, never by a handle, because a handle can name another pane after the server restarted. It only
   * asks: nothing is started, typed or killed. Absent: nothing is ever proven gone, so nothing is auto-resumed.
   */
  gone?(ferret: FerretId): Promise<boolean>;
  /**
   * Additive (F0, a start replayed after a crash): the LIVE pane of `ferret`'s own terminal, asked by the ferret's session name
   * and never by a handle: `handle` when one is there, `'gone'` ONLY when {@link Runner.gone}'s proof holds or the session has no
   * live pane, `undefined` for any answer that proves nothing. It only asks. Absent: the runner's processes do not outlive
   * the daemon, so a replayed start finds nothing to adopt and spawns.
   */
  paneOf?(ferret: FerretId): Promise<RunnerHandle | 'gone' | undefined>;
  /**
   * Additive (dead pane): whether the runner PROVES that the pane `handle` of `ferret` is still THERE but its program
   * has ended (tmux: `remain-on-exit` keeps the pane, `pane_dead` is 1), and how it ended. `undefined` for a live pane,
   * for a pane that is not that ferret's own, for a terminal that is not there at all (that is {@link Runner.gone}'s
   * proof), and for ANY answer that proves nothing. A pane id is not an incarnation, so it is asked by the ferret AND the
   * handle, and the caller asks again inside its own queue before it acts. It only asks: nothing is started, typed or
   * killed. Absent: a pane that died and stayed is never noticed.
   */
  exited?(ferret: FerretId, handle: RunnerHandle): Promise<RunnerExit | undefined>;
  /**
   * Additive (dead pane): the screen a pane {@link Runner.exited} proves dead still shows, MASKED by the runner (the
   * same redaction a look gets), for the ferret's stored last screen only (`LastSnapshotCapture`, which masks it again
   * before it writes it 0600 to the ferret's own folder). It re-proves the pane is dead and the ferret's own first, so
   * a live pane, another ferret's pane, a held read and an unreadable screen all answer `undefined`. It is never put on
   * a record, a journal line or an event: the only way to read it back is `FerretsApi.lastSnapshot`. Absent: a dead
   * pane's screen is never kept.
   */
  deadScreen?(ferret: FerretId, handle: RunnerHandle): Promise<string | undefined>;
  /**
   * Additive (ACP): answers the permission request the runner holds for `ferret` and whose digest is `requestId` (the
   * `id` its {@link RunnerLook.request} carried) with the person's choice, instead of key presses on a pane. `gone` when
   * the held request is not that one (answered, replaced, or the agent ended), so nothing is sent; `invalid_choice` when
   * the choice is not one of the options the card showed. Absent: the runner's requests are pane prompts, answered by keys.
   */
  answerRequest?(
    handle: RunnerHandle,
    requestId: string,
    answer: RunnerRequestAnswer,
    ferret?: FerretId,
  ): Promise<RunnerRequestOutcome>;
  /**
   * Additive (ACP, a restart's cut-off turn): a plain sentence when the runner PROVES this ferret's agent was cut off
   * mid-turn because the daemon restarted (a runner whose agent cannot outlive the daemon), or `undefined`. It is
   * asked when the ferret is settled as gone and becomes the reason the journal says; the runner also records it in
   * the ferret's own transcript, once, so a turn that did not finish is never silently lost. Absent: no such proof.
   */
  interruption?(ferret: FerretId): Promise<string | undefined>;
}

/**
 * How a pane's program ended, as the runner proved it, and NOTHING the pane showed: a screen can carry a value a tool
 * printed, so it never rides on this answer (see {@link Runner.deadScreen}). `status` is the program's exit status and
 * `signal` the signal that ended it INSTEAD (tmux's `pane_dead_status` / `pane_dead_signal`); neither is present when
 * tmux recorded none.
 */
export interface RunnerExit {
  readonly status?: number | undefined;
  readonly signal?: number | undefined;
}

/**
 * What one {@link Runner.look} saw, already parsed and masked (today's `TurnPaneEvidence` plus the frame it was read
 * from). `request` and `dialog` are the runner's parse of a tool-permission prompt and a harness dialog, as plain data:
 * Ferrets parses them again at its boundary and drops what does not parse, so a runner cannot put an arbitrary value
 * into a ferret's state.
 */
export interface RunnerLook {
  /**
   * A digest of the masked screen this look was read from. Two looks with the same `frame` read the same screen: the
   * turn watch reads an unchanged frame as an idle pane and looks at it less often. Never the text itself.
   */
  readonly frame: string;
  /** The harness's own working line: spinner, elapsed clock, token counter or interrupt hint. */
  readonly working: boolean;
  /** `working` rests on a spinner-shaped line alone. */
  readonly spinnerOnly?: boolean;
  /** An idle prompt the harness would accept a message at. */
  readonly atPrompt: boolean;
  /** A permission (or other choice) prompt nothing moves past until a person answers. */
  readonly permission: boolean;
  /** A harness dialog the ferret is parked on, as the (masked) words a person is shown for it. */
  readonly prompt?: string;
  /** The tool-permission prompt on screen, read as data (masked). */
  readonly request?: JsonValue;
  /** The harness's own dialog on screen, read as data (masked). */
  readonly dialog?: JsonValue;
  /**
   * Additive (U5): the LAST lines of the masked frame (at most {@link RUNNER_LOOK_STATUS_LINES} lines and
   * {@link RUNNER_LOOK_STATUS_BYTES} characters), where a harness paints its status line. The live readout reads its verb
   * and a compaction's progress from it and from nothing else, and re-masks the verb before it leaves; it is never kept,
   * logged, journalled or sent as text. Absent: the runner offers no status lines.
   */
  readonly status?: string;
}

/**
 * What one {@link Runner.observe} read of a ferret's pane (today's `SendPaneObservation`), as plain data. Every text in it
 * was read from a masked screen: `blockingPrompt` is masked again by the runner. `draft` is NOT masked: it is the
 * person's own unsent words exactly as the pane shows them (as today's 409 `composer_occupied` carries them), so a
 * secret the person pasted there is in it. It must never be logged, stored or journalled by a caller.
 */
export interface RunnerPaneObservation {
  /** Positive whole-queue fact from this same readable frame or the runner's own queue; absent is unknown. */
  readonly queueEmpty?: boolean;
  readonly alive: boolean;
  /** The pane exists but its process is gone: a shell that outlived its agent. */
  readonly dead: boolean;
  /** The harness is at a prompt and will accept typed input. */
  readonly promptReady: boolean;
  /** The harness is visibly mid-turn (a half-typed draft is neither this nor prompt-ready). */
  readonly activeWork: boolean;
  /**
   * The harness is visibly COMPACTING its context (&B188). A subset of `activeWork` that outranks a stored status: a
   * person can start `/compact` from `awaiting_user` or `interrupted`, so those records say nothing about it.
   */
  readonly compacting?: boolean;
  /** Codex accepted a submission and PARKED it until its startup ends: the composer text is not a draft. */
  readonly startupParked?: boolean;
  /** A harness dialog, permission prompt or picker the pane is parked on, in the words a person is shown for it. */
  readonly blockingPrompt?: string;
  /** Input typed in the composer and not submitted: anything typed now would be submitted joined to it. */
  readonly draft?: string;
  /** A PERSON pressed a key in this pane within the last few seconds (the Console's keys, or `tmux attach`'s). */
  readonly typing?: boolean;
}

/** Where a pane shows a message held: typed in the composer, or in the harness's own queue (today's `SendHeldAt`). */
export type RunnerHeldAt = 'composer' | 'queue';
/** What erasing a message from the composer did (today's `ComposerClearOutcome`). */
export type RunnerComposerCleared = 'cleared' | 'absent' | 'foreign' | 'stuck';
/** What pressing Enter on a message in the composer did (today's `ComposerSubmitOutcome`). */
export type RunnerComposerSubmitted = 'submitted' | 'holding' | 'absent';

/**
 * The closed set of keys a structured-question form is driven with (today's v4 driver sends exactly these). A key
 * outside it cannot be named, so the form seam can never be used to type an arbitrary key: no `C-c`, no `y`, and NO
 * DIGIT: a digit CONFIRMS a permission prompt's row the moment it is pressed, so no navigation-only caller can name one.
 */
export const FORM_KEYS = ['Enter', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'Space'] as const;
export type FormKey = (typeof FORM_KEYS)[number];

/**
 * The closed set of keys a numbered model picker is driven with: the digit of the row to choose. It is a set of its OWN,
 * pressed through its own runner member ({@link Runner.pickerKey}), so a caller that drives a form or a permission prompt
 * through {@link FORM_KEYS} can never name a digit. Its one caller reads the picker's rows off the pane and re-verifies the
 * row immediately before each press.
 */
export const PICKER_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
export type PickerKey = (typeof PICKER_KEYS)[number];

/**
 * ONE capture of a ferret's pane for the structured-question driver (today's `PaneState`): the visible screen and the
 * scrollback, MASKED inside one `Redaction.read` before they leave the runner. It is the form's own evidence and goes to
 * the driver only; it is never logged, stored or quoted in any answer.
 */
export interface RunnerFormCapture {
  readonly alive: boolean;
  /** The pane exists but its process is gone. */
  readonly dead: boolean;
  /** The harness is at a prompt and will accept typed input. */
  readonly promptReady: boolean;
  readonly visible: string;
  readonly history: string;
  /** The harness is visibly mid-turn on the VISIBLE frame (terminals' `paneShowsActiveWork`, computed by the runner, which owns that fact). */
  readonly activeWork: boolean;
  /**
   * The runner's own permission-prompt and dialog readers say the VISIBLE frame is one of these, so it is not a question
   * form whatever text it shares with one. A closed code, never the prompt's words. Absent when neither reader claims it.
   */
  readonly blocking?: 'permission' | 'dialog' | undefined;
  /**
   * What the runner's dialog reader read on that SAME frame when `blocking` is `'dialog'`: the title, how many rows it
   * has and its footer line. A caller that must act on the screen it is looking at (a key that dismisses a notice) takes
   * these from here and keeps no second parse of `visible`, so it can never disagree with the reader. Pane words held
   * for the one decision; never logged or stored.
   */
  readonly dialog?: { readonly title: string; readonly options: number; readonly footer: string } | undefined;
  /**
   * Additive (stuck-send snapshot): where tmux put the cursor on the VISIBLE frame, zero-based, when it said. The
   * cursor is what tells a composer's placeholder from typed input, so a frame kept to explain a send that could not be
   * typed is unreadable without it. Absent when tmux did not answer.
   */
  readonly cursorX?: number | undefined;
  readonly cursorY?: number | undefined;
}

/** The most lines of scrollback (above the visible screen) one {@link Runner.replyPane} capture carries. */
export const RUNNER_REPLY_PANE_LINES = 400;

/**
 * ONE capture of a ferret's pane for a pane draft ({@link Runner.replyPane}): the scrollback and the screen as one
 * MASKED text. It is the harness's own evidence and goes to its draft parser only; it is never logged, stored or put on a
 * record.
 */
export interface RunnerReplyPane {
  readonly alive: boolean;
  /** The pane exists but its process is gone. */
  readonly dead: boolean;
  /** The harness is visibly mid-turn on the VISIBLE frame (`paneShowsActiveWork`, computed by the runner, which owns that fact). */
  readonly activeWork: boolean;
  /** The pane's width in columns: what a harness's own hard wraps were made at. */
  readonly columns: number;
  /** Up to {@link RUNNER_REPLY_PANE_LINES} lines of scrollback and then the visible screen, masked. */
  readonly screen: string;
}

/** How many of a frame's last lines {@link RunnerLook.status} carries (the live readout's status window). */
export const RUNNER_LOOK_STATUS_LINES = 25;
/** The most characters {@link RunnerLook.status} carries, counted from its end. */
export const RUNNER_LOOK_STATUS_BYTES = 4_096;

/**
 * Whether a rejection of {@link Runner.settled} says the first turn was seen parked behind the harness's startup
 * before the pane died (today's `diedParked`). Only that proves the turn never ran; any other failure leaves it unknown.
 */
export function diedParked(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'parked' in error && error.parked === true;
}
