import type { LeadCause } from './lead-report.ts';
import type { WardenAction, WardenAutoMoveTrigger, WardenConfig } from './protocol.ts';
import type { AgentJob, PackFleetFacts } from './foreign.ts';
import type { AutoMoveMemory, AutoMoveSessionMemory } from './auto-move.ts';
import type { AskedWhy } from './auto-move-allowed.ts';
import type { LoginChoice } from './move-proposal.ts';
import type { WardenSessionView } from './types.ts';
import type { MoveProposal } from './move-proposal.ts';
import type { TellLead } from './lead-teller.ts';
import type { LimitStopPort } from './auto-move-limit-stop.ts';
import type { FailedFacts } from './auto-move-failures.ts';
import type { WardenOwnerHoldKind } from './owner-hold.ts';
import type { ApprovedWaitsFile } from '../../contract/approved-waits.ts';

/** What stopping a ferret's own jobs did: what was stopped, and what is somehow still running. */
export interface StoppedAgentJobs {
  readonly stopped: readonly AgentJob[];
  readonly survivors: readonly AgentJob[];
}

/**
 * Whether a ferret's jobs can be stopped one by one on this computer (`docs/config-files.md`): the check needs to see where a command writes and
 * when it started, and only Linux shows both.
 */
export const jobsCanBeStopped = (platform: string): boolean => platform === 'linux';

interface WardenAutoMoveNotice {
  readonly sessionId: string;
  /** What moves the ferret: the owner's words and the agenda item's context differ for a login that ended. */
  readonly trigger: WardenAutoMoveTrigger;
  readonly title: string;
  readonly subject: string;
  readonly why: string;
  /**
   * The episode this notice is about, when it is one that can come round again (no login left to try). The owner hears
   * ONE notice per key, even if they dismissed it; a different episode is a different key. Absent: the notice is the
   * ferret's one open item.
   */
  readonly key?: string;
  /** What is known of the ferret's wait, so the one machine notice says what is true of it (`auto-move-failures.ts`). */
  readonly facts: FailedFacts;
}

/** What a move must not change: the model (selector included) and the effort the ferret runs on. */
export interface MoveKeep {
  readonly model: string;
  readonly effort?: string;
}

export interface WardenAutoMovePorts {
  /** Mask raw provider detail before notice clipping or failed-move listing. A failure emits no unmasked notice. */
  mask?(text: string): Promise<string>;
  /** The fleet's facts as `fy recommend` reads them. Throws when they cannot be read: no login is chosen blind. */
  facts(): Promise<PackFleetFacts>;
  /**
   * Why the ferret must not be moved right now — an input card open, a secret it holds, a surface it handed to
   * the owner, a prompt waiting on them — or `undefined`. Total: a check that cannot be made is a reason.
   */
  ownerHold(sessionId: string, kind?: WardenOwnerHoldKind): Promise<string | undefined>;
  /**
   * Why a ferret the OWNER drives is not at a quiet moment (text in its box, a screen that cannot be read), or `undefined` when it is.
   * Absent: a driven ferret is never moved before its limit (`auto-move-near.ts`).
   */
  drivenQuiet?(sessionId: string): Promise<string | undefined>;
  /**
   * Ask for a fresh usage number of these logins, because a ferret stands near its limit and the number of its targets is too old
   * to move on. On demand, just before a move, never by a timer; Logins reads at most once a minute for each login and keeps
   * only the number. Answers the logins nobody was asked about, which was no try. Never rejects; absent: the numbers stay as they were and a target without a fresh one is not moved to.
   */
  refreshNumbers?(loginIds: readonly string[]): Promise<readonly string[]>;
  /**
   * The kernel's clock: run `action` once after `delayMs`, and return the way to cancel it. It bounds the wait for `refreshNumbers`
   * (10 s), so a slow login never holds the one move lock. Absent: the wait is not bounded.
   */
  after?(delayMs: number, action: () => void): () => void;
  /** The ferret's own background jobs that keep the move's safety check from passing. Throws when it cannot look. */
  blockingJobs(sessionId: string): Promise<readonly AgentJob[]>;
  /**
   * Why the move onto `agent` would be refused whatever runs in the ferret's pane, or `undefined`: asked before any job is stopped for it.
   * A rejection is no answer, and no job is stopped then either. Absent: nobody can be asked, and the jobs are stopped as allowed.
   */
  moveRefusal?(sessionId: string, agent: string, keep: MoveKeep): Promise<string | undefined>;
  /**
   * Stop the jobs {@link blockingJobs} names, read afresh, and nothing else. `stillMay` is asked right before the first signal: `false`
   * stops nothing. Throws when this ferret's jobs cannot be stopped at all (nothing was stopped then).
   */
  stopJobs(sessionId: string, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
  /**
   * Whether this wiring can stop the ferret's jobs at all; absent means it can. Answering `false` makes the owner's
   * `forceStopBackground` inert: the move is held for the jobs exactly as when stopping is not allowed, and
   * {@link stopJobs} is never called.
   */
  stopsJobs?(): boolean;
  /**
   * From when (epoch milliseconds) jobs may be stopped: zero where the file says so in words, else an hour after the owner was told that they are.
   * `undefined`: they were not told yet, or it cannot be known; the move is then held for the jobs. The member absent: always.
   */
  stopsJobsFrom?(): Promise<number | undefined>;
  /**
   * Move the ferret — same session — to `agent`. `note` opens the turn it is handed (a resting ferret moved before the cut gets none: its turn
   * is over). `atBreak`: it is working, so it is read once more, as the last thing before its pane goes, that it stands between two steps;
   * `BreakPassedError` when it does not (nothing was touched). `noteIfCut`: it was found at rest; it is told these words only when its
   * transcript says, its old pane gone, that its last turn was cut since then. Throws when it did not move.
   */
  move(
    sessionId: string,
    request: {
      readonly agent: string;
      readonly from: string;
      readonly note?: string;
      readonly keep: MoveKeep;
      readonly atBreak?: true;
      readonly noteIfCut?: { readonly note: string; readonly sinceMs: number };
    },
  ): Promise<void>;
  /**
   * Resume the ferret in place — the guarded resume every Warden act shares, as the Warden's own origin — when the
   * limit it sat on has reset. `message` is the turn it is handed (a live ferret is told it by a send; a stopped one
   * starts on it). Throws when Ferrets refused it, with the reason.
   */
  resume(sessionId: string, message: string): Promise<void>;
  /**
   * ONE message to a ferret the owner drives, typed now or not at all (`sayNowOrTakeBack`): `sent` when it was typed (or its fate is not
   * known, which counts as sent), `withdrawn` when Mailbox could only KEEP it (a person has text in the box) and it was taken back from the
   * queue, so it can never arrive hours later and start a turn nobody wants. `sendId` is the same for the same reset, so a repeat after a
   * lost ledger write is the same message, not another. Absent: such a ferret is never gone on for. Throws when the message was refused.
   */
  say?(sessionId: string, message: string, sendId: string): Promise<'sent' | 'withdrawn'>;
  /**
   * Whether the ferret's transcript shows any message or tool call AFTER `resetMs` (`moved-after-reset.ts`): the proof taken right before
   * the one go-on message to a ferret the owner drives. `unread` when the end of the transcript cannot be read. Absent: nothing is sent.
   */
  movedSince?(sessionId: string, resetMs: number): Promise<'moved' | 'cancelled' | 'waiting' | 'quiet' | 'unread'>;
  /** The identity of the ferret's current launch (it changes when the ferret is started again); `undefined` when it cannot be read. */
  launchKeyOf?(sessionId: string): Promise<string | undefined>;
  /**
   * The login the ferret is on NOW, read inside the mover's lock — a sweep and a budget stop may both have meant to
   * move it, and the second must see that the first already did. `undefined` when it cannot be read or is gone.
   */
  agentOf(sessionId: string): Promise<string | undefined>;
  /**
   * The owner's ONE item for a login a moved ferret gave no sign of life on (by the login, never by a ferret: that one may be stopped),
   * and its end: when a move there works, or the hour the Warden leaves it alone is over. Absent: nothing is raised.
   */
  readonly loginBroken?: {
    raise(
      login: string,
      wrapper: string,
      untilMs: number,
      ferret?: string,
      more?: number,
      again?: number,
      waits?: boolean,
    ): Promise<void>;
    clear(login: string, why: string): Promise<void>;
  };
  /**
   * The model (its exact selector, `[1m]` included) and the effort the ferret runs on NOW, read live; `undefined` when they
   * cannot be established (none recorded and none its runtime is known to launch with, the ferret is gone). A failed read throws. Every move is refused without it.
   */
  launchOf(sessionId: string): Promise<MoveKeep | undefined>;
  /**
   * The conversation the ferret is bound to and whether its harness still has it (the read a move judges first). Absent, or an answer
   * of `undefined` (not known, cannot be read): nothing is changed from how a move behaves without it.
   */
  conversationOf?(
    sessionId: string,
  ): Promise<{ readonly id: string | undefined; readonly present: boolean | undefined } | undefined>;
  /**
   * Who has been moved, when, and what each was asked or held for (`auto-move.ts`). The mover owns it: every
   * read and write happens inside its one lock, so two paths can never both pass the hourly cap.
   */
  readonly ledger: {
    read(): Promise<unknown>;
    write(memory: AutoMoveMemory, actions?: readonly WardenAction[]): Promise<void>;
  };
  /**
   * Asks the owner to approve moving a ferret to another login (one approval per proposal, the same one again while it
   * stands). `because` is the trigger's own sentence; `reading` is set when the login has no fresh usage reading ("no fresh
   * reading: unknown (last read 4 min ago)"), so the owner is told it is not known to have room. `'raised'`, or why it could
   * not be asked (a full board, say).
   */
  propose(
    proposal: MoveProposal,
    because: string,
    reading?: string,
    /** For a login that ended: how many ferrets stand on it this look (the one question is for all of them). */
    standing?: number,
    /** For a question that follows a Yes which ran out: what the owner reads first ("your earlier Yes ran out after 60 minutes: …"). */
    ranOut?: string,
    /** Why it is asked although both logins have the switch on (`askedWhy`). */
    why?: AskedWhy,
    /** The logins the owner may pick in the card, best first (`move-proposal.ts`): given, the question is a choice, not a yes or no. */
    logins?: readonly LoginChoice[],
    /** The login the limit is on, when the card is drawn from where the ferret stands after a move that failed. */
    limitLogin?: string,
  ): Promise<'raised' | { readonly refused: string }>;
  /**
   * Put the ferret on the ONE machine notice of ferrets that wait for a login or could not move (never a notice of its own).
   * Throws when it was refused, so the Warden knows the owner was NOT told and tries again.
   */
  notifyOwner(notice: WardenAutoMoveNotice): Promise<void>;
  /** Append one Warden event to the ferret's own journal. Total. */
  emit(sessionId: string, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
  journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  /**
   * The Warden could not move `sessionId`; `detail` says why. Lists the ferret on the one machine item of ferrets the
   * Warden could not move (`auto-move-failures.ts`). Absent: nothing is listed. Total: a throw is swallowed.
   */
  failed?(sessionId: string, detail: string, quiet: boolean, facts?: FailedFacts): Promise<void>;
  /** A run is over: drop what no longer needs a move (moved, stopped or gone) from that list. Absent: nothing is dropped. */
  settled?(): Promise<void>;
  /** The owner was asked to approve moving `sessionId`: drop it from that list, since it now waits on them. Total. */
  proposed?(sessionId: string): Promise<void>;
  /** The ferrets that list says wait at a usage limit. Absent: none are known, and nothing is taken out of it by a look. */
  waiting?(): Promise<readonly string[]>;
  /** `sessionId` does not wait at a limit any more (it works, the ladder has its stop, or the Warden is off): take it off that list. Total. */
  unlist?(sessionId: string): Promise<void>;
  /**
   * Tell the ferret's lead what stopped a move (`lead-teller.ts`): once per cause, to its live autonomous lead, else (where the
   * owner has no item of their own for it) to the owner's quiet list. Total. Absent: nobody is told; nothing else changes.
   */
  readonly lead?: TellLead;
  /**
   * The stops ladder's one door (`auto-move-limit-stop.ts`): a ferret that is CUT at its limit and that no login can take is reported
   * there FIRST, and the ladder asks its lead, the next above, the ferret the owner drives, then raises one item. Absent, or a report
   * that fails: the lead is told the old way (`lead`).
   */
  readonly stops?: LimitStopPort;
  /**
   * Closes the open question "Move X to Y?" about a ferret's ENDED login (the login works again before the owner answered). Absent, or a
   * failure: the question stays and a Yes then says the login works again, so nothing is moved. With `askId`: exactly that question, whatever asked it,
   * while it is open; one he answered in the meantime stays answered.
   */
  withdraw?(sessionId: string, from: string, askId?: string): Promise<void>;
  /** Exact approvals and original raise times on this source login, including archived owner answers. Throws on unknown. */
  approvals(
    sessionId: string,
    from: string,
    sinceMs?: number,
    askId?: string,
  ): Promise<{
    readonly open: number;
    readonly rejected: boolean;
    readonly approval?: NonNullable<AutoMoveSessionMemory['proposed']>;
    /**
     * Set only when `askId` is given and THAT ask is closed with exactly ONE answer, by the owner, whose effect is "approve": the Yes that is
     * being carried out. `raiseKey` names the ferret, the logins and the trigger it was asked for.
     */
    readonly answeredYes?: {
      readonly askId: string;
      readonly raiseKey: string;
      readonly at: string;
      /** The login the owner picked in a choice card, when the card was one: it, not the key's login, is what is carried out. */
      readonly chose?: string;
    };
  }>;
  /**
   * The owner's Yes that waits for its ferret's background jobs (`approved-waits.json`): written BEFORE the Yes is answered, read and changed
   * only inside the mover's lock. Absent: a Yes that meets a running job is refused at the click, as ever.
   */
  readonly waits?: {
    /** Throws when the file cannot be read. */
    read(): Promise<ApprovedWaitsFile>;
    /** `change` runs on what is stored NOW; its answer is stored. Throws when it cannot be written. */
    update(change: (file: ApprovedWaitsFile) => ApprovedWaitsFile): Promise<ApprovedWaitsFile>;
  };
}

export interface WardenAutoMoveInput {
  readonly fleet: readonly WardenSessionView[];
  readonly config: WardenConfig;
  readonly nowMs: number;
}

export interface WardenAutoMoveResult {
  readonly actions: readonly WardenAction[];
  /** The ferrets moved this run, so the sweep does not flag them on the same pass. */
  readonly moved: ReadonlySet<string>;
  /** The ferrets resumed at their reset this run, so the sweep does not flag `quota_reset_passed` for them. */
  readonly resumed: ReadonlySet<string>;
}

/**
 * One wave of `login_ended` moves: the fleet's facts read FRESH for it (never carried from an earlier sweep), and how many
 * ferrets each login has been given so far, which is what spreads them.
 */
export interface Wave {
  /** The look's facts: replaced when a ferret's ask brought fresher numbers, so every later ferret of the look judges on them. */
  facts: PackFleetFacts;
  /** The look's counts of ferrets sent to each login (the ten minutes before it included): ONE map for every trigger. */
  readonly placed: Map<string, number>;
}

export interface Considered {
  /** A question was raised in this very call (the answer of the raise, not what the ledger says of its intent). */
  readonly raised?: true;
  readonly failure?: LeadCause;
  /** The move landed and failed after: the ferret stands on the new login, and a card with the logins is drawn from there (no notice). */
  readonly drew?: true;
  /** The current refusal remains readable even when its Activity row was already recorded. */
  readonly refused?: string;
  readonly memory: AutoMoveMemory;
  readonly action?: WardenAction;
  readonly moved: boolean;
  /** The owner's Yes was taken and waits for the ferret's background jobs to end: nothing was moved, and nothing is refused. */
  readonly waiting?: true;
  /** A working ferret had begun its next step when its pane was about to go: nothing was touched, its next break is tried. */
  readonly breakPassed?: true;
}
