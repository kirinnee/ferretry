/**
 * THE RUNNER'S PORTS (E10). Everything the round runner needs from outside the loops plugin is one of these small interfaces,
 * so the state machine is tested with fakes and the wiring (`wiring.ts`) is the only place that knows which plugin answers which.
 * Each is narrower than the plugin behind it on purpose: the runner asks for what it uses and cannot reach for more.
 */
import type { ReviewTag } from '../../../contract/index.ts';
import type { Result } from '@ferretry/std';
import type { MovedBy } from '../items/texts.ts';
import type { LeadStanding } from '../lead-standing.ts';
import type { OwnerWords } from './owner-words.ts';
import type { WorkWord, WorkWordKind } from '@ferretry/plugin-board/contract';
import type { ChecksRead, RequiredChecks } from '@ferretry/plugin-pulls/contract';

/** One live pull request of a task, as far as picking the run's own takes it (see `pull.ts`). */
export interface TaskPr {
  readonly url: string;
  /** `owner/name`, as the link names it. */
  readonly repo: string;
  readonly state: 'open' | 'closed' | 'merged' | 'unknown';
  /** The branch it was opened from; absent on a link the watcher has not read yet. */
  readonly headRef: string | undefined;
  /** The commit the watcher last read it at (the head while open); absent when none was read. */
  readonly revision: string | undefined;
}

/** What the runner reads of a make task: only what it decides on. */
export interface TaskFacts {
  readonly task: string;
  /** The task's own title, for the words the owner reads. */
  readonly title?: string | undefined;
  /** The branch the task keeps (its link: `fy task link <task> --branch <name>`), or `undefined` when it keeps none. */
  readonly branch?: string | undefined;
  readonly project: string;
  /** The task's own stage (`work`, `built`, `superseded`...); `undefined` for a task with no work block (a legacy task). */
  readonly stage: string | undefined;
  readonly kind: string | undefined;
  readonly size: 'tiny' | 'small' | 'medium' | 'large' | undefined;
  readonly risk: 'low' | 'medium' | 'high' | undefined;
  readonly reviewTags: readonly ReviewTag[];
  /** The triage's ranked performance parameters as they were written, or `undefined` when it ranked none. */
  readonly performance: { readonly params: readonly string[]; readonly mode: 'absolute' | 'felt' } | undefined;
  readonly specMarkdown: string | undefined;
  /** The digest (sha-256, hex) of the spec's markdown: the identity of the spec version a round was opened under. */
  readonly specDigest: string | undefined;
  /** Whether the current spec carries an approval (owner, lead, or "needed none"). Commands run only when it does. */
  readonly specApproved: boolean;
  readonly deadlineMs: number | undefined;
  /** The PRs that speak for the spec that stands (`livePrs`), never every link ever made. */
  readonly prs: readonly TaskPr[];
  /** The ferret holding the task (its assignee, else its owner): a lead may start rounds only on a task it holds. */
  readonly holder: string | undefined;
}

export interface RoundBoard {
  /** The task, or `undefined` when there is none. */
  facts(task: string): Promise<TaskFacts | undefined>;
  /** The owner's own words the task comes from, as the Board says whose they are. A Board that is off, or a task that is gone, THROWS: no role starts without them. */
  words(task: string): Promise<OwnerWords>;
  /** The owner's own "no loop" for the task, in their words (empty when none were kept); `undefined` when they said none. */
  ownerSaidNoLoop(task: string): Promise<string | undefined>;
  /**
   * The JUDGE passed `sha`: the Board moves the task to built through its own stage rules (waits, deadline, spec). `moved: false`
   * says why not (the Board refused, in words) and the lead is told to make the move; it is never a failed judgement. A port that
   * cannot be answered (the Board is off) THROWS and the outbox row is tried again.
   */
  built(
    task: string,
    sha: string,
    /** The digest of the approved spec the pass was judged under: its VERSION is what the Board checks, and it refuses a pass for a version that is not the one the task holds. */
    spec: string,
  ): Promise<{ readonly moved: true } | { readonly moved: false; readonly reason: string }>;
  /**
   * A breaker trip: the Board stalls the task (over its rounds) under an OWNER HOLD that only the owner's disposition clears, or
   * answers a deadline trip (`failed` is the Board's own deadline sweep's to write). `ask` is the key of the owner's one Inbox
   * question. `moved: false` says why not; the lead is told, and it is never a failed judgement.
   */
  stage(
    task: string,
    trip: { readonly stage: 'stalled' | 'failed'; readonly words: string; readonly ask: string },
  ): Promise<{ readonly moved: true } | { readonly moved: false; readonly reason: string }>;
  /**
   * What the Board holds of a task for the owner NOW: its stage and the owner hold a trip put on it (the key of the trip and its
   * words). `undefined` when there is no such task; a Board that is off THROWS. The owner's item stands exactly while this says so.
   */
  hold(task: string): Promise<
    | {
        readonly stage: string | undefined;
        /** The reason of its newest stage move or drop: what the owner's answer wrote. */
        readonly lastReason?: string | undefined;
        /** Who wrote that move or drop: only a person's words are "his words". */
        readonly lastBy?: MovedBy | undefined;
        /** The task's owner ferret, when its owner is a ferret. */
        readonly owner?: string | undefined;
        /** What its ferret wrote it is for: its premise, else its one line. */
        readonly purpose?: string | undefined;
        /** The task's own title. */
        readonly title?: string | undefined;
        readonly hold: { readonly ask: string; readonly words: string } | undefined;
      }
    | undefined
  >;
  /** Says all of one kind that is true now, along the Board's road (`BoardApi.say`). A Board that is off is told nothing: no work goes on then. */
  say(kind: WorkWordKind, words: readonly WorkWord[]): Promise<void>;
  /** A note on the task's history, written as `by` (the lead, who holds the task). Best effort: a refused note is not a failed round. */
  note(task: string, by: string, text: string): Promise<void>;
}

/** Where a role's ferret stands, in the words the runner decides on. */
export type RoleStanding = 'live' | 'ended' | 'gone';

interface StartedRole {
  readonly ferret: string;
}

/**
 * Why a start was refused. A plain sentence may clear by waiting; `certain` cannot (no such harness, a model that cannot be served, the
 * folder, the state home); `over` is a request id that a launch which FAILED used up, so it answers the same for ever. `launch` is the
 * launch's OWN sentence, said when the failure is told at its first answer (the stock sentence of a replayed answer says only that it is over).
 */
export type StartRefusal =
  | string
  | { readonly certain: true; readonly sentence: string }
  | { readonly over: true; readonly sentence: string; readonly launch?: string }
  | { readonly sentence: string };

export interface RoundFerrets {
  /**
   * Starts a role's ferret under the lead (`by: 'loop'`), idempotent on `requestId`: a replay answers the SAME ferret. A refusal
   * (no such runtime, the folder, the start gate) is a sentence for the lead.
   */
  start(request: {
    readonly requestId: string;
    readonly lead: string;
    readonly folder: string;
    readonly runtime: string;
    readonly title: string;
    readonly prompt: string;
  }): Promise<Result<StartedRole, StartRefusal>>;
  standing(ferret: string): Promise<RoleStanding>;
  /** Asks a live role to stop (polite). Never kills. */
  stop(ferret: string, reason: string): Promise<void>;
  /**
   * Whether the lead is there. Anything that STOPS, DROPS, TELLS or CLOSES because a lead is gone asks this: only `gone` (not found
   * in a COMPLETE roster) may; `unknown` (the records are still loading, or one cannot be read) waits for the next tick.
   */
  leadStanding(lead: string): Promise<LeadStanding>;
}

export interface RoundGit {
  /** The commit the lead's folder's work is on now (a full lower-case sha), or why it could not be read. */
  head(lead: string, folder: string): Promise<Result<string, string>>;
  /**
   * Where `sha` lives, read from git now: whether a remote branch holds it and whether the main branch does. A fact git could not
   * answer is left out (never guessed). Optional: a git that cannot say answers nothing and the lead is told nothing of it.
   */
  placed?(
    lead: string,
    folder: string,
    sha: string,
  ): Promise<{ readonly pushed?: boolean; readonly mainHas?: boolean }>;
}

export interface RoundCi {
  checksOn(project: string, repo: { readonly owner: string; readonly name: string }, sha: string): Promise<ChecksRead>;
  required(
    project: string,
    repo: { readonly owner: string; readonly name: string },
    branch: string,
  ): Promise<RequiredChecks>;
}

/** A checkout of ONE commit that commands run in, and its removal. */
export interface CommandSnapshot {
  /** Runs ONE command of an APPROVED spec's `Built check` in the checkout, as the lead (its limits, a sealed environment, no secret), killed at `timeoutMs`. It never throws. */
  run(input: { readonly command: string; readonly timeoutMs: number }): Promise<CommandResult>;
  /** Removes the checkout. Never throws. */
  close(): Promise<void>;
}

/** What a checkpoint command did. `tail` is the last part of its output, already clipped. */
export interface CommandResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly tail: string;
}

export interface RoundCommands {
  /** Whether `folder` is the lead's own work folder or inside it: a command runs only where the lead itself could. */
  reaches(lead: string, folder: string): boolean;
  /**
   * Checks out `sha` into a DETACHED worktree of the lead's repository (`git worktree add --detach`), so what a command sees is
   * exactly that commit whatever the lead's folder does meanwhile. A failure is a sentence.
   */
  open(lead: string, folder: string, sha: string): Promise<Result<CommandSnapshot, string>>;
}

/** Who makes the model a runtime runs: its model provider's catalogue, else its harness. */
export interface RoundMakers {
  /** The maker of the runtime named, or `undefined` when no runtime has that name (the sentence is the caller's). */
  makerOf(runtime: string): Promise<string | undefined>;
}

export interface RoundWake {
  /** Types a line to a ferret as Ferretry's Loops; `sendId` makes a repeat a no-op. False when it could not be delivered. */
  send(ferret: string, sendId: string, message: string): Promise<boolean>;
}

/** The start gate and the numbers that bound a start. */
export interface RoundLimits {
  /** `open: false` says why nothing new may start (a halt, a broken settings file). */
  gate(project: string): Promise<{ readonly open: true } | { readonly open: false; readonly reason: string }>;
  /** How many round ferrets may be alive at once on the machine (`concurrentRuns`), and in this project. */
  ceiling(project: string): { readonly machine: number; readonly project: number };
  /** The wall clock the project bounds a role with: its `run.minutes` when its file NAMES one, else infinite (a role keeps only its own clock: `ROUND_TIMES`). */
  roleMs(project: string): number;
}
