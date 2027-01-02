import type { FerretId } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import type { LaunchOrigin } from '../launch-origin.ts';
import type { ConversationSource } from '../kinds/conversation-stage.ts';
import { CompactAtSchema } from '../view/compact-at.ts';
import {
  FerretCardIdSchema,
  FerretPurposeSchema,
  type FerretRole,
  type FerretSummary,
  FerretTitleSchema,
  type HarnessKey,
  type PackId,
} from '../ids.ts';
import type { AgentJob, StoppedAgentJobs } from '../move.ts';
import type { RunnerHandle } from '../kinds.ts';
import type { PackedConversation } from '../kinds/harness.ts';

/**
 * The most free-form harness flags one start may carry, and the longest one may be (today's `protocol/src/lib/
 * session.ts`, unchanged).
 *
 * Generous on purpose: a `--settings` overlay is JSON and can run to a few kilobytes. The bounds exist
 * so a body cannot hand the launch argv an unbounded list, never to judge which flags are wise.
 */
export const MAX_HARNESS_FLAGS = 64;
export const MAX_HARNESS_FLAG_LENGTH = 16_384;

/**
 * One caller-supplied harness flag, bounded and free of control characters.
 *
 * A control character has no business in an argv element a human typed: a newline or an escape in
 * one is either a mistake or an attempt to make the recorded command read differently from the one
 * that ran.
 */
export const HarnessFlagSchema = z
  .string()
  .max(MAX_HARNESS_FLAG_LENGTH)
  .refine(value => !/\p{Cc}/u.test(value), 'a harness flag may not contain a control character');

const NonNegativeIntegerSchema = z.number().int().nonnegative();
const PositiveIntegerSchema = z.number().int().positive();

/**
 * Padded standard base64, checked in LINEAR time: whole four-character groups of the base64 alphabet, with at most two
 * `=` and only at the very end. Today's protocol used one backtracking pattern
 * (`^(?:[A-Za-z0-9+/]{4})*(?:…==|…=)?$`) that answers false for VALID base64 once the text passes about 6.9 M characters
 * on Bun (a file of about 5 MiB), so a start under the stated 32 MiB bound was refused as malformed. This check holds
 * for any length the transport lets through.
 */
const isPaddedBase64 = (text: string): boolean => text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/u.test(text);

/**
 * One file attached to a start's opening message (today's `fy start -f`, `protocol/src/lib/session.ts`
 * `StartSessionBaseSchema.initialAttachments`): the bytes travel INLINE as base64 in the start body, read by the CLI on
 * the caller's machine. The count and size bounds are the receiving Conversation's (its `decodeInitialAttachments`:
 * sixteen files, 32 MiB decoded in all), as today's daemon's were, and their refusal is a sentence naming the limit; the
 * transport's body cap sits just above one 32 MiB file. The schema states the shape only.
 */
export const InitialAttachmentSchema = z.strictObject({
  filename: z.string().min(1),
  mime: z.string().min(1).optional(),
  base64: z
    .string()
    .min(1)
    .refine(isPaddedBase64, { message: 'an attachment must be padded standard base64 (A-Z, a-z, 0-9, +, /, =)' }),
});
export type InitialAttachment = z.infer<typeof InitialAttachmentSchema>;

/**
 * How a ferret is started beyond who and where: today's `StartSessionBaseSchema` fields (and `fy new`'s model
 * routing) that are not the ferret's identity. Every field is optional and bounded as today. Ferrets records them in
 * the ferret's `details.json` and shows `model`, `card` and `title` in its summary; the harness, runner and
 * supervision owners read the rest.
 */
export const StartOptionsSchema = z.strictObject({
  /** A task title, free-form (today's `start --name <title>` / `new --name <title>`). */
  title: FerretTitleSchema.optional(),
  /** An ownership label (`start --label`). */
  label: z.string().min(1).optional(),
  /** What the ferret is for (`new --purpose`): the fixed list Usage groups spend by; a lead may pass it to its helpers. */
  purpose: FerretPurposeSchema.optional(),
  /** An EXISTING card the new ferret works on (`start --card`, `new --card`): assigned to it, no second card made. */
  card: FerretCardIdSchema.optional(),
  /** The model, as the runtime lists it (alias or full id). */
  model: z.string().min(1).optional(),
  /**
   * Opaque startup reasoning choice. The selected account's live runtime decision validates the
   * value; the protocol deliberately does not own a second harness effort enum.
   */
  effort: z.string().min(1).optional(),
  /** Launch in the harness's fast mode. Refused when the chosen model has none; omitted leaves it off. */
  fast: z.boolean().optional(),
  /**
   * Where this ferret's harness compacts its own conversation, in tokens, or `auto` (docs/compact-at.md). Its OWN value:
   * it overrides the login's default on every launch, and `auto` suppresses a numeric default. A value larger than the
   * launch model's window is not used (the launch falls back to Auto), as v4's `resolveCompactAt` did.
   */
  compactAt: CompactAtSchema.optional(),
  /** `auto` for an autonomous teammate (needs a prompt), `interactive` for a human terminal. */
  mode: z.enum(['auto', 'interactive']).optional(),
  /**
   * `fy new --auto`: let Ferretry choose — the models the routing prompt names, in its order, then the ready one with
   * the most headroom. Never together with a named runtime.
   */
  auto: z.boolean().optional(),
  /**
   * `fy new --allow-scratch`, a request fact (never stored). Absent: nobody asked for the temporary-folder check (a plain
   * `fy start`). `false`: `fy new` asks for it — a helper may not start in a temporary folder the caller NAMED. `true`: the
   * caller says a temporary folder is meant. The check itself is a `start.decide` taker's (Packs).
   */
  allowScratch: z.boolean().optional(),
  intervalSeconds: PositiveIntegerSchema.optional(),
  timeoutSeconds: NonNegativeIntegerSchema.optional(),
  nudgeAfterSeconds: NonNegativeIntegerSchema.optional(),
  killAfterSeconds: NonNegativeIntegerSchema.optional(),
  directSendMaxChars: NonNegativeIntegerSchema.optional(),
  resumeMenuChoice: z.enum(['full', 'summary']).optional(),
  maxSnapshots: PositiveIntegerSchema.optional(),
  harnessFlags: z.array(HarnessFlagSchema).max(MAX_HARNESS_FLAGS).optional(),
  /**
   * `fy start --secure-browser`: every browser page this ferret opens is in a fresh, throwaway context with no saved logins,
   * discarded when the page closes (docs/browser-mode.md, "Secure mode"). Narrows what the ferret can reach, never widens it.
   */
  secureBrowser: z.boolean().optional(),
  remoteControl: z.boolean().optional(),
  /** With a name: take a free callsign instead of failing when the name is held. */
  teammateFallback: z.boolean().optional(),
  /**
   * Files attached to the opening message (`start -f`). A start's own request only: the start hands them to the
   * attachment owner and writes none into the ferret's `details.json` (that file omits this member), so the bytes live
   * only in the ferret's own `attachments/` folder.
   */
  initialAttachments: z.array(InitialAttachmentSchema).optional(),
});
export type StartOptions = z.infer<typeof StartOptionsSchema>;

/** A request to start a ferret (from the owner's route, a pack, the board, or a lead for its helper). */
export interface StartRequest {
  readonly name?: string;
  readonly parent?: FerretId;
  readonly pack?: PackId;
  readonly role?: FerretRole;
  readonly harness?: HarnessKey;
  readonly runtime?: string;
  readonly login?: string;
  readonly folder: string;
  /**
   * The linked Tail host to start it on (FT-24). Starting on another machine is not built yet (the host does not run ferrets):
   * a start that names one is refused with a plain sentence, so the field can be read before the machine picker exists.
   */
  readonly machine?: string;
  /**
   * The folder the ferret WORKS in, when it is not `folder` (a Warden investigator's own folder): an absolute, canonical
   * path (no `.`, `..` or empty segment, no trailing `/`) that the folder check accepts, or the start is refused with
   * `{ code: 'folder' }`. It is recorded as the ferret's folder in place of `folder`. Its report is read back with
   * `summary(ferret)`. Only trusted plugin code passes it; no route takes it.
   */
  readonly workFolder?: string;
  readonly prompt?: string;
  /** Start bound to an existing harness conversation (§6.2). */
  readonly harnessConversation?: string;
  /**
   * Start on a conversation that arrived from another machine (C-45, Relocate's import): the harness writes it into THIS
   * ferret's own home during the launch (`Harness.unpackConversation`) and the ferret resumes it. Only the owner's start may
   * carry one, never together with `harnessConversation`, and only a harness that can unpack takes it: every other case is
   * refused before the first write. A pack that the harness then refuses fails the launch like any other start failure.
   */
  /** Relocate stages a stopped record; the source must confirm its durable fence before the owner resumes it. */
  readonly relocated?: PackedConversation & { readonly pending?: true };
  readonly conversationSource?: ConversationSource;
  readonly by: 'owner' | 'ferret' | 'pack' | 'board' | 'warden' | 'loop';
  /**
   * `fy start --detach` (v4's meaning): answer as soon as the ferret is recorded (`starting`); the launch carries on in the
   * background and a launch that fails settles the ferret as a failed start, as any other does. A request-only fact: it is
   * never written into the ferret's `details.json`.
   */
  readonly detach?: boolean;
  /** How to start it beyond who and where ({@link StartOptionsSchema}). */
  readonly options?: StartOptions;
}

/** The route's code for a request id whose ferret failed at its start and is over: the same start goes again only under a new id. */
export const START_NEVER_RAN = 'start_never_ran';

export type StartFailure =
  | { readonly code: 'refused' | 'unservable_model'; readonly reason: string } // a start.decide taker said no, or a test-mode runner refused a real harness (`real_harness`) (`unservable_model`: what the start asked of its model cannot be given)
  | { readonly code: 'folder'; readonly reason: string } // WorkFolders refused the folder
  | { readonly code: 'harness_unavailable' | 'runner_unavailable' | 'login_unavailable'; readonly reason: string }
  /** A well-shaped harness key that no installed plugin declares: the request is wrong, not the machine (a 4xx, never a 503). */
  | { readonly code: 'harness_not_installed'; readonly reason: string }
  | { readonly code: 'state_home' | 'state_home_unresolved'; readonly reason: string } // a ferret's start in (or through a link to) the state home, or the fence could not be built (an agent start only)
  /** `over`: this request id's own ferret already failed at its start and is stopped; nothing of it runs (`START_NEVER_RAN`). */
  | { readonly code: 'failed'; readonly reason: string; readonly over?: true };

/**
 * How a resume differs from a person's plain one (today's `ResumePolicy.automatic`, copied). It defaults to `false`: an
 * explicit resume by a person is not automatic. Replacing a LIVE pane is a move's, through Ferrets' own service, and the
 * Warden's alone through {@link ResumeOptions.replaceLiveTerminal}.
 */
export interface ResumeOptions {
  /**
   * Who the revive is FOR, as the admitted credential decided it (required, no default): this is AUTHORITY, unlike
   * {@link actor}, which only names the turn's author. An agent's revive binds its folder under the state-home policy; the
   * Warden's own is an agent's unless a person asked for it.
   */
  readonly origin: LaunchOrigin;
  /**
   * Automated recovery rather than a person asking (the Warden's revive, a restart drain): recorded with the
   * `session.resumed` event so history tells the two apart.
   */
  readonly automatic?: boolean;
  /**
   * Additive (U3 fix1): who asked, for the author recorded beside the revive's turn document — the Warden's revive is
   * Ferretry's Warden (today's `resumeTurnAuthor('warden')`), so its words are never drawn as the owner's. ATTRIBUTION
   * only, never authority: it changes no policy, admission or refusal. `peer` is a ferret's send that revived this
   * one (today's `resumeTurnAuthor('peer')`): the turn names a ferret as its author. Absent: the turn names no author.
   */
  readonly actor?: 'warden' | 'peer';
  /**
   * Additive (U3 fix2): told, ONCE and under the ferret's own queue, what this resume decided — `running`: the ferret
   * was not stopped, so nothing was relaunched and a message was NOT handed over (the send shortcut); `relaunching`: it
   * was stopped and is being relaunched, with a message as its own turn. A caller that must hand a message over itself
   * decides from this answer, never from an earlier read of the ferret's state that a start or stop in between could
   * make wrong (today's one resume decided send vs. relaunch under the session lock). Not called for a resume refused
   * before it decided. Attribution of nothing: it changes no policy, admission or refusal.
   */
  readonly decided?: (disposition: 'running' | 'relaunching') => void;
  /**
   * Additive (#45 revive-on-send, today's `reviver.revive` answer): told, ONCE, what the relaunch typed into the new pane
   * for the message — the one line pointing at the numbered turn document it was written to (`text`), that turn's number
   * and the document's absolute path — right after it was typed. A message handed to a resume is carried as that pointer,
   * so it is the pointer, not the message, that the transcript will record; a caller that must prove the message landed
   * looks for exactly this text. Not called when nothing was typed (a ferret that was already running, a relaunch that
   * failed, an interactive resume with no message). A caller's own failure here never changes the resume. Attribution of
   * nothing: it changes no policy, admission or refusal; `resume`'s answer type is unchanged.
   */
  readonly onCarried?: (typed: { readonly text: string; readonly turn: number; readonly file: string }) => void;
  /**
   * Additive (Warden's alone, c58-55): replace a LIVE pane instead of answering `running` (the send shortcut). The
   * conversation's start gate, login and folder are judged FIRST, then the old pane is stopped and the ferret relaunched
   * through the ordinary launch, all in this one resume. Any other consumer is refused with a sentence, nothing resumed.
   */
  readonly replaceLiveTerminal?: boolean;
  /**
   * The resume delivers a message that was QUEUED (the Mailbox's own, after the ferret was busy), not a person's act of
   * the moment: it is never the owner's revive, however the message's origin reads, so it cannot lift a stop the owner
   * made in between. Attribution of nothing else: it changes no admission.
   */
  readonly queued?: true;
}

/** Why a move did not happen (today's `SessionMoveFailure` words and sentence). */
export interface MoveFailure {
  readonly code: string;
  readonly reason: string;
  /** Its safety check refused it while a turn of the ferret was running: nothing was touched, and the same move may go once the turn is over. */
  readonly atWork?: true;
}

/** What a move may carry beyond where it goes (today's move request, minus what only the route sets). */
export interface MoveOptions {
  /**
   * Who the move's relaunch is FOR, as the admitted credential decided it (required, no default): an agent's relaunch
   * never binds a folder inside the daemon's state home. Unlike {@link actor} and {@link movedBy}, which name who to credit,
   * this is authority.
   */
  readonly origin: LaunchOrigin;
  readonly model?: string;
  /**
   * The model (its exact selector, `[1m]` included) and the effort the move must NOT change: under the move lock the planner
   * refuses, with `keep_changed` and before anything is stopped, when the ferret is no longer on exactly these or the plan
   * would land on another. Absent: the plan decides, as ever.
   */
  readonly keep?: { readonly model: string; readonly effort?: string };
  readonly allowContextDowngrade?: boolean;
  readonly forceInflight?: boolean;
  /** Refuse under the move lock if the ferret has left the source the caller validated. */
  readonly expectedAgent?: string;
  readonly conversation?: 'resume' | 'fresh' | 'previous' | 'convert';
  /** Words that open the turn the relaunched ferret is handed: why it was moved. */
  readonly note?: string;
  /**
   * Asked twice: `first` before anything is written of the move, where a sentence leaves no trace at all, and `last`
   * as the LAST thing before the live pane is let go, when everything else that can refuse has passed: a sentence refuses the
   * move with the ferret untouched and nothing written. For a move that may only happen at a certain moment of its turn. In this
   * process only: no route sets it.
   */
  readonly lastLook?: (when: 'first' | 'last') => Promise<string | undefined>;
  /**
   * Asked once the old pane is gone and before the ferret is told anything on its new login: words that join what it is told, for what
   * only shows then (a step that began after `lastLook` and was cut). It cannot refuse any more; one that throws adds nothing. In this
   * process only: no route sets it.
   */
  readonly afterPane?: () => Promise<string | undefined>;
  /** `warden` for the Warden's own moves, so the turn is drawn as theirs. */
  readonly actor?: 'warden';
  /** Who asked, as history records it: `owner`, `session:<id>`, or `warden`. */
  readonly movedBy?: string;
}

/**
 * What makes a start idempotent. With a `requestId` the start uses its reservation (made here if `reserve` was not called):
 * the same id twice, even at the same moment or across a daemon crash, is ONE ferret. A loop run's id is its request id.
 * `digest` is of the request: when `reserve` was called first, its digest stands; without either, the daemon digests the request.
 */
export interface StartCall {
  readonly requestId: string;
  readonly digest?: string;
}

/** The refusal codes of a conditional stop (HTTP 409 `ApiError.code`): nothing was stopped and nothing was written. */
export const STOP_LAUNCH_MOVED = 'stop_launch_moved';
export const STOP_DECLINED = 'stop_declined';

/**
 * A CONDITIONAL stop ("stop only if"), judged INSIDE the ferret's own queue right before anything is done, so no start,
 * resume or restart queued ahead can complete between the caller's look and the stop:
 *
 * - `launch` is the identity the caller saw (`ferret.stop_intent`'s `launch`). A ferret that is no longer in that launch is
 *   not stopped: the call is refused `409 stop_launch_moved`. A ferret already stopped is left as it is (nothing to stop).
 * - `confirm` is asked next, in the queue; anything but `true`, a throw, or no answer within Ferrets' deadline refuses
 *   `409 stop_declined`. It runs while the ferret's queue is held, so it must never wait on this ferret's own lifecycle.
 *
 * A refused conditional stop writes no cause line and says no `ferret.stopping` or `ferret.stop_intent`.
 */
export interface StopOnly {
  readonly launch: string;
  readonly confirm?: () => Promise<boolean>;
}

/** Starting, stopping, resuming, adopting and moving a ferret: the lifecycle the Ferrets service owns. */
export interface LifecycleApi {
  /**
   * Starts a ferret FOR `origin`: who the start is for, as the admitted credential decided it (required, no default). An
   * agent's start never binds a folder inside the daemon's state home.
   */
  start(request: StartRequest, origin: LaunchOrigin, call?: StartCall): Promise<Result<FerretId, StartFailure>>;
  /**
   * Reserves the id a start with this `requestId` WILL have, durably and idempotently, BEFORE anything is spawned (kept
   * until the start finishes and 7 days after). The same `requestId` and `digest` answer the same id; the same `requestId`
   * with another digest is refused `digest-mismatch`. A caller that crashes between `reserve` and `start` replays both and
   * the start re-attaches to the one ferret: it probes the runner for the pre-minted id's pane, and only spawns when none is there.
   */
  reserve(
    requestId: string,
    digest: string,
  ): Promise<Result<FerretId, { readonly code: 'digest-mismatch' } | StartFailure>>;
  /**
   * Stops a ferret; `reason` is recorded in its history (today's default: "stopped by client"). With `only` the stop is
   * CONDITIONAL, decided inside the ferret's own queue right before anything is done ({@link StopOnly}).
   */
  stop(ferret: FerretId, how: 'polite' | 'now', reason?: string, only?: StopOnly): Promise<void>;
  /**
   * Revives a stopped ferret with its conversation. `message` is recorded in its history; delivering it into the
   * conversation is the Conversation's.
   */
  resume(
    ferret: FerretId,
    message: string | undefined,
    options: ResumeOptions,
  ): Promise<Result<FerretId, StartFailure>>;
  /**
   * Adopts a live process by its runner handle without restarting it (spine D15). It launches nothing; `origin` (required,
   * no default) is the admitted caller. An attach may only TIGHTEN the birth, never loosen it: a record that has a birth
   * keeps it whoever attaches; a record with none is stamped `agent` by an agent origin and stays without one (so stays
   * fenced) for a person or the daemon.
   */
  attach(ferret: FerretId, handle: RunnerHandle, origin: LaunchOrigin): Promise<Result<FerretId, StartFailure>>;
  /**
   * The runner handle of a running ferret (Terminals: its tmux pane id), as `ferret.json` keeps it, so a harness finds
   * the ferret's pane after a daemon restart. `undefined` for a stopped or unknown ferret. Not a secret.
   */
  handle(ferret: FerretId): Promise<RunnerHandle | undefined>;
  /**
   * Moves a ferret onto another runtime (decision #19, additive; today's move of a session): the moves module's flow, whose
   * relaunch is a resume that replaces the live pane through the ordinary launch. Same `mayTouch` rule as above.
   */
  move?(
    ferret: FerretId,
    runtime: string,
    options: MoveOptions,
    caller?: FerretId,
  ): Promise<Result<FerretSummary, MoveFailure>>;
  /**
   * Additive (r11 S10, in-process only: no route, no capability): offers a title made from the ferret's conversation (the
   * Conversation plugin's, from the first exchange or the CLI's own generated title). Written only while the ferret's title is
   * not the owner's, and recorded as `auto`: `adopted` when it was written, `kept` when the owner's title (or the same one) stood
   * or the offer was empty. A title is bounded and stripped of control characters as any other is.
   */
  adoptTitle?(ferret: FerretId, title: string): Promise<'adopted' | 'kept'>;
  /**
   * What a move that must change neither hands back as {@link MoveOptions.keep}: the model and effort the ferret runs on. As `launchFacts`,
   * and also known for a ferret started with no model named that has not answered yet: it runs on the model its runtime launches with.
   * `undefined`: not known. Rejects when its documents cannot be read. Unbound (no moves module): absent.
   */
  moveKeep?(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  /**
   * The Warden's alone (a refusal otherwise): the ferret's OWN background jobs — what its tool shell left running — that
   * keep a move from going ahead, read fresh from the move's own safety check. A job Ferretry keeps (`fy job`) rides the
   * move and is never listed. Empty when nothing of the agent's is in the way. Rejects when the pane cannot be read, so
   * nothing is moved on a guess (a pane that could not be observed is a rejection, never an empty list; one PROVED gone is
   * empty). Unbound (no moves module): absent.
   */
  backgroundJobs?(ferret: FerretId): Promise<readonly AgentJob[]>;
  /**
   * The Warden's alone (a refusal otherwise): the sentence a move of the ferret onto `runtime`, keeping `keep`, would be refused with
   * BEFORE its safety check, or `undefined`. The move's own decision, from reads alone: asked before a job is stopped, so that none ends
   * for a move that cannot be made. What runs in the pane is not part of it. Rejects when it cannot be decided. Absent: nobody can ask.
   */
  moveRefusal?(
    ferret: FerretId,
    runtime: string,
    keep: { readonly model: string; readonly effort?: string },
  ): Promise<string | undefined>;
  /**
   * The Warden's alone (a refusal otherwise): stops exactly the jobs {@link backgroundJobs} names, read afresh, with everything each of
   * them started, and nothing else: never a job Ferretry keeps, a helper of the harness, a command it cannot prove to be a background
   * job, or a process of another ferret. `stillMay` is asked once more when the jobs are known, right before the first signal: `false`
   * stops nothing (`stopped` and `survivors` are then empty). Rejects when they cannot be read or this ferret's runner cannot end a
   * single process; nothing was stopped then.
   */
  stopBackgroundJobs?(ferret: FerretId, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
}
