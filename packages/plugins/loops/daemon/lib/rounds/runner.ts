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
 * START INTENT. What a role starts with, and the head its work starts FROM, are written together before the launch. A replay
 * launches the saved intent and never re-reads the head.
 *
 * WHAT IT NEVER DOES: arm auto-merge (a pass tells the LEAD, who may merge only with the owner's session grant, Part M), merge,
 * rule on a finding, or move a task but through the Board's port. A fact it cannot read means DO NOT JUDGE this round: an
 * unreadable head is never "unchanged", an unreadable check is never "green"; it waits and says what it waits on. The verify
 * queue, quick-fix and the owner's four-choice Inbox item are E11's; until then a code-reading finding is a note (the lead is told
 * how many), and a trip ends the run and tells the lead.
 */
import { createHash } from 'node:crypto';
import { err, ok, type Result } from '@ferretry/std';
import {
  type Finding,
  type MakeSpecChecks,
  ROUND_TIMES,
  type RoundRunConfig,
  type ReviewPlan,
  type RoundRunRow,
  classify,
  evaluateBreaker,
  readMakeSpec,
} from '../../../contract/index.ts';
import type { RoleRecord, RoundMeta, RoundPatch, RoundRecord, RoundStore } from '../round-store.ts';
import {
  type ChecksVerdict,
  type RoundFindings,
  dampenRounds,
  gatherChecks,
  judgeRound,
  lensesFor,
  performanceOf,
  reviewPlanOf,
  unsettledChecks,
} from './assess.ts';
import { type Checkpoint, CheckpointSchema, localChecks, runCheckpoint } from './checkpoint.ts';
import type { Epoch, Ledger, OutboxEntry, PendingEntry, StartIntent } from './ledger.ts';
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
import { builderPrompt, fixerPrompt, headMovedLine, reviewerPrompt } from './prompts.ts';
import type { RunStore } from './run-store.ts';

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
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

const BUILT_STAGES = ['built', 'proven', 'done'];

/** What to say about a spec that cannot be read, once, to the lead. */
const problemsLine = (problems: readonly string[]): string => problems.join('; ');

/** How long a line the lead's inbox keeps refusing is tried before it is given up (the board note alone stands). */
const OUTBOX_GIVE_UP_MS = 24 * 60 * 60_000;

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

/** The seat a reviewer fills. */
const seatOf = (slot: number): string => `reviewer-${String(slot)}`;

export class RoundRunner {
  constructor(private readonly deps: RunnerDeps) {}

  /** One pass over every active run, then the outbox. A run that fails is warned about and left for the next tick; the others still move. */
  async tick(): Promise<void> {
    for (const run of await this.deps.runs.active()) {
      try {
        await this.step(run);
      } catch (error) {
        this.deps.warn('a round step failed', { task: run.task, error: String(error) });
      }
    }
    await this.deliverOutbox();
  }

  // ── one step of one run ───────────────────────────────────────────────────────────────────────────────────────────────

  async step(run: RoundRunRow): Promise<void> {
    const { board, ferrets, rounds } = this.deps;
    const facts = await board.facts(run.task);
    if (facts === undefined) return await this.end(run, 'stopped', `${run.task} is gone from the board`);
    if (!(await ferrets.leadExists(run.lead)))
      return await this.end(run, 'stopped', `the lead ${run.lead} no longer exists`);
    if (facts.stage !== undefined && BUILT_STAGES.includes(facts.stage))
      return await this.end(run, 'passed', `${run.task} is already ${facts.stage}`);
    if (facts.stage !== 'work')
      return await this.end(run, 'stopped', `${run.task} is ${facts.stage ?? 'not on the Work model'}`);
    if (facts.deadlineMs !== undefined && this.deps.nowMs() >= facts.deadlineMs)
      return await this.end(run, 'tripped', 'the deadline has passed', 'The deadline has passed: rounds stop here.');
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
  ): Promise<RoundRecord | undefined> {
    const landed = await this.deps.ledger.step(epochOf(step), kind, patch, this.deps.nowMs(), outbox);
    return landed ? { ...step.round, ...patch, rev: step.round.rev + 1 } : undefined;
  }

  // ── telling: the outbox ───────────────────────────────────────────────────────────────────────────────────────────────

  /** A line about a visit of a round that is still open, once per key: the lead's note and inbox. Never about a head that is gone. */
  private async tell(step: Step, visit: number, kind: string, text: string): Promise<void> {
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
  private async stale(entry: PendingEntry): Promise<string | undefined> {
    if (this.deps.nowMs() - entry.createdAt > OUTBOX_GIVE_UP_MS) return 'it was not delivered within a day';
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
    const gone =
      entry.recipient === entry.lead
        ? !(await this.deps.ferrets.leadExists(entry.recipient))
        : (await this.deps.ferrets.standing(entry.recipient)) !== 'live';
    return gone ? `${entry.recipient} is gone` : undefined;
  }

  private async deliver(entry: PendingEntry): Promise<void> {
    const { ledger, board, wake } = this.deps;
    const why = await this.stale(entry);
    if (why !== undefined) return await ledger.progress(entry, { voided: why });
    const { message } = entry;
    let text = message.type === 'text' ? message.text : '';
    let current = entry;
    if (message.type === 'pass') {
      // The board moves first, once; what it answered is kept so a retry tells the same words.
      let built = entry.built;
      if (built === null) {
        const facts = await board.facts(entry.task);
        const unchanged = facts?.specApproved === true && facts.specDigest === message.spec;
        const moved = unchanged
          ? await board.built(entry.task, message.sha, message.spec)
          : { moved: false as const, reason: 'the approved spec changed after the rounds passed' };
        built = JSON.stringify(moved);
        await ledger.progress(entry, { built });
        current = { ...entry, built };
      }
      text = this.passText(entry, JSON.parse(built) as { moved: boolean; reason?: string }, message);
    }
    if ((message.type === 'pass' || message.note) && !entry.noted) {
      await board.note(entry.task, entry.lead, text);
      await ledger.progress(current, { noted: true });
    }
    if ((message.type === 'pass' || message.wake) && !entry.sent) {
      const sent = await wake.send(entry.recipient, this.sendId(entry), `${entry.task}: ${text}`);
      if (!sent) return await ledger.progress(current, { tried: true });
      await ledger.progress(current, { sent: true });
    }
    await ledger.progress(current, { done: true });
  }

  private passText(
    entry: PendingEntry,
    moved: { readonly moved: boolean; readonly reason?: string },
    message: Extract<PendingEntry['message'], { type: 'pass' }>,
  ): string {
    const where = message.pr === null ? 'It has no pull request linked.' : `Pull request: ${message.pr}.`;
    const board = moved.moved
      ? `${entry.task} is moved to built.`
      : `${entry.task} was NOT moved to built (${moved.reason ?? 'the Board said no'}): move it yourself.`;
    const verify =
      message.unverified === 0
        ? ''
        : ` ${String(message.unverified)} finding(s) were code reading only; nobody has verified them, so they are notes: read them with \`fy round show ${entry.task}\`.`;
    return `Rounds passed on ${message.sha} (round ${String(entry.round)}). ${board} ${where} Auto-merge is not armed. Merge only if the owner granted you merge for this session, and only this exact commit (\`gh pr merge --squash --match-head-commit ${message.sha}\`); otherwise tell the owner it is ready.${verify}`;
  }

  // ── opening a round and starting its roles ──────────────────────────────────────────────────────────────────────────────

  private async open(run: RoundRunRow, n: number, digest: string): Promise<void> {
    await this.deps.ledger.open(run, n, this.deps.nowMs(), digest);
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
  private async mayStart(run: RoundRunRow): Promise<string | undefined> {
    const gate = await this.deps.limits.gate(run.project);
    if (!gate.open) return gate.reason;
    const ceiling = this.deps.limits.ceiling(run.project);
    const live = await this.liveRoles();
    if (live.length >= ceiling.machine) return 'the machine is at its limit of live loop ferrets';
    if (live.filter(role => role.project === run.project).length >= ceiling.project)
      return `project ${run.project} is at its limit of live loop ferrets`;
    return undefined;
  }

  /**
   * Launches a SAVED intent: the gate and the ceilings answer first, then the guard, then the start (idempotent on the intent's
   * request id), then the role is recorded. The ferret a refused record leaves behind is stopped.
   */
  private async launch(step: Step, intent: StartIntent): Promise<void> {
    const { run } = step;
    const refusal = await this.mayStart(run);
    if (refusal !== undefined)
      return await this.tell(
        step,
        step.round.visit,
        `capacity:${intent.slot}:v${String(intent.visit)}`,
        `Round ${String(step.round.n)}: the ${intent.role} waits to start: ${refusal}.`,
      );
    // After the gate answered, never before: a stop that landed while it was pending launches nothing.
    if (!(await this.holds(epochOf(step)))) return;
    const started = await this.deps.ferrets.start({
      requestId: intent.requestId,
      lead: run.lead,
      folder: run.config.folder,
      runtime: intent.runtime,
      title: intent.title,
      prompt: intent.prompt,
    });
    if (!started.ok) {
      this.deps.warn('a round role could not start', {
        task: run.task,
        n: step.round.n,
        role: intent.role,
        reason: started.error,
      });
      return await this.tell(
        step,
        step.round.visit,
        `refused:${intent.slot}:v${String(intent.visit)}`,
        `Round ${String(step.round.n)}: the ${intent.role} could not start: ${started.error}`,
      );
    }
    const recorded = await this.deps.ledger.launched(intent, started.value.ferret, run.lead, this.deps.nowMs());
    // The run ended while the ferret was starting: nothing records it, so nothing else would ever stop it.
    if (!recorded)
      await this.deps.ferrets.stop(started.value.ferret, `rounds ended before the ${intent.role} was recorded`);
  }

  /** Saves a start intent (with its baseline) and launches it; an intent already saved for the seat is launched as it was saved. */
  private async startRole(
    step: Step,
    seat: { readonly slot: string; readonly visit: number; readonly role: StartIntent['role'] },
    make: () => Promise<
      | { readonly requestId: string; readonly runtime: string; readonly prompt: string; readonly baseSha: string }
      | undefined
    >,
  ): Promise<void> {
    const { run, round } = step;
    const saved = (await this.deps.ledger.starts(run.task, round.n)).find(
      each => each.slot === seat.slot && each.visit === seat.visit,
    );
    if (saved !== undefined) return await this.launch(step, saved);
    const made = await make();
    if (made === undefined) return;
    const intent = {
      slot: seat.slot,
      visit: seat.visit,
      role: seat.role,
      requestId: made.requestId,
      runtime: made.runtime,
      title: `${seat.role} · ${run.task} round ${String(round.n)}`,
      prompt: made.prompt,
      baseSha: made.baseSha,
    };
    if (!(await this.deps.ledger.intend(epochOf(step), intent, this.deps.nowMs()))) return;
    await this.launch(step, { ...intent, task: run.task, round: round.n, generation: run.generation, ferret: null });
  }

  private roleMs(run: RoundRunRow, ms: number): number {
    return Math.min(ms, this.deps.limits.roleMs(run.project));
  }

  // ── building ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async building(step: Step): Promise<void> {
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

  private async startWorker(step: Step): Promise<void> {
    const { run, round, facts } = step;
    const reviewed = await this.reachedReview(run, round.n);
    const { runtimes } = run.config;
    await this.startRole(step, { slot: 'worker', visit: 1, role: reviewed ? 'fixer' : 'builder' }, async () => {
      // The head the worker starts from is written down WITH the intent, before it starts: it is what "a new commit" is measured against.
      const head = await this.deps.git.head(run.lead, run.config.folder);
      if (!head.ok) {
        this.deps.warn('a worker was not started: the head could not be read', { task: run.task, error: head.error });
        return undefined;
      }
      const needs = reviewed ? await this.openNeedsBefore(run, round.n, facts) : [];
      return {
        requestId: `round:${run.task}:${String(round.n)}:${reviewed ? 'fixer' : 'builder'}`,
        runtime: reviewed ? (runtimes.fixer ?? runtimes.builder) : runtimes.builder,
        prompt: reviewed ? fixerPrompt(run.task, round.n, needs) : builderPrompt(run.task, round.n),
        baseSha: head.value,
      };
    });
  }

  /** The open needs the earlier rounds left, as the dampener leaves them: what a fresh fixer is handed. */
  private async openNeedsBefore(run: RoundRunRow, n: number, facts: TaskFacts): Promise<readonly Finding[]> {
    const performance = performanceOf(facts);
    const earlier = await this.findingsOf(run, n - 1);
    const dampened = dampenRounds(
      earlier,
      await this.deps.rounds.rulings(run.task),
      performance.ok ? performance.value?.ranked : undefined,
    );
    return dampened.at(-1)?.needs ?? [];
  }

  /**
   * What each round's judgement is made of: the findings of THIS RUN'S rounds (never another generation's) on each round's own
   * head (the one it was judged on). A finding raised on an older head of the round stays in the store for the history and is
   * not counted: it is about a commit that is gone, and the reviewers of the new head are handed it to re-check.
   */
  private async findingsOf(run: RoundRunRow, upTo: number): Promise<readonly RoundFindings[]> {
    const out: RoundFindings[] = [];
    for (const round of (await this.deps.rounds.roundsOf(run.task, run.generation)).filter(each => each.n <= upTo)) {
      const findings = round.headSha === null ? [] : await this.deps.rounds.findings(run.task, round.n, round.headSha);
      out.push({ n: round.n, findings, missed: round.missed });
    }
    return out;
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
      nowMs: this.deps.nowMs(),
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
  private async moveHead(step: Step, visit: number, head: string): Promise<void> {
    const { run, round } = step;
    const moved = await this.checkpoint(step, head, visit + 1);
    if (moved === undefined) return;
    const carried = await this.olderFindings(run, round.n, head);
    const wakes: OutboxEntry[] = [];
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if (role.role === 'reviewer' && (await this.deps.ferrets.standing(role.ferret)) === 'live')
        wakes.push({
          round: round.n,
          visit: moved.visit,
          kind: `moved:${role.ferret}`,
          terminal: false,
          recipient: role.ferret,
          message: { type: 'text', text: headMovedLine(run.task, head, carried), note: false, wake: true },
        });
    await this.write(
      step,
      'moved',
      { headSha: head, visit: moved.visit, checkpoint: moved, state: 'reviewing' },
      wakes,
    );
  }

  /** What the round's OLDER heads raised (everything not on `head`): what a reviewer of this head is handed to re-check. */
  private async olderFindings(run: RoundRunRow, n: number, head: string): Promise<readonly Finding[]> {
    const current = new Set((await this.deps.rounds.findings(run.task, n, head)).map(finding => finding.id));
    return (await this.deps.rounds.findings(run.task, n)).filter(finding => !current.has(finding.id));
  }

  /**
   * The needs raised on an older head of this round that nobody has re-checked on `head`. A need is addressed when a finding on the
   * head names its issue (the dampener counts it there) or a reviewer was TOLD of it for this visit (a fresh seat's prompt, a live
   * one's wake) and has spoken on the head: until then it is open, whatever the verdicts say. A ruled issue is the ruling's to hold.
   * Returns the needs and the reviewers who were not told.
   */
  private async carriedNeeds(
    run: RoundRunRow,
    round: number,
    head: string,
    visit: number,
  ): Promise<{ readonly needs: readonly Finding[]; readonly untold: ReadonlySet<string> }> {
    const { rounds, ledger } = this.deps;
    const onHead = new Set((await rounds.findings(run.task, round, head)).map(finding => finding.issue));
    const ruled = new Set((await rounds.rulings(run.task)).map(ruling => ruling.finding.issue));
    const seen = new Set<string>();
    const needs = (await this.olderFindings(run, round, head)).filter(finding => {
      if (classify(finding) !== 'need' || onHead.has(finding.issue) || ruled.has(finding.issue)) return false;
      if (seen.has(finding.issue)) return false;
      seen.add(finding.issue);
      return true;
    });
    if (needs.length === 0) return { needs, untold: new Set() };
    const woken = new Set(await ledger.woken(run.task, run.generation, round, visit));
    const seats = new Map<string, RoleRecord>();
    for (const role of (await rounds.roles(run.task, round)).filter(each => each.role === 'reviewer'))
      seats.set(role.slot ?? '', role);
    const untold = new Set(
      [...seats.values()].filter(role => (role.visit ?? 1) < visit && !woken.has(role.ferret)).map(role => role.ferret),
    );
    return { needs, untold };
  }

  // ── reviewing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async reviewing(step: Step): Promise<void> {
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
    if (now.value !== head) return await this.moveHead(step, checkpoint.visit, now.value);
    const plan = reviewPlanOf(facts);
    if (!plan.ok) return await this.end(run, 'stopped', plan.error);

    const roles = (await rounds.roles(run.task, round.n)).filter(role => role.role === 'reviewer');
    const verdicts = await rounds.verdicts(run.task, round.n);
    const given = (ferret: string): boolean => verdicts.some(each => each.reviewer === ferret && each.sha === head);
    const spoke = (ferret: string): boolean => verdicts.some(each => each.reviewer === ferret);
    const needStart: number[] = [];
    let waiting = false;
    // Every seat is judged on what its OWN reviewer did: a started reviewer's timeout runs from its own start, and nothing a
    // seat that cannot start yet (a full slot) does or does not do hides it.
    for (let slot = 0; slot < plan.value.reviewers; slot += 1) {
      const current = roles.filter(role => role.slot === seatOf(slot)).at(-1);
      if (current === undefined) {
        needStart.push(slot);
        continue;
      }
      if (given(current.ferret)) continue;
      if ((await ferrets.standing(current.ferret)) === 'live') {
        // A reviewer's time on a visit after the first runs from the LATER of its own start and the moment it was woken for
        // this visit (the checkpoint's): a push near the end of its time gives it a full limit to read the new head. Never from
        // the seat's admission.
        const since = checkpoint.visit === 1 ? current.startedAt : Math.max(current.startedAt, checkpoint.at);
        if (this.deps.nowMs() - since > this.roleMs(run, ROUND_TIMES.reviewMs)) {
          for (const role of roles)
            if (!given(role.ferret)) await ferrets.stop(role.ferret, `round ${String(round.n)} ran past its time`);
          return await this.missed(step, 'a reviewer did not send a verdict in time');
        }
        waiting = true;
        continue;
      }
      // It ended without a verdict on the head. A reviewer that spoke on an EARLIER head of the round (a push voided it, then it
      // finished) is replaced by a fresh one for this head; one that never spoke, or had this visit and said nothing, is silent.
      if (spoke(current.ferret) && (current.visit ?? 1) < checkpoint.visit) needStart.push(slot);
      else return await this.missed(step, `a reviewer ended without a verdict on the head (${current.ferret})`);
    }
    const first = needStart[0];
    if (first !== undefined) return await this.startReviewer(step, plan.value, checkpoint, first, head);
    if (waiting) return;
    await this.write(step, 'judging', { state: 'judging' });
  }

  private async startReviewer(
    step: Step,
    plan: ReviewPlan,
    checkpoint: Checkpoint,
    slot: number,
    head: string,
  ): Promise<void> {
    const { run, round } = step;
    const runtime = run.config.runtimes.reviewers[slot];
    if (runtime === undefined) return await this.end(run, 'stopped', 'a reviewer has no runtime to run on');
    const suffix = checkpoint.visit === 1 ? '' : `:v${String(checkpoint.visit)}`;
    await this.startRole(step, { slot: seatOf(slot), visit: checkpoint.visit, role: 'reviewer' }, async () => ({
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
        carried: await this.olderFindings(run, round.n, head),
      }),
    }));
  }

  // ── judging ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async judging(step: Step): Promise<void> {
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
    if (before.value !== head) return await this.moveHead(step, checkpoint.visit, before.value);

    const read = await this.readChecks(run, spec, head, checkpoint);
    if (read.kind === 'wait') return await this.waiting(step, checkpoint.visit, read.why);
    const unsettled = unsettledChecks(read, head);
    if (unsettled.length > 0) {
      if (this.deps.nowMs() - checkpoint.at < ROUND_TIMES.checksGraceMs) return;
      return await this.waiting(
        step,
        checkpoint.visit,
        `${unsettled.join(', ')} still ${unsettled.length === 1 ? 'has' : 'have'} no result on ${head.slice(0, 10)}. A check GitHub skipped on this head reads pending: if that is why, name a check that always runs in the spec's \`Built check\``,
      );
    }
    for (const note of read.notes) await this.tell(step, checkpoint.visit, `note:${shortKey(note)}`, note);

    const performance = performanceOf(facts);
    const plan = reviewPlanOf(facts);
    if (!plan.ok || !performance.ok)
      return await this.end(run, 'stopped', plan.ok ? 'the performance spec is not usable' : plan.error);
    const judgement = judgeRound({
      head,
      spec,
      checks: read,
      rounds: await this.findingsOf(run, round.n),
      rulings: await rounds.rulings(run.task),
      rankedParams: performance.value?.ranked,
      carried: await this.openCarried(run, round.n, head, checkpoint.visit),
      expectedReviewers: await this.currentReviewers(run, round.n),
      verdicts: await rounds.verdicts(run.task, round.n),
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
    });
    // The head read BEFORE the checks must be the head AFTER them: otherwise a push landed while they were read and what was
    // judged is about a commit that is gone. Wait a tick (the next one reads the head first and says what it finds).
    const after = await this.deps.git.head(run.lead, run.config.folder);
    if (!after.ok) return await this.headUnreadable(step, checkpoint.visit, after.error);
    if (after.value !== head) return;
    const unverified = (judgement.round?.verify ?? []).length;
    const { outcome } = judgement;
    if (outcome.outcome === 'pass') return await this.passed(step, checkpoint.visit, head, unverified);
    if (outcome.outcome === 'stop') {
      const reasons = [...new Set(outcome.reason.reasons)].join(', ');
      return await this.tripped(
        step,
        checkpoint.visit,
        `${outcome.reason.message} (${reasons})`,
        outcome.reason.choices,
      );
    }
    // Another round: this one closes and the next opens in ONE transaction, so a crash leaves neither half.
    await this.deps.ledger.advance(epochOf(step), this.deps.nowMs());
  }

  /** The carried needs still open at judging: all of them while any current reviewer was not told to re-check them, none once each was. */
  private async openCarried(run: RoundRunRow, n: number, head: string, visit: number): Promise<readonly Finding[]> {
    const { needs, untold } = await this.carriedNeeds(run, n, head, visit);
    return untold.size === 0 ? [] : needs;
  }

  /** The reviewer each seat has NOW (the latest started in it): the ones whose verdicts the judge waits for. */
  private async currentReviewers(run: RoundRunRow, n: number): Promise<readonly string[]> {
    const roles = (await this.deps.rounds.roles(run.task, n)).filter(role => role.role === 'reviewer');
    const seats = new Map<string, string>();
    for (const role of roles) seats.set(role.slot ?? '', role.ferret);
    return [...seats.values()];
  }

  private async readChecks(
    run: RoundRunRow,
    spec: MakeSpecChecks,
    head: string,
    checkpoint: Checkpoint,
  ): Promise<ChecksVerdict> {
    const { repo, branch } = run.config;
    const local = localChecks(checkpoint);
    if (repo === undefined) return gatherChecks({ spec, head, local, protection: undefined, ci: undefined });
    const protection = branch === undefined ? undefined : await this.deps.ci.required(run.project, repo, branch);
    const ci = await this.deps.ci.checksOn(run.project, repo, head);
    return gatherChecks({ spec, head, local, protection, ci });
  }

  /** Records what the judgement waits on and tells the lead ONCE per distinct reason on this checkpoint. */
  private async waiting(step: Step, visit: number, why: string): Promise<void> {
    await this.tell(step, visit, `wait:${shortKey(why)}`, `Round ${String(step.round.n)} is waiting: ${why}`);
    this.deps.warn('a round is waiting', { task: step.run.task, n: step.round.n, why });
  }

  /** A head nobody can read: nothing is judged (or counted) on it, and the lead is told once per checkpoint. */
  private async headUnreadable(step: Step, visit: number, error: string): Promise<void> {
    this.deps.warn('the head could not be read', { task: step.run.task, n: step.round.n, error });
    await this.tell(
      step,
      visit,
      'head-unreadable',
      `Round ${String(step.round.n)} waits: the head of the work folder cannot be read, so nothing is judged on a head nobody can confirm.`,
    );
  }

  // ── how a round ends ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async passed(step: Step, visit: number, head: string, unverified: number): Promise<void> {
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
          message: { type: 'pass', sha: head, spec: step.digest, unverified, pr: step.facts.prUrl ?? null },
        },
      ],
    );
  }

  private async tripped(step: Step, visit: number, text: string, choices: readonly string[]): Promise<void> {
    const epoch = epochOf(step);
    const message = `Rounds stopped after round ${String(step.round.n)}: ${text}. Ask the owner which: ${choices.join(' | ')}.`;
    if (step.round.state !== 'closed' && !(await this.holds(epoch))) return;
    await this.deps.ledger.decide(
      step.run,
      step.round.state === 'closed' ? undefined : epoch,
      { state: 'tripped', reason: text, at: this.deps.nowMs() },
      [
        {
          round: step.round.n,
          visit,
          kind: 'trip',
          terminal: true,
          recipient: step.run.lead,
          message: { type: 'text', text: message, note: true, wake: true },
        },
      ],
    );
  }

  /** A round in which a role never came back. It costs no round against the cap, but two of them trip the breaker. */
  private async missed(step: Step, why: string): Promise<void> {
    const { run, round } = step;
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, `round ${String(round.n)} was missed`);
    await this.write(step, 'missed', { state: 'closed', missed: true, endedAt: this.deps.nowMs() }, [
      {
        round: round.n,
        visit: round.visit,
        kind: 'missed',
        terminal: true,
        recipient: run.lead,
        message: { type: 'text', text: `Round ${String(round.n)} was missed: ${why}.`, note: true, wake: false },
      },
    ]);
  }

  /** A closed round on an active run: the next one opens, unless missed rounds (or the cap) have tripped the breaker. */
  private async afterClosed(step: Step): Promise<void> {
    const { run, round, facts } = step;
    if (round.missed) {
      const all = await this.findingsOf(run, round.n);
      const performance = performanceOf(facts);
      const judged = dampenRounds(
        all,
        await this.deps.rounds.rulings(run.task),
        performance.ok ? performance.value?.ranked : undefined,
      );
      const trip = evaluateBreaker({
        rounds: judged.map(each => [...each.needs]),
        roundCap: 5,
        missedRounds: all.filter(each => each.missed).length,
        ...(facts.deadlineMs === undefined ? {} : { deadlineMs: facts.deadlineMs }),
        nowMs: this.deps.nowMs(),
      });
      if (trip !== null)
        return await this.tripped(
          step,
          round.visit,
          `${trip.message} (${[...new Set(trip.reasons)].join(', ')})`,
          trip.choices,
        );
    }
    await this.open(run, round.n + 1, step.digest);
  }

  // ── ending a run ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Ends a run by its own decision (a stop, a deadline, a spec that is gone or changed): every live role of the open round is
   * asked to stop, then the run's end, the round's close and the two lines that tell it are ONE transaction.
   */
  private async end(
    run: RoundRunRow,
    state: 'passed' | 'stopped' | 'tripped',
    reason: string,
    tell?: string,
  ): Promise<void> {
    const before = await this.deps.rounds.latestRoundMeta(run.task);
    const open = before !== undefined && before.generation === run.generation && before.state !== 'closed';
    if (open)
      for (const role of await this.deps.rounds.roles(run.task, before.n))
        if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
          await this.deps.ferrets.stop(role.ferret, `rounds ended: ${reason}`);
    const at = (before: RoundMeta | undefined): Pick<OutboxEntry, 'round' | 'visit' | 'terminal' | 'recipient'> => ({
      round: before?.n ?? 0,
      visit: before?.visit ?? 0,
      terminal: true,
      recipient: run.lead,
    });
    const lines: OutboxEntry[] = [
      {
        ...at(before),
        kind: `end:${state}`,
        message: { type: 'text', text: `Rounds ended (${state}): ${reason}.`, note: true, wake: false },
      },
      ...(tell === undefined
        ? []
        : [
            {
              ...at(before),
              kind: `end:${state}:tell`,
              message: { type: 'text' as const, text: tell, note: false, wake: true },
            },
          ]),
    ];
    await this.deps.ledger.decide(run, undefined, { state, reason, at: this.deps.nowMs() }, lines);
  }

  /** The lead's own stop (`fy round stop`): every live role is asked to stop and the run ends `stopped`. */
  async stopRun(run: RoundRunRow, reason: string): Promise<void> {
    await this.end(run, 'stopped', reason);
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
