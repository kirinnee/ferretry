/**
 * WHAT THE REBUILD ENGINE CALLS. The engine (`engine.ts`) decides from rows and the book; everything it needs from outside is one of
 * these small interfaces, so it is tested with fakes and `wiring.ts` alone knows who answers. The Board, the lead's head, the clean
 * copy the checks run in and the start gate are today's own ports (`../rounds/ports.ts`) and are called as they are.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import type { Finding, OpenNeed, RedesignRequest, ReviewSeat, RoundRunRow } from '../../../contract/index.ts';
import type { LeadStanding } from '../lead-standing.ts';
import type { Ledger, PendingEntry } from '../rounds/ledger.ts';
import type { RoundBoard, RoundCommands, RoundFerrets, RoundGit, RoundLimits } from '../rounds/ports.ts';
import type { RunFamily } from '../rounds/run-family.ts';
import type { RunStore } from '../rounds/run-store.ts';

// ── the seam with today's loop ──────────────────────────────────────────────────────────────────────────────────────────

/** What today's runner leaves to this loop: its runs, their stop, and the words of their pass (it still delivers them). */
export interface LoopElsewhere {
  /** What a run of the loop that is gone is ended with: said to its lead and kept as its reason. */
  readonly gone: string;
  owns(run: Pick<RoundRunRow, 'config'>): boolean;
  stop(run: RoundRunRow, reason: string): Promise<void>;
  /** `undefined`: the pass is not one of this loop's. */
  passWords(
    entry: Pick<PendingEntry, 'task' | 'generation' | 'round'>,
    sha: string,
    board: { readonly moved: boolean; readonly reason?: string },
  ): Promise<string | undefined>;
}

/** What both loops stand on, built once. */
export interface LoopParts {
  readonly runs: RunStore;
  readonly ledger: Ledger;
  readonly board: RoundBoard;
  readonly git: RoundGit;
  readonly commands: RoundCommands;
  readonly limits: RoundLimits;
  /** Asked whether a ferret still runs: the one place that knows a restart's ferret on its way back is not dead. */
  readonly ferrets: Pick<RoundFerrets, 'standing' | 'leadStanding'>;
  /** Stops what an ENDED run leaves behind, its seats and their helpers; this loop stops only what a finished round of a running one left. */
  readonly family: Pick<RunFamily, 'look' | 'helpersOf'>;
}

// ── tries in git (`tries.ts`) ───────────────────────────────────────────────────────────────────────────────────────────

/** Whose folder it is: one per task and run generation. */
export interface TryRun {
  readonly task: string;
  readonly generation: number;
  /**
   * Set for a REPAIR of one pass (the time of that pass, ms): its folder and refs have names of their own (`RunName`), so no run's
   * open, close or look at ended runs ever takes it, and it never takes a run's.
   */
  readonly repair?: number;
  readonly lead: string;
  /** The lead's own folder: only its repository is used, never its files, branch or index. */
  readonly folder: string;
}

/** What a commit of the folder came to: the ONE commit with the base as its parent, or nothing to commit. */
export type Squashed = { readonly kind: 'commit'; readonly sha: string } | { readonly kind: 'nothing-changed' };

export interface TryFolder {
  /** Where every ferret of the round works. */
  readonly path: string;
  /** Saves whatever stands in the folder under the ref of try `n`, and only then goes back to the base. Asked again, it loses nothing. */
  reset(n: number): Promise<Result<void, string>>;
  /** Files the builder did not commit (they are in the squash all the same; the builder is told). */
  leftovers(): Promise<readonly string[]>;
  /** An id of what stands in the folder now (a tree): the same files give the same id, one new change a new one. */
  snapshot(): Promise<Result<string, string>>;
  /** Everything in the folder as ONE commit on the base, kept under a ref. Asked again on the same files, the same content. */
  squash(message: string): Promise<Result<Squashed, string>>;
  /** Puts the folder on `sha`, runs the named tools there and answers a new commit on the SAME base, or nothing changed. */
  tidy(sha: string, commands: readonly string[], message: string): Promise<Result<Squashed, string>>;
}

export interface Tries {
  /**
   * The loop's own folder on `base`: made the first time, the SAME one every time after, its files untouched (a restart goes on in it).
   * It never takes another run's folder away: somebody may work there, and only the engine's look at finished runs asks who does.
   */
  open(run: TryRun, base: string): Promise<Result<TryFolder, string>>;
  /**
   * `loop/<task>` stands on `sha` (new, or forward, never back). `standsElsewhere`: the branch has gone on past `sha` already, so it is left and
   * the commit is found under `ref`. Needs no folder. Asked again: the same answer.
   */
  land(
    run: TryRun,
    sha: string,
  ): Promise<Result<{ readonly branch: string; readonly standsElsewhere?: { readonly ref: string } }, string>>;
  /** Whether the run's folder is there. Never throws. */
  stands(run: TryRun): Promise<boolean>;
  /**
   * Saves what stands in the run's folder under a ref and only then removes it; an error means the folder still stands. `kept` is the ref
   * of the run's newest saved try, whether or not the folder was still there: a second call after a crash answers the same. Needs no
   * `open` before it, and never throws.
   */
  close(run: TryRun): Promise<Result<{ readonly kept?: string | undefined }, string>>;
}

/** What a tries adapter stands on: the kernel's spawn and clock, the lead's work root, Ferretry's worktrees root, and the limits a tool runs inside. */
export interface TriesHostPort {
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  readonly placement: () => PlacementApi | undefined;
  /** The lead's own work folder, as a fenced root handle: the repository the worktree is cut from. */
  readonly work: (ferret: FerretId) => RootHandle;
  /** Ferretry's own worktrees root, where every folder of a loop lives. */
  readonly worktrees: () => RootHandle;
}

/** Makes the tries over a host: `adapters/rebuild/tries-adapter.ts` answers it, and the daemon's entry hands it in. */
export type TriesFor = (host: TriesHostPort) => Tries;

// ── ferrets ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SeatStart {
  readonly requestId: string;
  readonly lead: string;
  readonly folder: string;
  readonly runtime: string;
  readonly title: string;
  readonly prompt: string;
}

/** Why a ferret that ended did not finish: only the cause `completed` (its own `fy signal done`) is an end of work. */
export interface SeatStop {
  /** `limit`: its login ran out, it goes on when the login may start. `other`: somebody or something else ended it, the round is unfinished. `unread`: the cause could not be read. */
  readonly by: 'limit' | 'other' | 'unread';
  /** One plain sentence for the lead. */
  readonly why: string;
  /** When it ended. */
  readonly atMs: number;
}

export interface SeatLook {
  readonly standing: 'live' | 'ended' | 'gone';
  /** Set only for a ferret that ended and did not say it was done. */
  readonly stop?: SeatStop | undefined;
  /** It stands in the machine's start line and does not run yet: what it waits for, so "waits for <this>" can be said ("memory, 2 ahead of it"). */
  readonly waitsFor?: string | undefined;
}

export interface SeatRefusal {
  readonly why: string;
  /**
   * `waits`: no room, no login just now: it goes by itself. `error`: something is wrong that waiting does not cure. `over`: this
   * request's own ferret failed at its start, so only a NEW request can fill the seat.
   */
  readonly kind: 'waits' | 'error' | 'over';
}

export interface LoopFerrets {
  /** Idempotent on `requestId`: asked again, the same ferret. It may stand in the start line; a refusal is tried again at the next look. */
  start(request: SeatStart): Promise<Result<{ readonly ferret: string }, SeatRefusal>>;
  look(ferret: string): Promise<SeatLook>;
  /** Wakes an ended ferret in its own conversation with these words. One that runs is left alone (`ok`). */
  wake(ferret: string, words: string): Promise<Result<void, string>>;
  /**
   * Does Ferrets hold anything for this request id (reserved, launched, gone or failed)? `unreadable`: it could not be read, which is never
   * "nothing there".
   */
  reserved(requestId: string): Promise<'none' | 'held' | 'unreadable'>;
  /** When the ferret was last started or brought back (its newest start or revive in the causes); `undefined` when that cannot be read. */
  lastStart(ferret: string): Promise<number | undefined>;
  /** Asks the ferret and every helper below it to stop, politely; answers how many of them still run. One that cannot be stopped is counted, never thrown. */
  stopAll(ferret: string, reason: string): Promise<number>;
  /** How many run of this ferret and everybody below it. */
  living(ferret: string): Promise<number>;
  leadStanding(lead: string): Promise<LeadStanding>;
  /** Those of these runtime names nothing on this computer has. */
  missing(runtimes: readonly string[]): Promise<readonly string[]>;
}

export interface LeadFolder {
  /** Files in the lead's folder that are in no commit, so not in the build. */
  uncommitted(lead: string, folder: string): Promise<number>;
}

// ── what each seat is told (`words.ts`) ─────────────────────────────────────────────────────────────────────────────────

/** What is built and judged: the approved plan. */
export interface LoopPlan {
  readonly title: string;
  readonly goals: readonly { readonly id: string; readonly text: string }[];
  readonly checks: readonly { readonly command: string; readonly proves: readonly string[] }[];
  /** The plan's own text. */
  readonly markdown: string;
}

export interface SeatFacts {
  readonly task: string;
  readonly generation: number;
  readonly round: number;
  /** The most failed rounds before the loop stops and asks. */
  readonly of: number;
  readonly folder: string;
  readonly base: string;
  readonly minutes: number;
  readonly plan: LoopPlan;
}

/** One failed check with the end of what it said. */
export interface RedCheck {
  readonly name: string;
  readonly tail: string;
}

/** What the two late checks are told of one finished round. */
export interface RoundStory {
  readonly round: number;
  readonly sha: string | null;
  /** It never came to a judgement (somebody did not come back). */
  readonly unfinished: boolean;
  readonly red: readonly RedCheck[];
  readonly findings: readonly Finding[];
  /** The needs this round's weighing named, in its order. */
  readonly needs: readonly OpenNeed[];
}

/** Every text is made of facts; every word of a ferret inside it is quoted as data. */
export interface SeatWords {
  /** `review`: the ONE review (`reviewText`), absent in a first build. */
  builder(facts: SeatFacts & { readonly review: string | undefined }): Promise<string>;
  /** The same builder goes on, or a fresh one in its place: its checks are red. `last`: the round fails if they are red once more. */
  sentBack(
    facts: SeatFacts & {
      /** As for the builder. */
      readonly review: string | undefined;
      readonly red: readonly RedCheck[];
      readonly leftovers: readonly string[];
      readonly last: boolean;
    },
  ): Promise<string>;
  reviewer(
    facts: SeatFacts & {
      readonly sha: string;
      readonly seat: ReviewSeat;
      /** Open needs of earlier rounds: each reviewer says of every one of its areas whether it is gone. */
      readonly needs: readonly OpenNeed[];
      readonly openIssues: readonly string[];
    },
  ): Promise<string>;
  dampener(
    facts: SeatFacts & {
      readonly sha: string;
      readonly findings: readonly Finding[];
      /** Open needs of earlier rounds no reviewer spoke about: the dampener says of each whether it is gone. */
      readonly unsettled: readonly OpenNeed[];
      readonly quickFix: readonly string[];
    },
  ): Promise<string>;
  checkpointer(facts: SeatFacts & { readonly rounds: readonly RoundStory[] }): Promise<string>;
  redesign(
    facts: SeatFacts & {
      readonly sha: string;
      readonly rounds: readonly RoundStory[];
      /** The design in force, when an earlier redesign check wrote one. */
      readonly design: RedesignRequest | undefined;
    },
  ): Promise<string>;
}

// ── what is told outside ────────────────────────────────────────────────────────────────────────────────────────────────

const LOOP_NOW_ROLES = [
  'builder',
  'checks',
  'reviewer',
  'dampener',
  'quick-fix',
  'judge',
  'checkpointer',
  'redesign',
] as const;
export type LoopNowRole = (typeof LOOP_NOW_ROLES)[number];

/** The result the owner reads, with its small notes. */
export interface LoopResults {
  /** Told BEFORE the run is ended, so a crash cannot lose it: safe to call twice for one (task, generation). */
  passed(run: RoundRunRow, sha: string): Promise<void>;
}
