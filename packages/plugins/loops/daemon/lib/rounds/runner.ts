/**
 * THE ROUND RUNNER (E10): one make task, round after round, as a daemon program. A round is
 *
 *   building  a fresh builder (round 1) or fixer (after) works and ends
 *   reviewing the head is checkpointed (the spec's commands run), the reviewers are started and speak
 *   judging   the dampener, the breaker and the judge read a SNAPSHOT of the head and say pass, another round or stop
 *   closed
 *
 * EVERY STEP IS A ROW, so a restart picks up where it was: the round's `state`, its roles and its checkpoint live in the round
 * store, the task's run in `round_runs`. A tick reads rows, does ONE step per run and writes the new row; every start is
 * idempotent on its request id (`round:<task>:<n>:<role>`), so a crash between "started it" and "wrote it down" replays into the
 * same ferret and never a second. Nothing here reads a clock or a global: `now` and every outside fact arrive through `RunnerDeps`.
 *
 * WHO MAY WRITE. Every write of a round names the run's GENERATION (its start count) and the round's REV (its write count) as it
 * read them, and the store lands it only while that run is still active and the row is still at that rev (`RoundGuard`): a stop,
 * a restart or a later step fences a step that was still awaiting something, so a late result is dropped and a closed round never
 * reopens. The same two numbers are in every request id, so a head visited twice (A, B, A) or a run restarted after it tripped
 * is a NEW write, never a replay of the old one, and in every wake's send id, so the lead is told once PER checkpoint.
 *
 * WHAT IT NEVER DOES: arm auto-merge (a pass tells the LEAD, who may merge only with the owner's session grant, Part M), merge,
 * rule on a finding, or move a task but through the Board's port. A fact it cannot read means DO NOT JUDGE this round: an
 * unreadable head is never "unchanged", an unreadable check is never "green"; it waits and says what it waits on. The verify
 * queue, quick-fix and the owner's four-choice Inbox item are E11's; until then a code-reading finding is a note (the lead is told
 * how many), and a trip ends the run and tells the lead.
 */
import { err, type Result } from '@ferretry/std';
import {
  type Finding,
  type MakeSpecChecks,
  ROUND_TIMES,
  type RoundRunConfig,
  type RoundRunRow,
  evaluateBreaker,
  readMakeSpec,
} from '../../../contract/index.ts';
import type { RoundPatch, RoundRecord, RoundStore } from '../round-store.ts';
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
import { type Checkpoint, CheckpointSchema, KEEP_SAID, type Said, localChecks, runCheckpoint } from './checkpoint.ts';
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

/** How many times a line the lead's inbox refused is sent again before the board note alone stands. */
const MAX_SEND_TRIES = 6;

/** A round with the checkpoint of the head under review: what a reviewing or judging step works on. */
interface Visit {
  readonly round: RoundRecord;
  readonly checkpoint: Checkpoint;
}

export class RoundRunner {
  constructor(private readonly deps: RunnerDeps) {}

  /** One pass over every active run. A run that fails is warned about and left for the next tick; the others still move. */
  async tick(): Promise<void> {
    for (const run of await this.deps.runs.active()) {
      try {
        await this.step(run);
      } catch (error) {
        this.deps.warn('a round step failed', { task: run.task, error: String(error) });
      }
    }
  }

  // ── one step of one run ───────────────────────────────────────────────────────────────────────────────────────────────

  async step(run: RoundRunRow): Promise<void> {
    const { board, ferrets, rounds } = this.deps;
    const facts = await board.facts(run.task);
    if (facts === undefined) return await this.end(run, 'stopped', `${run.task} is gone from the board`);
    if (!(await ferrets.leadExists(run.lead)))
      return await this.end(run, 'stopped', `the lead ${run.lead} no longer exists`, facts);
    if (facts.stage !== undefined && BUILT_STAGES.includes(facts.stage))
      return await this.end(run, 'passed', `${run.task} is already ${facts.stage}`, facts);
    if (facts.stage !== 'work')
      return await this.end(run, 'stopped', `${run.task} is ${facts.stage ?? 'not on the Work model'}`, facts);
    if (facts.deadlineMs !== undefined && this.deps.nowMs() >= facts.deadlineMs)
      return await this.end(
        run,
        'tripped',
        'the deadline has passed',
        facts,
        'The deadline has passed: rounds stop here.',
      );
    if (!facts.specApproved)
      return await this.end(run, 'stopped', 'the spec has no approval (it was changed or its approval voided)', facts);
    const spec = this.specOf(facts);
    if (!spec.ok)
      return await this.end(run, 'stopped', `the spec can no longer be read: ${problemsLine(spec.error)}`, facts);

    const round = await rounds.latestRound(run.task);
    if (round === undefined) return await this.open(run, 1);
    switch (round.state) {
      case 'building':
        return await this.building(run, round, facts);
      case 'reviewing':
        return await this.reviewing(run, round, facts, spec.value);
      case 'judging':
        return await this.judging(run, round, facts, spec.value);
      case 'closed':
        return await this.afterClosed(run, round, facts);
    }
  }

  private specOf(facts: TaskFacts): Result<MakeSpecChecks, readonly string[]> {
    if (facts.specMarkdown === undefined) return err(['the task has no spec']);
    return readMakeSpec(facts.specMarkdown);
  }

  // ── writes: the guard and the request ids ────────────────────────────────────────────────────────────────────────────

  /**
   * One guarded write of a round row. Answers the row as it now stands, or `undefined` when the write was refused (the run was
   * stopped or restarted, or the row moved on since this step read it): the step stops there and does nothing more.
   */
  private async write(
    run: RoundRunRow,
    round: RoundRecord,
    kind: string,
    patch: RoundPatch,
  ): Promise<RoundRecord | undefined> {
    const landed = await this.deps.rounds.updateRound(
      `round-${kind}:${run.task}:${String(run.generation)}:${String(round.n)}:${String(round.rev)}`,
      run.task,
      round.n,
      patch,
      { generation: run.generation, rev: round.rev },
    );
    return landed ? { ...round, ...patch, rev: round.rev + 1 } : undefined;
  }

  /** Whether this run is still the task's active run: asked just before a step tells anyone anything. */
  private async stillMine(run: RoundRunRow): Promise<boolean> {
    const now = await this.deps.runs.get(run.task);
    return now?.state === 'active' && now.generation === run.generation;
  }

  /** A send id that is unique to the run, the round and the checkpoint it is about: the same lead is told again after a push. */
  private sendId(run: RoundRunRow, n: number, what: string): string {
    return `round:${run.task}:g${String(run.generation)}:${String(n)}:${what}`;
  }

  // ── opening a round and starting its roles ──────────────────────────────────────────────────────────────────────────────

  private async open(run: RoundRunRow, n: number): Promise<void> {
    await this.deps.rounds.openRound(
      `round-open:${run.task}:${String(run.generation)}:${String(n)}`,
      { task: run.task, n, startedAt: this.deps.nowMs() },
      { generation: run.generation },
    );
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

  private async startRole(
    run: RoundRunRow,
    n: number,
    role: 'builder' | 'fixer' | 'reviewer',
    slot: string,
    runtime: string,
    prompt: string,
  ): Promise<boolean> {
    const refusal = await this.mayStart(run);
    if (refusal !== undefined) return false;
    const requestId = `round:${run.task}:${String(n)}:${slot}`;
    const started = await this.deps.ferrets.start({
      requestId,
      lead: run.lead,
      folder: run.config.folder,
      runtime,
      title: `${role} · ${run.task} round ${String(n)}`,
      prompt,
    });
    if (!started.ok) {
      this.deps.warn('a round role could not start', { task: run.task, n, role, reason: started.error });
      await this.deps.board.note(
        run.task,
        run.lead,
        `Round ${String(n)}: the ${role} could not start: ${started.error}`,
      );
      return false;
    }
    const recorded = await this.deps.rounds.addRole(
      `role:${requestId}:${String(run.generation)}`,
      {
        task: run.task,
        round: n,
        ferret: started.value.ferret,
        role,
        lead: run.lead,
        startedAt: this.deps.nowMs(),
      },
      { generation: run.generation },
    );
    // The run ended while the ferret was starting: nothing records it, so nothing else would ever stop it.
    if (!recorded) await this.deps.ferrets.stop(started.value.ferret, `rounds ended before the ${role} was recorded`);
    return recorded;
  }

  private roleMs(run: RoundRunRow, ms: number): number {
    return Math.min(ms, this.deps.limits.roleMs(run.project));
  }

  // ── building ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async building(run: RoundRunRow, round: RoundRecord, facts: TaskFacts): Promise<void> {
    const { rounds, ferrets } = this.deps;
    const roles = await rounds.roles(run.task, round.n);
    const worker = roles.find(role => role.role === 'builder' || role.role === 'fixer');
    if (worker === undefined) return await this.startWorker(run, round, facts);
    if ((await ferrets.standing(worker.ferret)) === 'live') {
      if (this.deps.nowMs() - worker.startedAt <= this.roleMs(run, ROUND_TIMES.buildMs)) return;
      await ferrets.stop(worker.ferret, `round ${String(round.n)} ran past its time`);
      return await this.missed(run, round, `the ${worker.role} did not finish in time`);
    }
    // The worker has ended: read the head, and the round only goes on when it moved from the head the worker STARTED from.
    const head = await this.deps.git.head(run.lead, run.config.folder);
    if (!head.ok) return await this.missed(run, round, `the head could not be read: ${head.error}`);
    if (round.headSha === null || head.value === round.headSha)
      return await this.missed(
        run,
        round,
        `the ${worker.role} left no new commit (the head is still ${head.value.slice(0, 10)})`,
      );
    const spec = this.specOf(facts);
    if (!spec.ok) return;
    const checkpoint = await this.checkpoint(run, spec.value, head.value, 1);
    await this.write(run, round, 'head', { headSha: head.value, checkpoint, state: 'reviewing' });
  }

  /** Whether any earlier round got as far as a checkpoint: the first one that did makes every later worker a fixer. */
  private async reachedReview(task: string, before: number): Promise<boolean> {
    for (let n = before - 1; n >= 1; n -= 1)
      if ((await this.deps.rounds.round(task, n))?.checkpoint != null) return true;
    return false;
  }

  private async startWorker(run: RoundRunRow, round: RoundRecord, facts: TaskFacts): Promise<void> {
    // The head the worker starts from is written down BEFORE it starts: it is what "a new commit" is measured against.
    const head = await this.deps.git.head(run.lead, run.config.folder);
    if (!head.ok) {
      this.deps.warn('a worker was not started: the head could not be read', { task: run.task, error: head.error });
      return;
    }
    const based = round.headSha === head.value ? round : await this.write(run, round, 'base', { headSha: head.value });
    if (based === undefined) return;
    const { runtimes } = run.config;
    if (!(await this.reachedReview(run.task, round.n))) {
      await this.startRole(run, round.n, 'builder', 'builder', runtimes.builder, builderPrompt(run.task, round.n));
      return;
    }
    const needs = await this.openNeedsBefore(run, round.n, facts);
    await this.startRole(
      run,
      round.n,
      'fixer',
      'fixer',
      runtimes.fixer ?? runtimes.builder,
      fixerPrompt(run.task, round.n, needs),
    );
  }

  /** The open needs the earlier rounds left, as the dampener leaves them: what a fresh fixer is handed. */
  private async openNeedsBefore(run: RoundRunRow, n: number, facts: TaskFacts): Promise<readonly Finding[]> {
    const performance = performanceOf(facts);
    const earlier = await this.findingsOf(run.task, n - 1);
    const dampened = dampenRounds(
      earlier,
      await this.deps.rounds.rulings(run.task),
      performance.ok ? performance.value?.ranked : undefined,
    );
    return dampened.at(-1)?.needs ?? [];
  }

  /**
   * What each round's judgement is made of: its findings ON ITS OWN HEAD (the one it was judged on). A finding raised on an older
   * head of the round stays in the store for the history and is not counted: it is about a commit that is gone, and the
   * reviewers of the new head are handed it to re-check.
   */
  private async findingsOf(task: string, upTo: number): Promise<readonly RoundFindings[]> {
    const out: RoundFindings[] = [];
    for (let n = 1; n <= upTo; n += 1) {
      const round = await this.deps.rounds.round(task, n);
      if (round === undefined) continue;
      const findings = round.headSha === null ? [] : await this.deps.rounds.findings(task, n, round.headSha);
      out.push({ n, findings, missed: round.missed });
    }
    return out;
  }

  // ── the checkpoint on a head ────────────────────────────────────────────────────────────────────────────────────────────

  /** Runs the spec's commands on `head` (the step has already refused a spec with no approval) and notes the open issues the reviewers are handed. */
  private async checkpoint(run: RoundRunRow, spec: MakeSpecChecks, head: string, visit: number): Promise<Checkpoint> {
    const issues = await this.deps.rounds.issues(run.task);
    const ran = await runCheckpoint({
      checks: spec.checks,
      lead: run.lead,
      folder: run.config.folder,
      head,
      commands: this.deps.commands,
      nowMs: this.deps.nowMs(),
      visit,
      commandMs: this.roleMs(run, ROUND_TIMES.commandMs),
    });
    return { ...ran, openIssues: issues.map(issue => issue.id) };
  }

  /**
   * The head moved under a round that is reviewing or judging (a push voids every verdict): checkpoint the new head as the round's
   * next VISIT and tell the reviewers, with what was raised on the old commit to re-check. The round is `reviewing` again.
   */
  private async moveHead(run: RoundRunRow, visit: Visit, spec: MakeSpecChecks, head: string): Promise<void> {
    const { round } = visit;
    const moved = await this.checkpoint(run, spec, head, visit.checkpoint.visit + 1);
    const landed = await this.write(run, round, 'moved', { headSha: head, checkpoint: moved, state: 'reviewing' });
    if (landed === undefined) return;
    const current = new Set((await this.deps.rounds.findings(run.task, round.n, head)).map(finding => finding.id));
    const carried = (await this.deps.rounds.findings(run.task, round.n)).filter(finding => !current.has(finding.id));
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if (role.role === 'reviewer' && (await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.wake.send(
          role.ferret,
          this.sendId(run, round.n, `moved:v${String(moved.visit)}`),
          headMovedLine(run.task, head, carried),
        );
  }

  // ── reviewing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async reviewing(run: RoundRunRow, round: RoundRecord, facts: TaskFacts, spec: MakeSpecChecks): Promise<void> {
    const { rounds, ferrets } = this.deps;
    const parsed = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!parsed.success || head === null) return await this.missed(run, round, 'the round has no readable checkpoint');
    const delivered = await this.deliver(run, { round, checkpoint: parsed.data });
    if (delivered === undefined) return;
    const { checkpoint } = delivered;
    // From here on the row is the one deliver wrote (its rev), not the one this step started from.
    const current = delivered.round;
    // A push while they read voids their verdicts: re-checkpoint the new head and tell the reviewers, before anything else. A head
    // nobody can read is NOT an unchanged one: nothing goes on until it can be read, and the lead is told once.
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (!now.ok) return await this.headUnreadable(run, delivered, now.error);
    if (now.value !== head) return await this.moveHead(run, delivered, spec, now.value);
    const plan = reviewPlanOf(facts);
    if (!plan.ok) return await this.end(run, 'stopped', plan.error, facts);
    const roles = (await rounds.roles(run.task, round.n)).filter(role => role.role === 'reviewer');
    if (roles.length < plan.value.reviewers) {
      const slot = roles.length;
      const runtime = run.config.runtimes.reviewers[slot];
      if (runtime === undefined) return await this.end(run, 'stopped', 'a reviewer has no runtime to run on', facts);
      const prompt = reviewerPrompt({
        task: run.task,
        n: round.n,
        head,
        lenses: lensesFor(plan.value.lenses, slot, plan.value.reviewers),
        reviewers: plan.value.reviewers,
        performance: plan.value.performance,
        openIssues: checkpoint.openIssues,
      });
      await this.startRole(run, round.n, 'reviewer', `reviewer-${String(slot)}`, runtime, prompt);
      return;
    }
    const verdicts = await rounds.verdicts(run.task, round.n);
    const given = (ferret: string): boolean => verdicts.some(v => v.reviewer === ferret && v.sha === head);
    const silent: string[] = [];
    for (const role of roles) {
      if (given(role.ferret)) continue;
      if ((await ferrets.standing(role.ferret)) !== 'live') silent.push(role.ferret);
    }
    if (silent.length > 0)
      return await this.missed(run, current, `a reviewer ended without a verdict on the head (${silent.join(', ')})`);
    if (roles.every(role => given(role.ferret))) {
      await this.write(run, current, 'judging', { state: 'judging' });
      return;
    }
    if (this.deps.nowMs() - checkpoint.at > this.roleMs(run, ROUND_TIMES.reviewMs)) {
      for (const role of roles)
        if (!given(role.ferret)) await ferrets.stop(role.ferret, `round ${String(round.n)} ran past its time`);
      return await this.missed(run, current, 'a reviewer did not send a verdict in time');
    }
  }

  // ── judging ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async judging(run: RoundRunRow, round: RoundRecord, facts: TaskFacts, spec: MakeSpecChecks): Promise<void> {
    const { rounds } = this.deps;
    const parsed = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!parsed.success || head === null) return await this.missed(run, round, 'the round has no readable checkpoint');
    let visit: Visit | undefined = await this.deliver(run, { round, checkpoint: parsed.data });
    if (visit === undefined) return;
    // The head must still be the one the verdicts are about, and it must be READABLE: a head nobody can read is not an unchanged
    // one. A push since voids the verdicts: the round is reviewing again, on a fresh checkpoint of the new head.
    const before = await this.deps.git.head(run.lead, run.config.folder);
    if (!before.ok) return await this.headUnreadable(run, visit, before.error);
    if (before.value !== head) return await this.moveHead(run, visit, spec, before.value);

    const read = await this.readChecks(run, spec, head, visit.checkpoint);
    if (read.kind === 'wait') return await this.waiting(run, visit, read.why);
    const unsettled = unsettledChecks(read, head);
    if (unsettled.length > 0) {
      if (this.deps.nowMs() - visit.checkpoint.at < ROUND_TIMES.checksGraceMs) return;
      return await this.waiting(
        run,
        visit,
        `${unsettled.join(', ')} still ${unsettled.length === 1 ? 'has' : 'have'} no result on ${head.slice(0, 10)}. A check GitHub skipped on this head reads pending: if that is why, name a check that always runs in the spec's \`Built check\``,
      );
    }
    for (const note of read.notes) {
      visit = await this.say(run, visit, note);
      if (visit === undefined) return;
    }

    const performance = performanceOf(facts);
    const plan = reviewPlanOf(facts);
    if (!plan.ok || !performance.ok)
      return await this.end(run, 'stopped', plan.ok ? 'the performance spec is not usable' : plan.error, facts);
    const judgement = judgeRound({
      head,
      spec,
      checks: read,
      rounds: await this.findingsOf(run.task, round.n),
      rulings: await rounds.rulings(run.task),
      rankedParams: performance.value?.ranked,
      expectedReviewers: (await rounds.roles(run.task, round.n))
        .filter(role => role.role === 'reviewer')
        .map(role => role.ferret),
      verdicts: await rounds.verdicts(run.task, round.n),
      deadlineMs: facts.deadlineMs,
      nowMs: this.deps.nowMs(),
    });
    // The head read BEFORE the checks must be the head AFTER them: otherwise a push landed while they were read and what was
    // judged is about a commit that is gone. Wait a tick (the next one reads the head first and says what it finds).
    const after = await this.deps.git.head(run.lead, run.config.folder);
    if (!after.ok || after.value !== head) return;
    const unverified = (judgement.round?.verify ?? []).length;
    const outcome = judgement.outcome;
    const now = visit.round;
    if (outcome.outcome === 'pass') return await this.passed(run, now, facts, head, unverified);
    if (outcome.outcome === 'stop') {
      const reasons = [...new Set(outcome.reason.reasons)].join(', ');
      return await this.tripped(run, now, `${outcome.reason.message} (${reasons})`, outcome.reason.choices);
    }
    // Another round: the next row first, THEN this one closes, so a crash between them leaves a judging round nobody reads.
    await this.open(run, round.n + 1);
    await this.write(run, now, 'close', { state: 'closed', endedAt: this.deps.nowMs() });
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
  private async waiting(run: RoundRunRow, visit: Visit, why: string): Promise<void> {
    const said = await this.say(run, visit, `Round ${String(visit.round.n)} is waiting: ${why}`);
    if (said !== undefined) this.deps.warn('a round is waiting', { task: run.task, n: visit.round.n, why });
  }

  /** A head nobody can read: nothing is judged (or counted) on it, and the lead is told once per checkpoint. */
  private async headUnreadable(run: RoundRunRow, visit: Visit, error: string): Promise<void> {
    this.deps.warn('the head could not be read', { task: run.task, n: visit.round.n, error });
    await this.say(
      run,
      visit,
      `Round ${String(visit.round.n)} waits: the head of the work folder cannot be read, so nothing is judged on a head nobody can confirm.`,
    );
  }

  /**
   * Writes a line on the task and to the lead, once per checkpoint: the checkpoint remembers what was said, by an id of its own
   * that only grows. Answers the visit as it now stands, or `undefined` when a write was refused (the run is over or moved on).
   */
  private async say(run: RoundRunRow, visit: Visit, line: string): Promise<Visit | undefined> {
    const { checkpoint } = visit;
    if (checkpoint.said.some(said => said.line === line)) return visit;
    const next: Checkpoint = {
      ...checkpoint,
      said: [...checkpoint.said, { id: checkpoint.nextSaid, line, noted: false, sent: false, tries: 0 }].slice(
        -KEEP_SAID,
      ),
      nextSaid: checkpoint.nextSaid + 1,
    };
    const landed = await this.write(run, visit.round, 'said', { checkpoint: next });
    if (landed === undefined) return undefined;
    return await this.deliver(run, { round: landed, checkpoint: next });
  }

  /**
   * Gets every said line to the task and the lead. A line whose wake was refused stays `sent: false` and goes again, under the
   * SAME id (so a send that did land is not doubled), a few times; it is never recorded as delivered because it was tried.
   */
  private async deliver(run: RoundRunRow, visit: Visit): Promise<Visit | undefined> {
    const { checkpoint } = visit;
    const due = (said: Said): boolean => !(said.noted && said.sent) && said.tries < MAX_SEND_TRIES;
    if (!checkpoint.said.some(due)) return visit;
    const said: Said[] = [];
    for (const entry of checkpoint.said) {
      let next = entry;
      if (due(entry)) {
        if (!entry.noted) {
          await this.deps.board.note(run.task, run.lead, entry.line);
          next = { ...next, noted: true };
        }
        if (!entry.sent) {
          const sent = await this.deps.wake.send(
            run.lead,
            this.sendId(run, visit.round.n, `v${String(checkpoint.visit)}:said:${String(entry.id)}`),
            `${run.task}: ${entry.line}`,
          );
          next = sent ? { ...next, sent: true } : { ...next, tries: entry.tries + 1 };
        }
      }
      said.push(next);
    }
    const updated: Checkpoint = { ...checkpoint, said };
    const landed = await this.write(run, visit.round, 'sent', { checkpoint: updated });
    return landed === undefined ? undefined : { round: landed, checkpoint: updated };
  }

  // ── how a round ends ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async passed(
    run: RoundRunRow,
    round: RoundRecord,
    facts: TaskFacts,
    head: string,
    unverified: number,
  ): Promise<void> {
    if (!(await this.stillMine(run))) return;
    const moved = await this.deps.board.built(run.task, head);
    const where = facts.prUrl === undefined ? 'It has no pull request linked.' : `Pull request: ${facts.prUrl}.`;
    const board = moved.moved
      ? `${run.task} is moved to built.`
      : `${run.task} was NOT moved to built (${moved.reason}): move it yourself.`;
    const verify =
      unverified === 0
        ? ''
        : ` ${String(unverified)} finding(s) were code reading only; nobody has verified them, so they are notes: read them with \`fy round show ${run.task}\`.`;
    const message = `Rounds passed on ${head} (round ${String(round.n)}). ${board} ${where} Auto-merge is not armed. Merge only if the owner granted you merge for this session, and only this exact commit (\`gh pr merge --squash --match-head-commit ${head}\`); otherwise tell the owner it is ready.${verify}`;
    await this.deps.board.note(run.task, run.lead, message);
    await this.deps.wake.send(run.lead, this.sendId(run, round.n, 'pass'), `${run.task}: ${message}`);
    if (!(await this.deps.runs.end(run.task, run.generation, 'passed', `passed on ${head}`, this.deps.nowMs()))) return;
    await this.closeEnded(run, round.n);
  }

  private async tripped(run: RoundRunRow, round: RoundRecord, text: string, choices: readonly string[]): Promise<void> {
    if (!(await this.stillMine(run))) return;
    const message = `Rounds stopped after round ${String(round.n)}: ${text}. Ask the owner which: ${choices.join(' | ')}.`;
    await this.deps.board.note(run.task, run.lead, message);
    await this.deps.wake.send(run.lead, this.sendId(run, round.n, 'trip'), `${run.task}: ${message}`);
    if (!(await this.deps.runs.end(run.task, run.generation, 'tripped', text, this.deps.nowMs()))) return;
    // A round the breaker found already closed (a missed one) stays as it is.
    if (round.state !== 'closed') await this.closeEnded(run, round.n);
  }

  /** A round in which a role never came back. It costs no round against the cap, but two of them trip the breaker. */
  private async missed(run: RoundRunRow, round: RoundRecord, why: string): Promise<void> {
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, `round ${String(round.n)} was missed`);
    const landed = await this.write(run, round, 'missed', {
      state: 'closed',
      missed: true,
      endedAt: this.deps.nowMs(),
    });
    if (landed === undefined) return;
    await this.deps.board.note(run.task, run.lead, `Round ${String(round.n)} was missed: ${why}.`);
  }

  /** A closed round on an active run: the next one opens, unless missed rounds (or the cap) have tripped the breaker. */
  private async afterClosed(run: RoundRunRow, round: RoundRecord, facts: TaskFacts): Promise<void> {
    if (round.missed) {
      const all = await this.findingsOf(run.task, round.n);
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
          run,
          round,
          `${trip.message} (${[...new Set(trip.reasons)].join(', ')})`,
          trip.choices,
        );
    }
    await this.open(run, round.n + 1);
  }

  // ── ending a run ────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async end(
    run: RoundRunRow,
    state: 'passed' | 'stopped' | 'tripped',
    reason: string,
    facts?: TaskFacts,
    tell?: string,
  ): Promise<void> {
    const before = await this.deps.rounds.latestRoundMeta(run.task);
    if (before !== undefined && before.state !== 'closed')
      for (const role of await this.deps.rounds.roles(run.task, before.n))
        if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
          await this.deps.ferrets.stop(role.ferret, `rounds ended: ${reason}`);
    // The run ends FIRST: from here every write of a step that was still awaiting something is refused, so the round read next
    // is the last one anybody will write to.
    if (!(await this.deps.runs.end(run.task, run.generation, state, reason, this.deps.nowMs()))) return;
    const round = await this.deps.rounds.latestRoundMeta(run.task);
    if (round !== undefined && round.state !== 'closed') await this.closeEnded(run, round.n);
    if (facts !== undefined) await this.deps.board.note(run.task, run.lead, `Rounds ended (${state}): ${reason}.`);
    if (tell !== undefined)
      await this.deps.wake.send(
        run.lead,
        `round:${run.task}:g${String(run.generation)}:end:${state}`,
        `${run.task}: ${tell}`,
      );
  }

  /** Closes round `n` of a run that has just ended: no guard (the run is over, which is what the guard would check), and nothing else is left to write it. */
  private async closeEnded(run: RoundRunRow, n: number): Promise<void> {
    await this.deps.rounds.updateRound(`round-end:${run.task}:${String(run.generation)}:${String(n)}`, run.task, n, {
      state: 'closed',
      endedAt: this.deps.nowMs(),
    });
  }

  /** The lead's own stop (`fy round stop`): every live role is asked to stop and the run ends `stopped`. */
  async stopRun(run: RoundRunRow, reason: string): Promise<void> {
    await this.end(run, 'stopped', reason, await this.deps.board.facts(run.task));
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
