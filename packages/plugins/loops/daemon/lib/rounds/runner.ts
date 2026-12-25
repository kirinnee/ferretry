/**
 * THE ROUND RUNNER (E10): one make task, round after round, as a daemon program. A round is
 *
 *   building  a fresh builder (round 1) or fixer (after) works and ends
 *   reviewing the head is checkpointed (the spec's commands run on a snapshot of it), the reviewers are started and speak
 *   judging   the dampener, the breaker and the judge read the head and say pass, another round or stop
 *   closed
 *
 * EVERY STEP IS A ROW, so a restart picks up where it was: the round's `state`, its roles, its start intents and its checkpoint
 * live in the stores, the task's run in `round_runs`. A tick reads rows, does ONE step per run and writes the new row. Nothing
 * here reads a clock or a global: `now` and every outside fact arrive through `RunnerDeps`.
 *
 * THE EPOCH FENCE. A step has ONE identity: (run generation, round, rev, approved spec digest), persisted on the rows
 * (`Epoch` in `ledger.ts`). Every EFFECT passes the one guard (`holds`), which re-reads the Board's facts (still approved, still
 * the same spec) and asks the ledger, in one read, whether the run is still active at this generation and the round still open at
 * this rev: a ferret is launched only after it, a checkpoint command is launched only after it, a round is closed only by a write
 * that carries the same identity in its WHERE clause. A stop, a restart, a pushed head or a re-versioned spec therefore fences a
 * step that was awaiting something: its late result lands nothing and tells nobody. Rows carry their generation; a run never reads
 * another generation's rounds. A new spec version STOPS the run (the Work model's supersede): its checkpoint and verdicts are void.
 *
 * DECIDE, THEN TELL. A terminal decision (passed, tripped, stopped, missed, "another round") is ONE transaction with the round's
 * close and the outbox rows that tell it (`Ledger.decide`); the tick delivers the outbox afterwards (the Board's built move, the
 * task note, the wake), each part recorded, retried until it lands. A decision that is not stored tells nobody.
 *
 * VISITS AND THE NEEDS LEDGER. A round has VISITS: every checkpoint of a head (a head that comes back is a new visit). A finding and
 * a verdict store the visit they were recorded on, and a verdict counts for its own visit only: an old READY never counts again,
 * so a woken reviewer must speak. The run's open needs are a LEDGER keyed by finding id (`needsLedger` in `assess.ts`): a need is
 * open from the moment it is recorded until a LATER visit's verdict addresses it, and nothing else closes it (not a head move, a
 * round boundary or a re-staffed seat). The judge reads the ledger; every fixer and every reviewer is handed its open needs in full.
 *
 * START INTENT. What a role starts with, and the head its work starts FROM, are written together before the launch. A replay
 * launches the saved intent and never re-reads the head.
 *
 * VERIFY AND QUICK FIX (E11), both between the reviewers' verdicts and the judge (`verifyStage`, `quickFixStage`): every code-reading
 * finding gets a verifier (a fresh ferret, `verify.ts`) and an unfinished one is a pending review, so nothing is judged while it
 * runs; a quick fixer (`quick-fix.ts`) runs the spec's own tools at most once per round, and the push it leaves moves the head, which
 * voids the verdicts the usual way. A TRIP (`breaker.ts`) moves the task to `stalled` (or `failed` for the deadline) and tells the lead;
 * for a stalled task the owner-items reconcile raises ONE agenda item with the choices offered (three: More rounds, New spec, Drop it; Split is stored, never offered). Both parts are outbox parts, retried until each lands.
 *
 * WHAT IT NEVER DOES: arm auto-merge (a pass tells the LEAD, who may merge only with the owner's topic grant, Part M), merge,
 * rule on a finding, or move a task but through the Board's port. A fact it cannot read means DO NOT JUDGE this round: an
 * unreadable head is never "unchanged", an unreadable check is never "green"; it waits and says what it waits on.
 */
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '@ferretry/std';
import {
  type MakeSpecChecks,
  ROUND_TIMES,
  type RoundRunConfig,
  type ReviewPlan,
  type RoundRunRow,
  type BreakerTrip,
  BREAKER_MESSAGES,
  OWNER_CHOICES,
  DEFAULT_ROUND_CAP,
  evaluateBreaker,
  readMakeSpec,
  smallNotesOf,
  stepBackLine,
} from '../../../contract/index.ts';
import { busyCauseOf, busyToLead, startedToLead, type StuckRun, StepFailing } from './step-failing.ts';
import type { RoleRecord, RoundMeta, RoundPatch, RoundRecord, RoundStore } from '../round-store.ts';
import {
  type ChecksVerdict,
  type NeedsLedger,
  judgeRound,
  lensesFor,
  marksOf,
  performanceOf,
  reviewPlanOf,
  unseenFiles,
  unsettledChecks,
} from './assess.ts';
import { type Checkpoint, CheckpointSchema, runCheckpoint } from './checkpoint.ts';
import { stoppedWhen, tripKey, tripOutcome } from './breaker.ts';
import { HELPERS_LINE } from './ended-leads.ts';
import { forLead, helpersWords, type Placement, passWords, tripWords } from './lead-words.ts';
import { passPull, runPullUrl } from './pull.ts';
import { readPlacement } from './placement.ts';
import { QUICK_FIX_SLOT, quickFixDue, quickFixPrompt, quickFixTools } from './quick-fix.ts';
import { pendingName, verifierPrompt, verifyQueue, verifySlot } from './verify.ts';
import type { Epoch, Ledger, OutboxEntry, PendingEntry, StartIntent, StartSeat, StepOptions } from './ledger.ts';
import type {
  RoundBoard,
  RoundCi,
  RoundCommands,
  RoundFerrets,
  RoundGit,
  RoundLimits,
  RoundWake,
  TaskFacts,
} from './ports.ts';
import { currentVerdicts, currentReviewers, readRoundChecks, readRoundLedger } from './snapshot.ts';
import {
  type DesignRound,
  builderPrompt,
  designReviewerPrompt,
  fixerPrompt,
  headMovedLine,
  reviewerPrompt,
} from './prompts.ts';
import { withOwnerWords } from './owner-words.ts';
import { type DesignDecision, isAnswered, MAX_LAUNCH_FAILURES } from './design-store.ts';
import { firstLaunchId, idOfNextLaunch, launchNumber } from './start-again.ts';
import type { RunFamily } from './run-family.ts';
import type { RunStore } from './run-store.ts';
import type { LoopElsewhere } from '../rebuild/ports.ts';
import { type StepOutcome, type WaitReason, waits } from './step-outcome.ts';

export interface RunnerDeps {
  readonly rounds: RoundStore;
  readonly runs: RunStore;
  readonly ledger: Ledger;
  readonly board: RoundBoard;
  readonly ferrets: RoundFerrets;
  readonly git: RoundGit;
  readonly ci: RoundCi;
  readonly commands: RoundCommands;
  readonly wake: RoundWake;
  readonly limits: RoundLimits;
  readonly elsewhere?: LoopElsewhere | undefined; // the rebuild loop: it steps and stops the runs it owns
  /** Stops what an ended run leaves behind: its roles and everybody started below them (`run-family.ts`). */
  readonly family: Pick<RunFamily, 'look' | 'helpersOf'>;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

const BUILT_STAGES = ['built', 'proven', 'done'];

/** The deadline passing before a round is even judged: the same trip the breaker would give, so the task fails and the owner is asked. */
const DEADLINE_TRIP: BreakerTrip = {
  reason: 'deadline-passed',
  reasons: ['deadline-passed'],
  message: BREAKER_MESSAGES['deadline-passed'],
  choices: [...OWNER_CHOICES],
};

/** What to say about a spec that cannot be read, once, to the lead. */
const problemsLine = (problems: readonly string[]): string => problems.join('; ');

/** How long a line the lead's inbox keeps refusing is tried before it is given up (the board note alone stands). */
const OUTBOX_GIVE_UP_MS = 24 * 60 * 60_000;

/** What `stale` answers when the lead is not known yet (the records are still loading): the entry is neither told nor voided. */
const LEAD_NOT_KNOWN: unique symbol = Symbol('lead-not-known');

/** A short, stable key for a line of words (an outbox kind is a key, not the text). */
const shortKey = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The spec of a task as the runner reads it: its checks, and the digest that names this version of it. */
interface SpecRead {
  readonly spec: MakeSpecChecks;
  readonly digest: string;
}

/** One step's world: the run, the round as the step read it, the facts, the spec and the digest the round was opened under. */
interface Step {
  readonly run: RoundRunRow;
  readonly round: RoundRecord;
  readonly facts: TaskFacts;
  readonly spec: MakeSpecChecks;
  readonly digest: string;
}

const epochOf = (step: Step): Epoch => ({
  task: step.run.task,
  generation: step.run.generation,
  n: step.round.n,
  rev: step.round.rev,
  spec: step.digest,
});

/** The outbox row that tells a trip: the Board's stage move, then the lead (the owner's item is raised by the owner-items reconcile, not here). */
const tripLine = (at: Pick<OutboxEntry, 'round' | 'visit' | 'recipient'>, trip: BreakerTrip): OutboxEntry => {
  const outcome = tripOutcome(trip);
  return {
    ...at,
    kind: 'trip',
    terminal: true,
    message: {
      type: 'trip',
      stage: outcome.stage,
      text: outcome.text,
      reasons: [...outcome.reasons],
      choices: [...trip.choices],
    },
  };
};

/** The seat a reviewer fills. */
const seatOf = (slot: number): string => `reviewer-${String(slot)}`;

/** Read-only gates belong to the runner. The detail may read them but never execute their actions. */
interface GateDeps {
  readonly rounds: Pick<RoundStore, 'roles'>;
  readonly ledger: Pick<Ledger, 'starts'>;
  readonly ferrets: Pick<RoundFerrets, 'standing'>;
  readonly limits: Pick<RoundLimits, 'roleMs'>;
  readonly nowMs: () => number;
}

export const headWaitReason = (live: string | null, checkpoint: string | null): string | undefined =>
  live === null
    ? 'the head of the work folder cannot be read, so nothing is judged on a head nobody can confirm.'
    : live !== checkpoint
      ? 'the head moved: waiting for its next checkpoint'
      : undefined;

export const checksWaitReason = (read: ChecksVerdict, head: string): string | undefined => {
  if (read.kind === 'wait') return read.why;
  const unsettled = unsettledChecks(read, head);
  return unsettled.length === 0
    ? undefined
    : `${unsettled.join(', ')} still ${unsettled.length === 1 ? 'has' : 'have'} no result on ${head.slice(0, 10)}. A check GitHub skipped on this head reads pending: if that is why, name a check that always runs in the spec's \`Built check\``;
};

const pendingVerifiers = (queue: ReturnType<typeof verifyQueue>): readonly string[] => [
  ...queue.pending,
  ...queue.toStart.map(finding => pendingName(verifySlot(finding.id))),
];

export const verificationWaitReason = (queue: ReturnType<typeof verifyQueue>): string | undefined => {
  const pending = pendingVerifiers(queue);
  return pending.length === 0 ? undefined : `verification is not finished: ${pending.join(', ')}`;
};

export const readVerifierGate = async (
  deps: GateDeps,
  run: RoundRunRow,
  round: RoundRecord,
  ledger: NeedsLedger,
  visit: number,
) => {
  const starts = await deps.ledger.starts(run.task, round.n);
  const roles = await deps.rounds.roles(run.task, round.n);
  const live = new Set<string>();
  const expired: string[] = [];
  for (const intent of starts) {
    if (intent.role !== 'verifier' || intent.visit !== visit || intent.ferret === null) continue;
    if ((await deps.ferrets.standing(intent.ferret)) !== 'live') continue;
    const since = roles.find(role => role.ferret === intent.ferret)?.startedAt ?? 0;
    if (deps.nowMs() - since > Math.min(ROUND_TIMES.reviewMs, deps.limits.roleMs(run.project)))
      expired.push(intent.ferret);
    else live.add(intent.ferret);
  }
  return {
    ...verifyQueue(ledger.rounds.at(-1)?.verify ?? [], starts, visit, live),
    unlaunched: starts.filter(intent => intent.role === 'verifier' && intent.visit === visit && intent.ferret === null),
    expired,
  };
};

export const readQuickFixGate = async (
  deps: GateDeps,
  run: RoundRunRow,
  round: RoundRecord,
  facts: TaskFacts,
  checkpoint: Checkpoint,
  ledger: NeedsLedger,
) => {
  const starts = await deps.ledger.starts(run.task, round.n);
  const mine = starts.find(intent => intent.slot === QUICK_FIX_SLOT);
  const why = 'the quick fix is not finished';
  if (mine !== undefined) {
    if (mine.ferret === null) return { kind: 'launch' as const, intent: mine, why };
    if ((await deps.ferrets.standing(mine.ferret)) !== 'live') return { kind: 'done' as const };
    const since =
      (await deps.rounds.roles(run.task, round.n)).find(role => role.ferret === mine.ferret)?.startedAt ?? 0;
    return deps.nowMs() - since <= Math.min(ROUND_TIMES.buildMs, deps.limits.roleMs(run.project))
      ? { kind: 'wait' as const, why }
      : { kind: 'expired' as const, ferret: mine.ferret };
  }
  const tools = quickFixTools(facts.specMarkdown ?? '');
  const notes = ledger.rounds.at(-1)?.notes ?? [];
  return quickFixDue({ tools, checkpoint, notes })
    ? { kind: 'start' as const, tools, why: 'waiting for the quick fix to start' }
    : { kind: 'done' as const };
};

type ReviewGate =
  | { readonly kind: 'ready' }
  | { readonly kind: 'start'; readonly slot: number; readonly why: string }
  | { readonly kind: 'wait'; readonly why: string }
  | { readonly kind: 'missed'; readonly why: string; readonly timedOut: boolean };

export const readReviewerGate = async (
  deps: Pick<GateDeps, 'ferrets' | 'limits' | 'nowMs'>,
  run: RoundRunRow,
  checkpoint: Checkpoint,
  roles: readonly RoleRecord[],
  verdicts: readonly { readonly reviewer: string }[],
  counting: readonly { readonly reviewer: string }[],
  seats: number,
): Promise<ReviewGate> => {
  const given = (ferret: string): boolean => counting.some(each => each.reviewer === ferret);
  const spoke = (ferret: string): boolean => verdicts.some(each => each.reviewer === ferret);
  const needStart: number[] = [];
  let waiting = false;
  for (let slot = 0; slot < seats; slot += 1) {
    const current = roles.filter(role => role.role === 'reviewer' && role.slot === seatOf(slot)).at(-1);
    if (current === undefined) {
      needStart.push(slot);
      continue;
    }
    if (given(current.ferret)) continue;
    if ((await deps.ferrets.standing(current.ferret)) === 'live') {
      const since = checkpoint.visit === 1 ? current.startedAt : Math.max(current.startedAt, checkpoint.at);
      if (deps.nowMs() - since > Math.min(ROUND_TIMES.reviewMs, deps.limits.roleMs(run.project)))
        return { kind: 'missed', why: 'a reviewer did not send a verdict in time', timedOut: true };
      waiting = true;
      continue;
    }
    if (spoke(current.ferret) && (current.visit ?? 1) < checkpoint.visit) needStart.push(slot);
    else
      return {
        kind: 'missed',
        why: `a reviewer ended without a verdict on the head (${current.ferret})`,
        timedOut: false,
      };
  }
  const first = needStart[0];
  if (first !== undefined) return { kind: 'start', slot: first, why: 'waiting for every reviewer seat to start' };
  return waiting ? { kind: 'wait', why: 'waiting for the reviewers to send their verdicts' } : { kind: 'ready' };
};

/** A refusal that waiting never clears is missed after this much OBSERVED time (a harness being updated is "not installed" for a moment). */
const CERTAIN_REFUSAL_MS = 2 * 60_000;

export class RoundRunner {
  /** Starts that waited for room and whose lead was told so, by request id: the lead is told once more when each starts (memory only). */
  readonly #waitedForRoom = new Set<string>();
  /** Observed time of an unbroken SURE refusal, by request id (memory only: a restart begins the count again). */
  readonly #certainSince = new Map<string, { readonly ms: number; readonly at: number }>();
  /** Why the last launch of a seat failed, by the seat's first request id (memory only): the note of a missed round says it. */
  readonly #launchWhy = new Map<string, string>();

  /** The line of a run whose step fails every time: its own file. */
  readonly #failing: StepFailing;

  constructor(private readonly deps: RunnerDeps) {
    this.#failing = new StepFailing({
      nowMs: deps.nowMs,
      setReason: async (run, reason, requestId) => await deps.runs.setReason(run, reason, requestId),
      warn: deps.warn,
    });
  }

  /** The runs that have stood still for 45 minutes, and the tasks whose latest step worked: what the owner's items are made of. */
  stuckRuns(): { readonly stuck: readonly StuckRun[]; readonly recovered: readonly string[] } {
    return { stuck: this.#failing.stuckRuns(), recovered: this.#failing.recovered() };
  }

  /** One pass over every active run, then the outbox, beside a look at the ferrets of the runs that ended. A run that fails is warned about and left for the next tick; the others still move. */
  async tick(): Promise<void> {
    for (const run of await this.deps.runs.active()) {
      const { elsewhere } = this.deps;
      if (elsewhere?.owns(run) === true) continue;
      try {
        await this.#failing.looked(run, await (elsewhere ? this.end(run, 'stopped', elsewhere.gone) : this.step(run)));
      } catch (error) {
        this.deps.warn('a round step failed', { task: run.task, error: String(error) });
        await this.#failing.failed(run);
      }
    }
    // Beside each other: a helper that is slow to stop never makes the lead wait for the news.
    const stops = this.deps.family.look();
    await this.deliverOutbox();
    await stops;
  }

  // ── one step of one run ───────────────────────────────────────────────────────────────────────────────────────────────

  async step(run: RoundRunRow): Promise<StepOutcome> {
    const { board, ferrets, rounds } = this.deps;
    const facts = await board.facts(run.task);
    if (facts === undefined) return await this.end(run, 'stopped', `${run.task} is gone from the board`);
    // Gone only in a complete roster; a lead not known yet (a restart still loading its records) leaves the run exactly as it is.
    const standing = await ferrets.leadStanding(run.lead);
    if (standing === 'unknown') return waits('lead-unknown');
    if (standing === 'gone') return await this.end(run, 'stopped', `the lead ${run.lead} no longer exists`);
    if (facts.stage !== undefined && BUILT_STAGES.includes(facts.stage))
      // Built by somebody else's hand (a lead's move, the watcher): the run is COMPLETED from outside. It is never a judged pass, and a merge proof reads only the judge's.
      return await this.end(
        run,
        'completed',
        `${run.task} was moved to ${facts.stage} outside the rounds (no judged pass)`,
      );
    if (facts.stage !== 'work')
      return await this.end(run, 'stopped', `${run.task} is ${facts.stage ?? 'not on the Work model'}`);
    if (facts.deadlineMs !== undefined && this.deps.nowMs() >= facts.deadlineMs)
      return await this.end(run, 'tripped', BREAKER_MESSAGES['deadline-passed'], DEADLINE_TRIP);
    if (!facts.specApproved)
      return await this.end(run, 'stopped', 'the spec has no approval (it was changed or its approval voided)');
    const read = this.specOf(facts);
    if (!read.ok) return await this.end(run, 'stopped', `the spec can no longer be read: ${problemsLine(read.error)}`);
    const { spec, digest } = read.value;

    const round = await rounds.latestRound(run.task);
    // Another generation's rows are never read: a restart opens the NEXT round number and starts from the folder as it is.
    if (round === undefined || round.generation !== run.generation)
      return await this.open(run, (round?.n ?? 0) + 1, digest);
    // The round was opened under another version of the spec: its checkpoint and verdicts are void.
    if (round.specDigest !== digest)
      return await this.end(
        run,
        'stopped',
        'the approved spec changed after this round opened, so its checkpoint and verdicts are void: start the rounds again on the new spec',
      );
    const step: Step = { run, round, facts, spec, digest };
    switch (round.state) {
      case 'building':
        return await this.building(step);
      case 'reviewing':
        return await this.reviewing(step);
      case 'judging':
        return await this.judging(step);
      case 'designing':
        return await this.designing(step);
      case 'closed':
        return await this.afterClosed(step);
    }
  }

  private specOf(facts: TaskFacts): Result<SpecRead, readonly string[]> {
    if (facts.specMarkdown === undefined || facts.specDigest === undefined) return err(['the task has no spec']);
    const spec = readMakeSpec(facts.specMarkdown);
    return spec.ok ? ok({ spec: spec.value, digest: facts.specDigest }) : spec;
  }

  // ── the guard ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * THE ONE GUARD: whether the identity still holds right now. The Board is asked again (the spec still approved and still this
   * version), then the ledger (the run still active at this generation, the round still open at this rev). Asked immediately
   * before every effect.
   */
  private async holds(epoch: Epoch): Promise<boolean> {
    const facts = await this.deps.board.facts(epoch.task);
    if (facts === undefined || !facts.specApproved || facts.specDigest !== epoch.spec) return false;
    return await this.deps.ledger.holds(epoch);
  }

  /** One guarded write of a round row: answers the row as it now stands, or `undefined` when the identity did not hold. */
  private async write(
    step: Step,
    kind: string,
    patch: RoundPatch,
    outbox: readonly OutboxEntry[] = [],
    opts: StepOptions = {},
  ): Promise<RoundRecord | undefined> {
    const landed = await this.deps.ledger.step(epochOf(step), kind, patch, this.deps.nowMs(), outbox, opts);
    return landed ? { ...step.round, ...patch, rev: step.round.rev + 1 } : undefined;
  }

  // ── telling: the outbox ───────────────────────────────────────────────────────────────────────────────────────────────

  /** A line about a visit of a round that is still open, once per key: the lead's note and inbox. Never about a head that is gone. */
  private async tell(step: Step, visit: number, kind: string, text: string): Promise<StepOutcome> {
    await this.deps.ledger.enqueue(
      step.run,
      {
        round: step.round.n,
        visit,
        kind,
        terminal: false,
        recipient: step.run.lead,
        message: { type: 'text', text, note: true, wake: true },
      },
      this.deps.nowMs(),
    );
    return undefined;
  }

  /** The send id of an outbox row: its key, so a repeat is a no-op at the lead's inbox. */
  private sendId(entry: PendingEntry): string {
    const visit = entry.terminal ? '' : `v${String(entry.visit)}:`;
    return `round:${entry.task}:g${String(entry.generation)}:${String(entry.round)}:${visit}${entry.kind}`;
  }

  /** Delivers what is owed: each part once, each recorded, a refused one tried again next tick. */
  private async deliverOutbox(): Promise<void> {
    for (const entry of await this.deps.ledger.pending()) {
      try {
        await this.deliver(entry);
      } catch (error) {
        this.deps.warn('a round message could not be delivered', {
          task: entry.task,
          kind: entry.kind,
          error: String(error),
        });
      }
    }
  }

  /** Why an entry is no longer worth telling, or `undefined` when it still is. */
  private async stale(entry: PendingEntry): Promise<string | typeof LEAD_NOT_KNOWN | undefined> {
    // Whether the lead is known comes BEFORE the clock: right after a start the records are loading, and an entry must not be struck out then.
    // What is owed to a lead that has ENDED is never struck out by the clock: the lead is told when it runs again (an item says so meanwhile).
    if (this.deps.nowMs() - entry.createdAt > OUTBOX_GIVE_UP_MS) {
      if (entry.recipient === entry.lead && (await this.deps.ferrets.leadStanding(entry.lead)) === 'unknown')
        return LEAD_NOT_KNOWN;
      if (!(await this.leadHasEnded(entry))) return 'it was not delivered within a day';
    }
    // A stored decision is told whatever the run does next. A wait or a wake is about a moment: gone with the moment.
    if (!entry.terminal) {
      if (entry.runState !== 'active' || entry.runGeneration !== entry.generation)
        return 'the run it was about is over';
      const round = await this.deps.rounds.round(entry.task, entry.round);
      if (round === undefined || round.state === 'closed' || round.visit !== entry.visit)
        return 'the head it was about has moved on';
    }
    const { message } = entry;
    if (message.type === 'text' && !message.wake) return undefined;
    // The lead is told while it exists; a reviewer while it lives.
    if (entry.recipient === entry.lead) {
      const standing = await this.deps.ferrets.leadStanding(entry.recipient);
      if (standing === 'unknown') return LEAD_NOT_KNOWN;
      return standing === 'gone' ? `${entry.recipient} is gone` : undefined;
    }
    return (await this.deps.ferrets.standing(entry.recipient)) !== 'live' ? `${entry.recipient} is gone` : undefined;
  }

  /** The lead of this run is there (a record) and not running: it ended, it is not gone. */
  private async leadHasEnded(entry: PendingEntry): Promise<boolean> {
    return (
      entry.recipient === entry.lead &&
      (await this.deps.ferrets.leadStanding(entry.lead)) === 'live' &&
      (await this.deps.ferrets.standing(entry.lead)) !== 'live'
    );
  }

  /**
   * Whether a NEWER run of the task exists NOW. Read fresh right before the Board is asked, never from the entry (its `runGeneration`
   * was read when the pass began, and the rows before it can take minutes): the owner's Go on may have started the next run since,
   * and an older run's trip or pass must then neither move the task (stalled/built under a run that works) nor tell the lead so.
   */
  private async newerRun(entry: PendingEntry): Promise<boolean> {
    const run = await this.deps.runs.get(entry.task);
    return run !== undefined && run.generation > entry.generation;
  }

  /**
   * Why the WORDS of a terminal row are no longer true, read fresh right before they are told (the Board's answer to a trip is kept
   * first, and a lead that has ended leaves the text owed for a day):
   *  1. a newer run exists (any trip, moved or not, and the end text of an older run);
   *  2. for a trip that really STALLED the task (the Board said moved), the Board no longer holds THIS trip's question: the owner
   *     already answered it. A refused stall and a trip that FAILED the task never made a hold, so the check never applies to them
   *     (it would swallow their text); a Board that cannot be read THROWS here and the row stays owed.
   */
  private async wordsGone(entry: PendingEntry, built: string | null): Promise<string | undefined> {
    const { message } = entry;
    const trip = message.type === 'trip' ? message : undefined;
    if (trip === undefined && !(message.type === 'text' && entry.kind.startsWith('end:'))) return undefined;
    if (await this.newerRun(entry)) return 'a newer run was started';
    if (trip?.stage !== 'stalled' || built === null) return undefined;
    if ((JSON.parse(built) as { moved?: boolean }).moved !== true) return undefined;
    const held = await this.deps.board.hold(entry.task);
    if (held === undefined) return undefined;
    return held.hold?.ask === tripKey(entry.task, entry.generation, entry.round)
      ? undefined
      : 'the owner already answered it';
  }

  private async deliver(entry: PendingEntry): Promise<void> {
    const { ledger, board, wake } = this.deps;
    const why = await this.stale(entry);
    // The lead is not known yet (a restart still loading its records): the entry stays owed, untouched, for the next tick.
    if (why === LEAD_NOT_KNOWN) return;
    if (why !== undefined) return await ledger.progress(entry, { voided: why });
    const { message } = entry;
    let text = message.type === 'text' ? message.text : '';
    let current = entry;
    if (message.type === 'pass') {
      // The board moves first, once; what it answered is kept so a retry tells the same words.
      let built = entry.built;
      if (built === null) {
        if (await this.newerRun(entry)) return await ledger.progress(entry, { voided: 'a newer run was started' });
        const facts = await board.facts(entry.task);
        const unchanged = facts?.specApproved === true && facts.specDigest === message.spec;
        const moved = unchanged
          ? await board.built(entry.task, message.sha, message.spec)
          : { moved: false as const, reason: 'the approved spec changed after the rounds passed' };
        built = JSON.stringify(moved);
        await ledger.progress(entry, { built });
        current = { ...entry, built };
      }
      const move = JSON.parse(built) as { moved: boolean; reason?: string };
      // The small notes are counted from the ledger at the moment of telling: the stored message never carries them (an older build refuses a row with a key it does not know).
      const small = async () => smallNotesOf((await readRoundLedger(this.deps.rounds, entry, undefined)).rounds).length;
      const told = await this.deps.elsewhere?.passWords(entry, message.sha, move);
      // Where the work lives is read from git at the moment of telling, and never stored: a stored row carries no key an older build does not know.
      const placed = async () => await readPlacement(this.deps, entry.task, message.sha);
      text = told ?? this.passText(entry, move, message, await small(), await placed());
    }
    if (message.type === 'trip') {
      // The Board moves first, and what it answered is KEPT at once (its own part of the row): a retry then never asks the Board
      // again, so it can neither lose the hold nor put it back after the owner's disposition. The OWNER'S ITEM is not raised here: the
      // owner-items reconcile raises it while the Board's hold stands (the task is the truth, the item its picture), so this row only
      // moves the task and tells the lead. A refusal throws and the row is tried again from where it stopped.
      const key = tripKey(entry.task, entry.generation, entry.round);
      let built = entry.built;
      if (built === null) {
        if (await this.newerRun(entry)) return await ledger.progress(entry, { voided: 'a newer run was started' });
        // The hold the Board writes names this question (the trip's own key): the owner's disposition is the answer to it.
        built = JSON.stringify(await board.stage(entry.task, { stage: message.stage, words: message.text, ask: key }));
        await ledger.progress(entry, { built });
        current = { ...entry, built };
      }
      text = this.tripText(entry, JSON.parse(built) as { moved: boolean; reason?: string }, message);
    }
    const gone = await this.wordsGone(entry, current.built);
    if (gone !== undefined) return await ledger.progress(current, { voided: gone });
    if ((message.type !== 'text' || message.note) && !entry.noted) {
      await board.note(entry.task, entry.lead, text);
      await ledger.progress(current, { noted: true });
    }
    if ((message.type !== 'text' || message.wake) && !entry.sent) {
      const sent = await wake.send(
        entry.recipient,
        this.sendId(entry),
        message.type !== 'text' || message.note ? forLead(entry.task, text) : `${entry.task}: ${text}`,
      );
      if (!sent) return await ledger.progress(current, { tried: true });
      await ledger.progress(current, { sent: true });
    }
    await ledger.progress(current, { done: true });
  }

  private tripText(
    entry: PendingEntry,
    moved: { readonly moved: boolean; readonly reason?: string },
    message: Extract<PendingEntry['message'], { type: 'trip' }>,
  ): string {
    return tripWords({
      task: entry.task,
      when: stoppedWhen(entry.round),
      text: message.text,
      stage: message.stage,
      moved: moved.moved,
      ...(moved.reason === undefined ? {} : { reason: moved.reason }),
    });
  }

  private passText(
    entry: PendingEntry,
    moved: { readonly moved: boolean; readonly reason?: string },
    message: Extract<PendingEntry['message'], { type: 'pass' }>,
    small: number,
    placed: Placement | undefined,
  ): string {
    return passWords({
      task: entry.task,
      sha: message.sha,
      moved: moved.moved,
      ...(moved.reason === undefined ? {} : { reason: moved.reason }),
      pr: message.pr,
      prLinks: message.prLinks ?? 0,
      notes: message.unverified + small,
      placed,
    });
  }

  // ── opening a round and starting its roles ──────────────────────────────────────────────────────────────────────────────

  private async open(run: RoundRunRow, n: number, digest: string): Promise<StepOutcome> {
    await this.deps.ledger.open(run, n, this.deps.nowMs(), digest);
    return undefined;
  }

  /**
   * Every role ferret that is still alive, on the whole machine and in any round of any run (a reviewer left running after its
   * round closed still holds a slot). A role seen not live is marked once and never scanned again.
   */
  private async liveRoles(): Promise<readonly { readonly project: string }[]> {
    const live: { readonly project: string }[] = [];
    for (const role of await this.deps.rounds.unendedRoles()) {
      if ((await this.deps.ferrets.standing(role.ferret)) === 'live') live.push(role);
      else await this.deps.rounds.roleEnded(role.task, role.round, role.ferret, this.deps.nowMs());
    }
    return live;
  }

  /** May one more role start now? A halt, a broken settings file or the machine's and the project's ceiling say no, with a reason. */
  private async mayStart(
    run: RoundRunRow,
  ): Promise<{ readonly reason: WaitReason; readonly sentence: string } | undefined> {
    const gate = await this.deps.limits.gate(run.project);
    if (!gate.open) return { reason: 'gate-shut', sentence: gate.reason };
    const ceiling = this.deps.limits.ceiling(run.project);
    const live = await this.liveRoles();
    if (live.length >= ceiling.machine)
      return { reason: 'machine-full', sentence: 'the machine is at its limit of live loop ferrets' };
    if (live.filter(role => role.project === run.project).length >= ceiling.project)
      return { reason: 'project-full', sentence: `project ${run.project} is at its limit of live loop ferrets` };
    return undefined;
  }

  /**
   * Launches a SAVED intent: the gate and the ceilings answer first, then the guard, then the start (idempotent on the intent's
   * request id), then the role is recorded. The ferret a refused record leaves behind is stopped.
   */
  private async launch(step: Step, intent: StartSeat, written?: string): Promise<StepOutcome> {
    const { run } = step;
    const refusal = await this.mayStart(run);
    if (refusal !== undefined) {
      this.forgetRefusals(intent.requestId); // the seat waits for something else: the count of a refused start begins again
      await this.tell(
        step,
        step.round.visit,
        `capacity:${intent.slot}:v${String(intent.visit)}`,
        `Round ${String(step.round.n)}: the ${intent.role} waits to start: ${refusal.sentence}.`,
      );
      return waits(refusal.reason);
    }
    // After the gate answered, never before: a stop that landed while it was pending launches nothing.
    if (!(await this.holds(epochOf(step)))) return;
    // A design review is about the head it was judged on: the head is read AGAIN immediately before the seat starts (the gate and the
    // preparation were asynchronous). A head that moved, or cannot be read, launches nothing: the next tick voids or waits.
    if (intent.role === 'design-reviewer' && !(await this.headIs(run, intent.baseSha))) return;
    const prompt = written ?? (await this.deps.ledger.promptOf(intent));
    if (prompt === undefined) return;
    const started = await this.deps.ferrets.start({
      requestId: intent.requestId,
      lead: run.lead,
      folder: run.config.folder,
      runtime: intent.runtime,
      title: intent.title,
      prompt,
    });
    if (!started.ok) {
      const refusal = typeof started.error === 'string' ? started.error : started.error.sentence;
      const certain = typeof started.error !== 'string' && 'certain' in started.error;
      const burnt = typeof started.error !== 'string' && 'over' in started.error;
      // The launch's own sentence, said once, at the answer that first heard it was over; a replayed answer says only that it is over.
      const own = typeof started.error !== 'string' && 'launch' in started.error ? started.error.launch : undefined;
      this.deps.warn('a round role could not start', {
        task: run.task,
        n: step.round.n,
        role: intent.role,
        reason: refusal,
      });
      // A REFUSAL is counted apart from a wait for capacity (which said so above and counts nothing): a seat that cannot start
      // reaches the missed-round path after `MAX_LAUNCH_FAILURES` of them, instead of waiting for ever.
      // A computer that has no room now is not a failed launch: it never counts toward a missed round (it is a wait named by its cause,
      // and after 45 minutes the owner gets an item). Busy = wait, never counted, never given up.
      const busy = busyCauseOf(refusal);
      // A failed launch counts ONCE for the design reviewer: when it is first told (a plain answer or an `over` that carries its own sentence);
      // the stock `over` of the next look is the same launch heard again.
      if (intent.role === 'design-reviewer' && busy === undefined && (!burnt || own !== undefined))
        await this.deps.rounds.designs.launchFailed(run);
      // A busy line on the run is true only while the refusals say so.
      if (busy === undefined) await this.#failing.notBusy(run);
      else {
        await this.#failing.busy(run, busy);
        this.#waitedForRoom.add(intent.requestId);
        this.forgetRefusals(intent.requestId);
      }
      // Only an answer that can never change is given up: a SURE refusal after two minutes of observed time (never a count of looks: a look
      // is at most 30 s), a request id that a failed launch used up after three answers. Any other refusal (a login's limit, a computer that
      // is busy, a login being signed in) WAITS without end: it may last for hours, and the rounds go on when it is lifted.
      const now = this.deps.nowMs();
      const seen = this.#certainSince.get(intent.requestId);
      const ms = (seen?.ms ?? 0) + (seen === undefined ? 0 : Math.min(30_000, Math.max(0, now - seen.at)));
      if (busy === undefined && certain) this.#certainSince.set(intent.requestId, { ms, at: now });
      // A launch that FAILED (the program showed no box in time) is tried again under a NEW request id, up to `MAX_LAUNCH_FAILURES` real
      // launches, then the round is missed. ONLY `over` says that nothing of the launch lives (the ferret is recorded stopped, `start_failed`,
      // with no terminal held): any other refusal (busy, a login's limit, a launch whose terminal cannot be checked) behaves as before, so
      // there are never two living builders in one folder. The new id is written and the seat is launched at the NEXT look: one launch per look.
      if (busy === undefined && burnt) {
        const first = firstLaunchId(intent.requestId);
        if (own !== undefined) this.#launchWhy.set(first, own);
        const next = idOfNextLaunch(intent.requestId);
        if (next === undefined) {
          const why = this.#launchWhy.get(first);
          this.#launchWhy.delete(first);
          return await this.missed(
            step,
            `the ${intent.role} could not be started, tried ${String(MAX_LAUNCH_FAILURES)} times${why === undefined ? '' : `: ${why}`}`,
            intent.role === 'design-reviewer',
          );
        }
        // Only the run that holds the seat writes it: a stop, a newer run or a moved visit changes nothing and starts nothing.
        if (!(await this.deps.ledger.startAgain(intent, next))) return;
        this.deps.warn('a round role is started again after a launch that failed', {
          task: run.task,
          n: step.round.n,
          role: intent.role,
          launch: launchNumber(next),
          why: own ?? refusal,
        });
        return waits('start-refused');
      }
      if (busy === undefined && certain && ms >= CERTAIN_REFUSAL_MS) {
        this.forgetRefusals(intent.requestId);
        return await this.missed(
          step,
          `the ${intent.role} could not be started: ${refusal}`,
          intent.role === 'design-reviewer',
        );
      }
      await this.tell(
        step,
        step.round.visit,
        `refused:${intent.slot}:v${String(intent.visit)}${busy === undefined ? '' : `:busy-${busy}`}`,
        busy === undefined
          ? `Round ${String(step.round.n)}: the ${intent.role} could not start: ${refusal}`
          : busyToLead(step.round.n, intent.role, busy),
      );
      return waits('start-refused');
    }
    this.forgetRefusals(intent.requestId);
    if (this.#waitedForRoom.delete(intent.requestId))
      await this.tell(
        step,
        step.round.visit,
        `started:${intent.slot}:v${String(intent.visit)}`,
        startedToLead(step.round.n, intent.role),
      );
    // The design reviewer's ONE time limit is stored with its seat: its answer, its expiry and its miss all read this.
    const deadline =
      intent.role === 'design-reviewer' ? this.deps.nowMs() + this.roleMs(run, ROUND_TIMES.reviewMs) : undefined;
    const recorded = await this.deps.ledger.launched(
      intent,
      started.value.ferret,
      run.lead,
      this.deps.nowMs(),
      deadline,
    );
    // The run ended while the ferret was starting: nothing records it, so nothing else would ever stop it.
    if (!recorded)
      await this.deps.ferrets.stop(started.value.ferret, `rounds ended before the ${intent.role} was recorded`);
  }

  private forgetRefusals(requestId: string): void {
    this.#certainSince.delete(requestId);
  }

  /** Whether the lead's folder is on `head` right now (a head that cannot be read is not). */
  private async headIs(run: RoundRunRow, head: string): Promise<boolean> {
    const now = await this.deps.git.head(run.lead, run.config.folder);
    return now.ok && now.value === head;
  }

  /** Saves a start intent (with its baseline) and launches it; an intent already saved for the seat is launched as it was saved. */
  private async startRole(
    step: Step,
    seat: { readonly slot: string; readonly visit: number; readonly role: StartIntent['role'] },
    make: () => Promise<
      | { readonly requestId: string; readonly runtime: string; readonly prompt: string; readonly baseSha: string }
      | undefined
    >,
  ): Promise<StepOutcome> {
    const { run, round } = step;
    const saved = (await this.deps.ledger.starts(run.task, round.n)).find(
      each => each.slot === seat.slot && each.visit === seat.visit,
    );
    if (saved !== undefined) return await this.launch(step, saved);
    const made = await make();
    if (made === undefined) return;
    const intent = {
      ...seat,
      ...made,
      title: `${seat.role} · ${run.task} round ${String(round.n)}`,
      prompt: withOwnerWords(made.prompt, seat, run.task, await this.deps.board.words(run.task)),
    };
    if (!(await this.deps.ledger.intend(epochOf(step), intent, this.deps.nowMs()))) return;
    const { prompt, ...seated } = intent;
    return await this.launch(
      step,
      { ...seated, task: run.task, round: round.n, generation: run.generation, ferret: null },
      prompt,
    );
  }

  private roleMs(run: RoundRunRow, ms: number): number {
    return Math.min(ms, this.deps.limits.roleMs(run.project));
  }

  // ── building ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async building(step: Step): Promise<StepOutcome> {
    const { run, round } = step;
    const { rounds, ferrets, ledger } = this.deps;
    const roles = await rounds.roles(run.task, round.n);
    const worker = roles.find(role => role.role === 'builder' || role.role === 'fixer');
    if (worker === undefined) return await this.startWorker(step);
    if ((await ferrets.standing(worker.ferret)) === 'live') {
      if (this.deps.nowMs() - worker.startedAt <= this.roleMs(run, ROUND_TIMES.buildMs)) return;
      await ferrets.stop(worker.ferret, `round ${String(round.n)} ran past its time`);
      return await this.missed(step, `the ${worker.role} did not finish in time`);
    }
    // The worker has ended: read the head, and the round only goes on when it moved from the head the worker STARTED from (its
    // saved intent's baseline, never a head read again).
    const intent = (await ledger.starts(run.task, round.n)).find(each => each.ferret === worker.ferret);
    const head = await this.deps.git.head(run.lead, run.config.folder);
    if (!head.ok) return await this.missed(step, `the head could not be read: ${head.error}`);
    if (intent === undefined || head.value === intent.baseSha)
      return await this.missed(
        step,
        `the ${worker.role} left no new commit (the head is still ${head.value.slice(0, 10)})`,
      );
    const checkpoint = await this.checkpoint(step, head.value, 1);
    if (checkpoint === undefined) return;
    await this.write(step, 'head', { headSha: head.value, visit: 1, checkpoint, state: 'reviewing' });
  }

  /** Whether any earlier round of this run got as far as a checkpoint: the first one that did makes every later worker a fixer. */
  private async reachedReview(run: RoundRunRow, before: number): Promise<boolean> {
    return (await this.deps.rounds.roundsOf(run.task, run.generation)).some(
      round => round.n < before && round.headSha !== null,
    );
  }

  private async startWorker(step: Step): Promise<StepOutcome> {
    const { run, round, facts } = step;
    const reviewed = await this.reachedReview(run, round.n);
    const { runtimes } = run.config;
    return await this.startRole(step, { slot: 'worker', visit: 1, role: reviewed ? 'fixer' : 'builder' }, async () => {
      // The head the worker starts from is written down WITH the intent, before it starts: it is what "a new commit" is measured against.
      const head = await this.deps.git.head(run.lead, run.config.folder);
      if (!head.ok) {
        this.deps.warn('a worker was not started: the head could not be read', { task: run.task, error: head.error });
        return undefined;
      }
      const needs = reviewed ? (await this.ledgerOf(run, facts)).open : [];
      return {
        requestId: `round:${run.task}:${String(round.n)}:${reviewed ? 'fixer' : 'builder'}`,
        runtime: reviewed ? (runtimes.fixer ?? runtimes.builder) : runtimes.builder,
        prompt: reviewed
          ? fixerPrompt(run.task, round.n, needs, await this.decisionOf(run))
          : builderPrompt(run.task, round.n),
        baseSha: head.value,
      };
    });
  }

  /** The read-only ledger is shared with the detail; only the runner persists its addressing view. */
  private async ledgerOf(run: RoundRunRow, facts: TaskFacts): Promise<NeedsLedger & { readonly missed: number }> {
    const ledger = await readRoundLedger(this.deps.rounds, run, facts);
    await this.deps.ledger.noteNeeds(run, ledger.view);
    return ledger;
  }

  // ── the checkpoint on a head ────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Runs the spec's commands on a snapshot of `head` (the step has already refused a spec with no approval) and notes the open
   * issues the reviewers are handed. `undefined` says the guard refused a launch: the step ends there.
   */
  private async checkpoint(step: Step, head: string, visit: number): Promise<Checkpoint | undefined> {
    const { run } = step;
    const epoch = epochOf(step);
    const issues = await this.deps.rounds.issues(run.task);
    return await runCheckpoint({
      checks: step.spec.checks,
      lead: run.lead,
      folder: run.config.folder,
      head,
      commands: this.deps.commands,
      nowMs: this.deps.nowMs,
      visit,
      commandMs: this.roleMs(run, ROUND_TIMES.commandMs),
      mayRun: async () => await this.holds(epoch),
      openIssues: issues.map(issue => issue.id),
    });
  }

  /**
   * The head moved under a round that is reviewing or judging (a push voids every verdict): checkpoint the new head as the round's
   * next VISIT and tell the live reviewers, with what was raised on the old commit to re-check. The wakes are stored in the same
   * transaction as the move. The round is `reviewing` again.
   */
  private async moveHead(
    step: Step,
    visit: number,
    head: string,
    voidDesign?: { readonly round: number },
  ): Promise<StepOutcome> {
    const { run, round } = step;
    const moved = await this.checkpoint(step, head, visit + 1);
    if (moved === undefined) return;
    const { open } = await this.ledgerOf(run, step.facts);
    const words = await this.deps.board.words(run.task);
    const text = withOwnerWords(headMovedLine(run.task, head, open), { role: 'reviewer' }, run.task, words);
    const wakes: OutboxEntry[] = [];
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if (role.role === 'reviewer' && (await this.deps.ferrets.standing(role.ferret)) === 'live')
        wakes.push({
          round: round.n,
          visit: moved.visit,
          kind: `moved:${role.ferret}`,
          terminal: false,
          recipient: role.ferret,
          message: { type: 'text', text, note: false, wake: true },
        });
    const landed = await this.write(
      step,
      'moved',
      { headSha: head, visit: moved.visit, checkpoint: moved, state: 'reviewing' },
      wakes,
      voidDesign === undefined ? {} : { voidDesign },
    );
    // A verifier read the commit that is gone: it holds a loop slot for nothing, and the finding is verified afresh on the new visit.
    if (landed !== undefined) await this.stopVerifiers(step, `round ${String(round.n)}: the head moved`);
  }

  // ── reviewing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async reviewing(step: Step): Promise<StepOutcome> {
    const { run, round, facts } = step;
    const { rounds, ferrets } = this.deps;
    const parsed = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!parsed.success || head === null) return await this.missed(step, 'the round has no readable checkpoint');
    const checkpoint = parsed.data;
    // A push while they read voids their verdicts: re-checkpoint the new head and tell the reviewers, before anything else. A head
    // nobody can read is NOT an unchanged one: nothing goes on until it can be read, and the lead is told once.
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (!now.ok) return await this.headUnreadable(step, checkpoint.visit, now.error);
    if (headWaitReason(now.value, head) !== undefined) return await this.moveHead(step, checkpoint.visit, now.value);
    const plan = reviewPlanOf(facts);
    if (!plan.ok) return await this.end(run, 'stopped', plan.error);

    const roles = (await rounds.roles(run.task, round.n)).filter(role => role.role === 'reviewer');
    const verdicts = await rounds.verdicts(run.task, round.n);
    // A verdict counts for the VISIT it was given on: the same commit visited again is a new visit, and an old word is void.
    const counting = currentVerdicts(round, verdicts);
    const gate = await readReviewerGate(this.deps, run, checkpoint, roles, verdicts, counting, plan.value.reviewers);
    if (gate.kind === 'missed') {
      if (gate.timedOut)
        for (const role of roles)
          if (!counting.some(each => each.reviewer === role.ferret))
            await ferrets.stop(role.ferret, `round ${String(round.n)} ran past its time`);
      return await this.missed(step, gate.why);
    }
    if (gate.kind === 'start') return await this.startReviewer(step, plan.value, checkpoint, gate.slot, head);
    if (gate.kind === 'wait') return;
    const verified = await this.verifyStage(step, checkpoint, head);
    if (verified !== 'clear') return verified;
    const quick = await this.quickFixStage(step, checkpoint, head);
    if (quick !== 'clear') return quick;
    await this.write(step, 'judging', { state: 'judging' });
  }

  // ── the verify queue and the quick fix ───────────────────────────────────────────────────────────────────────────────────

  /**
   * The verifiers of this visit: those that are alive and within their time (one past it is asked to stop and counts as done: its
   * finding stays a note), the code-reading findings that have none yet, and the names still pending.
   */
  private async verifiers(
    step: Step,
    visit: number,
  ): Promise<ReturnType<typeof verifyQueue> & { readonly unlaunched: readonly StartSeat[] }> {
    const { run, round, facts } = step;
    const ledger = await this.ledgerOf(run, facts);
    const queue = await readVerifierGate(this.deps, run, round, ledger, visit);
    for (const ferret of queue.expired)
      await this.deps.ferrets.stop(ferret, `round ${String(round.n)}: the verifier ran past its time`);
    return queue;
  }

  /** Asks every live verifier of the round to stop (they are never judged by an old head). */
  private async stopVerifiers(step: Step, why: string): Promise<void> {
    for (const role of await this.deps.rounds.roles(step.run.task, step.round.n))
      if (role.role === 'verifier' && (await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, why);
  }

  /** `'clear'` when no verifier is unfinished and none is still to start; otherwise starts the next (one a tick) and answers the step (a wait names its reason). */
  private async verifyStage(step: Step, checkpoint: Checkpoint, head: string): Promise<StepOutcome | 'clear'> {
    const { run, round } = step;
    const queue = await this.verifiers(step, checkpoint.visit);
    const [stuck] = queue.unlaunched;
    if (stuck !== undefined) return await this.launch(step, stuck);
    const [next] = queue.toStart;
    if (next !== undefined) {
      const suffix = checkpoint.visit === 1 ? '' : `:v${String(checkpoint.visit)}`;
      const { runtimes } = run.config;
      return await this.startRole(
        step,
        { slot: verifySlot(next.id), visit: checkpoint.visit, role: 'verifier' },
        async () => ({
          requestId: `round:${run.task}:${String(round.n)}:verify-${next.id}${suffix}`,
          runtime: runtimes.verifier ?? runtimes.reviewers[0] ?? runtimes.builder,
          baseSha: head,
          prompt: verifierPrompt({ task: run.task, n: round.n, head, finding: next }),
        }),
      );
    }
    return queue.pending.length === 0 ? 'clear' : undefined;
  }

  /** `'clear'` when the quick fix is not due, is done, or ran out of time; otherwise starts it (once a round) or waits for it. */
  private async quickFixStage(step: Step, checkpoint: Checkpoint, head: string): Promise<StepOutcome | 'clear'> {
    const { run, round, facts } = step;
    const ledger = await this.ledgerOf(run, facts);
    const gate = await readQuickFixGate(this.deps, run, round, facts, checkpoint, ledger);
    if (gate.kind === 'done') return 'clear';
    if (gate.kind === 'expired') {
      await this.deps.ferrets.stop(gate.ferret, `round ${String(round.n)}: the quick fixer ran past its time`);
      return 'clear';
    }
    if (gate.kind === 'launch') return await this.launch(step, gate.intent);
    if (gate.kind === 'wait') return undefined;
    const tools = gate.tools;
    const { runtimes } = run.config;
    return await this.startRole(step, { slot: QUICK_FIX_SLOT, visit: checkpoint.visit, role: 'fixer' }, async () => ({
      requestId: `round:${run.task}:${String(round.n)}:quick-fix`,
      runtime: runtimes.fixer ?? runtimes.builder,
      baseSha: head,
      prompt: quickFixPrompt({
        task: run.task,
        n: round.n,
        head,
        tools,
        failed: checkpoint.commands.filter(command => command.status === 'fail').map(command => command.name),
      }),
    }));
  }

  private async startReviewer(
    step: Step,
    plan: ReviewPlan,
    checkpoint: Checkpoint,
    slot: number,
    head: string,
  ): Promise<StepOutcome> {
    const { run, round } = step;
    const runtime = run.config.runtimes.reviewers[slot];
    if (runtime === undefined) return await this.end(run, 'stopped', 'a reviewer has no runtime to run on');
    const decision = await this.decisionOf(run);
    const suffix = checkpoint.visit === 1 ? '' : `:v${String(checkpoint.visit)}`;
    return await this.startRole(step, { slot: seatOf(slot), visit: checkpoint.visit, role: 'reviewer' }, async () => ({
      requestId: `round:${run.task}:${String(round.n)}:${seatOf(slot)}${suffix}`,
      runtime,
      baseSha: head,
      prompt: reviewerPrompt({
        task: run.task,
        n: round.n,
        head,
        lenses: lensesFor(plan.lenses, slot, plan.reviewers),
        reviewers: plan.reviewers,
        performance: plan.performance,
        openIssues: checkpoint.openIssues,
        needs: (await this.ledgerOf(run, step.facts)).open,
        ...(decision === undefined ? {} : { decision }),
      }),
    }));
  }

  // ── judging ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async judging(step: Step): Promise<StepOutcome> {
    const { run, round, facts, spec } = step;
    const { rounds } = this.deps;
    const parsed = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!parsed.success || head === null) return await this.missed(step, 'the round has no readable checkpoint');
    const checkpoint = parsed.data;
    // The head must still be the one the verdicts are about, and it must be READABLE: a head nobody can read is not an unchanged
    // one. A push since voids the verdicts: the round is reviewing again, on a fresh checkpoint of the new head.
    const before = await this.deps.git.head(run.lead, run.config.folder);
    if (!before.ok) return await this.headUnreadable(step, checkpoint.visit, before.error);
    if (headWaitReason(before.value, head) !== undefined)
      return await this.moveHead(step, checkpoint.visit, before.value);

    const read = await this.readChecks(run, spec, head, checkpoint);
    if (read.kind === 'wait') return await this.waiting(step, checkpoint.visit, checksWaitReason(read, head)!);
    const checkWait = checksWaitReason(read, head);
    if (checkWait !== undefined) {
      if (this.deps.nowMs() - checkpoint.at < ROUND_TIMES.checksGraceMs) return;
      return await this.waiting(step, checkpoint.visit, checkWait);
    }
    for (const note of read.notes) await this.tell(step, checkpoint.visit, `note:${shortKey(note)}`, note);

    const performance = performanceOf(facts);
    const plan = reviewPlanOf(facts);
    if (!plan.ok || !performance.ok)
      return await this.end(run, 'stopped', plan.ok ? 'the performance spec is not usable' : plan.error);
    // An unfinished verify is a pending review: nothing is judged while one runs, and the judge is told so all the same. A code-reading
    // finding that has no verifier YET (it landed after the verifiers were counted) is just as pending: the round goes back to
    // reviewing, where the next verifier is started, rather than judging it as a note.
    const queue = await this.verifiers(step, checkpoint.visit);
    const pending = pendingVerifiers(queue);
    if (pending.length > 0) {
      if (queue.toStart.length > 0) await this.write(step, 'verify-due', { state: 'reviewing' });
      return await this.waiting(step, checkpoint.visit, verificationWaitReason(queue)!);
    }
    const ledger = await this.ledgerOf(run, facts);
    // How many CHANGES verdicts came before this one, and what was open at the latest: the step back compares two such snapshots.
    const judgedBefore = await rounds.designs.judgedBefore(run.task, run.generation, round.n);
    const judgement = judgeRound({
      head,
      spec,
      checks: read,
      ledger,
      missedRounds: ledger.missed,
      expectedReviewers: await this.currentReviewers(run, round.n),
      verdicts: currentVerdicts(round, await rounds.verdicts(run.task, round.n)),
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
      pendingReviewers: pending,
      judgedBefore,
      stepBackFired: (await rounds.designs.of(run.task, run.generation)) !== undefined,
    });
    // The head read BEFORE the checks must be the head AFTER them: otherwise a push landed while they were read and what was
    // judged is about a commit that is gone. Wait a tick (the next one reads the head first and says what it finds).
    const after = await this.deps.git.head(run.lead, run.config.folder);
    if (!after.ok) return await this.headUnreadable(step, checkpoint.visit, after.error);
    if (headWaitReason(after.value, head) !== undefined) return;
    const unverified = (judgement.round?.verify ?? []).length;
    const { outcome } = judgement;
    if (outcome.outcome === 'pass') return await this.passed(step, checkpoint.visit, head, unverified);
    if (outcome.outcome === 'stop') return await this.tripped(step, checkpoint.visit, outcome.reason);
    // The 3rd CHANGES verdict in different code paths: a design review instead of the next fix round (the breaker, read first, did not trip).
    // The open-needs snapshot is stored with the move, in the same transaction.
    const judged = marksOf(ledger.open);
    if (outcome.outcome === 'step-back') {
      await this.write(step, 'design', { state: 'designing' }, [], { judged });
      return;
    }
    // Another round: this one closes and the next opens in ONE transaction, so a crash leaves neither half.
    // The judge's decision and its reasons go in the same transaction, so the detail can show them while the next round waits.
    await this.deps.ledger.advance(epochOf(step), this.deps.nowMs(), [], judged, { head, reasons: outcome.reasons });
  }

  /** The reviewer each seat has NOW (the latest started in it): the ones whose verdicts the judge waits for. */
  private async currentReviewers(run: RoundRunRow, n: number): Promise<readonly string[]> {
    return currentReviewers(await this.deps.rounds.roles(run.task, n));
  }

  private async readChecks(
    run: RoundRunRow,
    spec: MakeSpecChecks,
    head: string,
    checkpoint: Checkpoint,
  ): Promise<ChecksVerdict> {
    return await readRoundChecks(this.deps.ci, run, spec, head, checkpoint);
  }

  /** Records what the judgement waits on and tells the lead ONCE per distinct reason on this checkpoint. */
  private async waiting(step: Step, visit: number, why: string): Promise<StepOutcome> {
    await this.tell(step, visit, `wait:${shortKey(why)}`, `Round ${String(step.round.n)} is waiting: ${why}`);
    this.deps.warn('a round is waiting', { task: step.run.task, n: step.round.n, why });
    return undefined;
  }

  /** A head nobody can read: nothing is judged (or counted) on it, and the lead is told once per checkpoint. */
  private async headUnreadable(step: Step, visit: number, error: string): Promise<StepOutcome> {
    this.deps.warn('the head could not be read', { task: step.run.task, n: step.round.n, error });
    await this.tell(
      step,
      visit,
      'head-unreadable',
      `Round ${String(step.round.n)} waits: ${headWaitReason(null, step.round.headSha)}`,
    );
    return undefined;
  }

  // ── the step back: a design review instead of the next fix round ──────────────────────────────────────────────────────────

  /** What this run decided at its step back, once its design reviewer has answered; `undefined` before. */
  private async decisionOf(run: RoundRunRow): Promise<DesignDecision | undefined> {
    const held = await this.deps.rounds.designs.of(run.task, run.generation);
    return isAnswered(held) ? held : undefined;
  }

  /**
   * A round the judge stepped back from. The design review is marked started (the rule never fires twice in a run, even when the
   * review is missed) FOR the head and visit that were judged, ONE fresh design reviewer is started, and when its answer is in the
   * round closes with the decision told on the card and the next opens (its fixer is briefed with the decision). A push after the
   * trigger voids the review (a decision about an old head is dropped and the rule is read again on the new one). A reviewer that
   * ends without an answer, runs past its ONE stored deadline, or cannot be started at all makes this a missed round: the breaker's
   * missed-rounds rule handles it from there.
   */
  private async designing(step: Step): Promise<StepOutcome> {
    const { run, round } = step;
    const { rounds, ferrets, ledger } = this.deps;
    const head = round.headSha;
    if (head === null) return await this.missed(step, 'the round has no head', true);
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (!now.ok) return await this.headUnreadable(step, round.visit, now.error);
    if (headWaitReason(now.value, head) !== undefined) return await this.voidDesign(step, now.value);
    await rounds.designs.start(run, { round: round.n, head, visit: round.visit }, this.deps.nowMs());
    const held = await rounds.designs.of(run.task, run.generation);
    // The saved review must be about THIS head and visit: one that is not is void, and goes in the transition that moves the visit.
    if (held !== undefined && (held.headSha !== head || held.visit !== round.visit))
      return await this.voidDesign(step, now.value);
    if (isAnswered(held)) return await this.steppedBack(step, held);
    // The seat of THIS visit: a seat of an earlier visit (voided by a push) is not the one waited on.
    const seat = (await ledger.starts(run.task, round.n)).find(
      each => each.slot === 'design' && each.visit === round.visit,
    )?.ferret;
    if (seat === null || seat === undefined) {
      if ((held?.launchFailures ?? 0) >= MAX_LAUNCH_FAILURES)
        return await this.missed(step, 'the design reviewer could not be started', true);
      return await this.startDesigner(step);
    }
    if ((await ferrets.standing(seat)) === 'live') {
      if (this.deps.nowMs() <= (held?.deadline ?? Number.POSITIVE_INFINITY)) return;
      await ferrets.stop(seat, `round ${String(round.n)} ran past its time`);
      return await this.missed(step, 'the design reviewer did not answer in time', true);
    }
    // It has ended without an answer (an answer would have been read above; a miss that lost a race to one is not written).
    return await this.missed(step, 'the design reviewer ended without an answer', true);
  }

  /** A push voided the design review: its seat is stopped, the new head is checkpointed and its row (with any decision about the old head) goes in the SAME transaction that moves the visit. */
  private async voidDesign(step: Step, head: string): Promise<StepOutcome> {
    const { run, round } = step;
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if (role.role === 'design-reviewer' && (await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, `round ${String(round.n)}: the head moved`);
    return await this.moveHead(step, round.visit, head, { round: round.n });
  }

  private async startDesigner(step: Step): Promise<StepOutcome> {
    const { run, round, facts } = step;
    const { rounds, ledger } = this.deps;
    const head = round.headSha;
    const runtime = run.config.runtimes.reviewers[0] ?? run.config.runtimes.builder;
    if (head === null) return await this.missed(step, 'the round has no head', true);
    return await this.startRole(step, { slot: 'design', visit: round.visit, role: 'design-reviewer' }, async () => {
      const mine = await rounds.roundsOf(run.task, run.generation);
      const history: DesignRound[] = [];
      for (const each of mine)
        history.push({ n: each.n, findings: each.headSha === null ? [] : await rounds.findings(run.task, each.n) });
      const opened = (await ledger.starts(run.task, mine[0]?.n ?? round.n)).find(intent => intent.slot === 'worker');
      const { marks } = await rounds.designs.judgedBefore(run.task, run.generation, round.n);
      const open = (await this.ledgerOf(run, facts)).open;
      return {
        requestId: `round:${run.task}:${String(round.n)}${round.visit === 1 ? '' : `:v${String(round.visit)}`}:design`,
        runtime,
        baseSha: head,
        prompt: designReviewerPrompt({
          task: run.task,
          n: round.n,
          head,
          base: opened?.baseSha,
          prUrl: runPullUrl(facts.prs, run.config, head),
          rounds: history,
          rulings: await rounds.rulings(run.task),
          newFiles: unseenFiles(marks, open),
        }),
      };
    });
  }

  /** The design reviewer answered: the round closes, the next opens, and the card says what was decided (one outbox row, one transaction). */
  private async steppedBack(step: Step, decision: DesignDecision): Promise<StepOutcome> {
    const { run, round } = step;
    const epoch = epochOf(step);
    if (!(await this.holds(epoch))) return;
    // A push may have landed while the answer was read: the head is read AGAIN immediately before the round advances.
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (!now.ok) return await this.headUnreadable(step, round.visit, now.error);
    if (headWaitReason(now.value, round.headSha) !== undefined) return await this.voidDesign(step, now.value);
    await this.deps.ledger.advance(epoch, this.deps.nowMs(), [
      {
        round: round.n,
        visit: round.visit,
        kind: 'step-back',
        terminal: true,
        recipient: run.lead,
        message: { type: 'text', text: stepBackLine(round.n, decision), note: true, wake: false },
      },
    ]);
    if ((await this.deps.ferrets.standing(decision.ferret)) === 'live')
      await this.deps.ferrets.stop(decision.ferret, `round ${String(round.n)}: the design is decided`);
  }

  // ── how a round ends ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async passed(step: Step, visit: number, head: string, unverified: number): Promise<StepOutcome> {
    const epoch = epochOf(step);
    // The guard, then the ONE transaction: the run's pass, the round's close and the outbox row that tells it (the Board's move
    // included, which is made from the outbox, after the spec is read once more).
    if (!(await this.holds(epoch))) return;
    await this.deps.ledger.decide(
      step.run,
      epoch,
      { state: 'passed', reason: `passed on ${head}`, at: this.deps.nowMs() },
      [
        {
          round: step.round.n,
          visit,
          kind: 'pass',
          terminal: true,
          recipient: step.run.lead,
          message: {
            type: 'pass',
            sha: head,
            spec: step.digest,
            unverified,
            ...passPull(step.facts.prs, step.run.config, head),
          },
        },
        ...(await this.helpersLine(step.run, { round: step.round.n, visit })),
      ],
    );
  }

  /** The breaker tripped: ONE decision that ends the run and owes the Board and the lead (the owner-items reconcile raises the owner's item for a stalled task) (see `tripLine`). */
  private async tripped(step: Step, visit: number, trip: BreakerTrip): Promise<StepOutcome> {
    const epoch = epochOf(step);
    if (step.round.state !== 'closed' && !(await this.holds(epoch))) return;
    await this.deps.ledger.decide(
      step.run,
      step.round.state === 'closed' ? undefined : epoch,
      { state: 'tripped', reason: tripOutcome(trip).text, at: this.deps.nowMs() },
      [
        tripLine({ round: step.round.n, visit, recipient: step.run.lead }, trip),
        ...(await this.helpersLine(step.run, { round: step.round.n, visit })),
      ],
    );
  }

  /**
   * Told ONCE, in the same write as the run's end: a short message to the lead with who stops, and a note on the task with every name and
   * folder. Nobody to stop: no line.
   */
  private async helpersLine(
    run: RoundRunRow,
    at: Pick<OutboxEntry, 'round' | 'visit'>,
  ): Promise<readonly OutboxEntry[]> {
    const helpers = await this.deps.family.helpersOf(run);
    if (helpers.length === 0) return [];
    const named = helpers.map(each => (each.folder === undefined ? each.name : `${each.name} (${each.folder})`));
    const line = { ...at, terminal: true, recipient: run.lead };
    const text = helpersWords(
      run.task,
      helpers.map(each => each.name),
    );
    const all = `The helpers that stopped with the loop, and their folders: ${named.join(', ')}.`;
    return [
      { ...line, kind: HELPERS_LINE, message: { type: 'text', text, note: false, wake: true } },
      { ...line, kind: 'helpers-note', message: { type: 'text', text: all, note: true, wake: false } },
    ];
  }

  /** A round in which a role never came back. It costs no round against the cap, but two of them trip the breaker. */
  private async missed(step: Step, why: string, design = false): Promise<StepOutcome> {
    const { run, round } = step;
    // A DESIGN miss is guarded in its own write transaction: a design answer that landed first wins, and the next tick applies it.
    const opts: StepOptions = design
      ? {
          unless: {
            sql: 'SELECT 1 FROM round_designs WHERE task = ? AND generation = ? AND round = ? AND decision IS NOT NULL',
            params: [run.task, run.generation, round.n],
          },
        }
      : {};
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, `round ${String(round.n)} was missed`);
    await this.write(
      step,
      'missed',
      { state: 'closed', missed: true, endedAt: this.deps.nowMs() },
      [
        {
          round: round.n,
          visit: round.visit,
          kind: 'missed',
          terminal: true,
          recipient: run.lead,
          message: { type: 'text', text: `Round ${String(round.n)} was missed: ${why}.`, note: true, wake: false },
        },
      ],
      opts,
    );
    return undefined;
  }

  /** A closed round on an active run: the next one opens, unless missed rounds (or the cap) have tripped the breaker. */
  private async afterClosed(step: Step): Promise<StepOutcome> {
    const { run, round, facts } = step;
    if (round.missed) {
      const ledger = await this.ledgerOf(run, facts);
      const trip = evaluateBreaker({
        rounds: ledger.rounds.map(each => [...each.needs]),
        roundCap: DEFAULT_ROUND_CAP,
        missedRounds: ledger.missed,
        ...(facts.deadlineMs === undefined ? {} : { deadlineMs: facts.deadlineMs }),
        nowMs: this.deps.nowMs(),
      });
      if (trip !== null) return await this.tripped(step, round.visit, trip);
    }
    await this.open(run, round.n + 1, step.digest);
  }

  // ── ending a run ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Ends a run by its own decision (a stop, a deadline, a spec that is gone or changed): the run's end, the round's close and the
   * lines that tell it are ONE transaction. Its ferrets are stopped AFTER that (`RunFamily.look`): one that cannot be stopped now never
   * holds the end back.
   */
  private async end(
    run: RoundRunRow,
    state: 'completed' | 'stopped' | 'tripped',
    reason: string,
    trip?: BreakerTrip,
  ): Promise<StepOutcome> {
    const before = await this.deps.rounds.latestRoundMeta(run.task);
    const at = (before: RoundMeta | undefined): Pick<OutboxEntry, 'round' | 'visit' | 'terminal' | 'recipient'> => ({
      round: before?.n ?? 0,
      visit: before?.visit ?? 0,
      terminal: true,
      recipient: run.lead,
    });
    const lines: OutboxEntry[] =
      trip === undefined
        ? [
            {
              ...at(before),
              kind: `end:${state}`,
              message: { type: 'text', text: `Rounds ended (${state}): ${reason}.`, note: true, wake: false },
            },
          ]
        : [tripLine(at(before), trip)];
    lines.push(...(await this.helpersLine(run, at(before))));
    await this.deps.ledger.decide(run, undefined, { state, reason, at: this.deps.nowMs() }, lines);
    return undefined;
  }

  /** The lead's own stop (`fy round stop`): the run ends `stopped` and its ferrets are asked to stop now, not at the next tick. */
  async stopRun(run: RoundRunRow, reason: string): Promise<void> {
    if (this.deps.elsewhere?.owns(run) === true) return await this.deps.elsewhere.stop(run, reason);
    await this.end(run, 'stopped', reason);
    await this.deps.family.look();
  }

  /** What `start` may say about whether a config can run (the round-start rules that need no I/O). */
  static configProblems(facts: TaskFacts, config: RoundRunConfig): readonly string[] {
    const problems: string[] = [];
    const spec = facts.specMarkdown === undefined ? err(['the task has no spec']) : readMakeSpec(facts.specMarkdown);
    if (!spec.ok) problems.push(...spec.error);
    const plan = reviewPlanOf(facts);
    if (!plan.ok) problems.push(plan.error);
    else if (config.runtimes.reviewers.length !== plan.value.reviewers)
      problems.push(
        `this task needs ${String(plan.value.reviewers)} reviewer(s) (risk outranks size), and ${String(config.runtimes.reviewers.length)} runtime(s) were named`,
      );
    if (spec.ok && spec.value.checks.some(check => check.kind === 'check') && config.repo === undefined)
      problems.push('the spec names CI checks, so say where they run: --repo <owner/name> and --branch <name>');
    if (!facts.specApproved)
      problems.push('the spec has no approval yet: its check commands are run only for an approved spec');
    return problems;
  }
}
