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
 * WHAT IT NEVER DOES: arm auto-merge (a pass tells the LEAD, who may merge only with the owner's session grant, Part M), merge,
 * rule on a finding, or move a task but through the Board's port. A check it cannot read means DO NOT JUDGE this round: it waits
 * and says what it waits on. The verify queue, quick-fix and the owner's four-choice Inbox item are E11's; until then a code-reading
 * finding is a note (the lead is told how many), and a trip ends the run and tells the lead.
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
import type { RoundRecord, RoundStore } from '../round-store.ts';
import {
  type ChecksVerdict,
  type RoundFindings,
  dampenRounds,
  gatherChecks,
  judgeRound,
  performanceOf,
  reviewPlanOf,
  unsettledChecks,
} from './assess.ts';
import { type Checkpoint, CheckpointSchema, localChecks, runCheckpoint } from './checkpoint.ts';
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

  // ── opening a round and starting its roles ──────────────────────────────────────────────────────────────────────────────

  private async open(run: RoundRunRow, n: number): Promise<void> {
    await this.deps.rounds.openRound(`round-open:${run.task}:${String(n)}`, {
      task: run.task,
      n,
      startedAt: this.deps.nowMs(),
    });
  }

  /** The ferrets of the round's roles that are alive (starting or working), across every active run: what the ceiling counts. */
  private async liveRoleCount(project: string | undefined): Promise<number> {
    let live = 0;
    for (const run of await this.deps.runs.active()) {
      if (project !== undefined && run.project !== project) continue;
      const round = await this.deps.rounds.latestRoundMeta(run.task);
      if (round === undefined) continue;
      for (const role of await this.deps.rounds.roles(run.task, round.n))
        if ((await this.deps.ferrets.standing(role.ferret)) === 'live') live += 1;
    }
    return live;
  }

  /** May one more role start now? A halt, a broken settings file or the machine's and the project's ceiling say no, with a reason. */
  private async mayStart(run: RoundRunRow): Promise<string | undefined> {
    const gate = await this.deps.limits.gate(run.project);
    if (!gate.open) return gate.reason;
    const ceiling = this.deps.limits.ceiling(run.project);
    if ((await this.liveRoleCount(undefined)) >= ceiling.machine)
      return 'the machine is at its limit of live loop ferrets';
    if ((await this.liveRoleCount(run.project)) >= ceiling.project)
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
    await this.deps.rounds.addRole(`role:${requestId}`, {
      task: run.task,
      round: n,
      ferret: started.value.ferret,
      role,
      lead: run.lead,
      startedAt: this.deps.nowMs(),
    });
    return true;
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
    // The worker has ended: read the head, and the round only goes on when the head is NEW.
    const head = await this.deps.git.head(run.lead, run.config.folder);
    if (!head.ok) return await this.missed(run, round, `the head could not be read: ${head.error}`);
    const before = await this.lastHead(run.task, round.n);
    if (before === head.value)
      return await this.missed(
        run,
        round,
        `the ${worker.role} left no new commit (the head is still ${head.value.slice(0, 10)})`,
      );
    const spec = this.specOf(facts);
    if (!spec.ok) return;
    const checkpoint = await this.checkpoint(run, spec.value, head.value);
    await this.deps.rounds.updateRound(`round-head:${run.task}:${String(round.n)}`, run.task, round.n, {
      headSha: head.value,
      checkpoint,
      state: 'reviewing',
    });
  }

  private async lastHead(task: string, before: number): Promise<string | null> {
    for (let n = before - 1; n >= 1; n -= 1) {
      const earlier = await this.deps.rounds.round(task, n);
      if (earlier?.headSha !== null && earlier?.headSha !== undefined) return earlier.headSha;
    }
    return null;
  }

  private async startWorker(run: RoundRunRow, round: RoundRecord, facts: TaskFacts): Promise<void> {
    const first = (await this.lastHead(run.task, round.n)) === null;
    const { runtimes } = run.config;
    if (first) {
      await this.startRole(run, round.n, 'builder', 'builder', runtimes.builder, builderPrompt(run.task, round.n));
      return;
    }
    const spec = this.specOf(facts);
    const needs = spec.ok ? await this.openNeedsBefore(run, round.n, facts) : [];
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

  private async findingsOf(task: string, upTo: number): Promise<readonly RoundFindings[]> {
    const out: RoundFindings[] = [];
    for (let n = 1; n <= upTo; n += 1) {
      const round = await this.deps.rounds.round(task, n);
      if (round === undefined) continue;
      out.push({ n, findings: await this.deps.rounds.findings(task, n), missed: round.missed });
    }
    return out;
  }

  // ── the checkpoint on a head ────────────────────────────────────────────────────────────────────────────────────────────

  /** Runs the spec's commands on `head` (the step has already refused a spec with no approval) and notes the open issues the reviewers are handed. */
  private async checkpoint(run: RoundRunRow, spec: MakeSpecChecks, head: string): Promise<Checkpoint> {
    const issues = await this.deps.rounds.issues(run.task);
    const ran = await runCheckpoint({
      checks: spec.checks,
      lead: run.lead,
      folder: run.config.folder,
      head,
      commands: this.deps.commands,
      nowMs: this.deps.nowMs(),
      commandMs: this.roleMs(run, ROUND_TIMES.commandMs),
    });
    return { ...ran, openIssues: issues.map(issue => issue.id) };
  }

  // ── reviewing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async reviewing(run: RoundRunRow, round: RoundRecord, facts: TaskFacts, spec: MakeSpecChecks): Promise<void> {
    const { rounds, ferrets } = this.deps;
    const checkpoint = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!checkpoint.success || head === null)
      return await this.missed(run, round, 'the round has no readable checkpoint');
    // A push while they read voids their verdicts: re-checkpoint the new head and tell the reviewers, before anything else.
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (now.ok && now.value !== head) {
      const moved = await this.checkpoint(run, spec, now.value);
      await rounds.updateRound(
        `round-moved:${run.task}:${String(round.n)}:${now.value.slice(0, 12)}`,
        run.task,
        round.n,
        {
          headSha: now.value,
          checkpoint: moved,
        },
      );
      for (const role of await rounds.roles(run.task, round.n))
        if (role.role === 'reviewer' && (await ferrets.standing(role.ferret)) === 'live')
          await this.deps.wake.send(
            role.ferret,
            `round:${run.task}:${String(round.n)}:moved:${now.value.slice(0, 12)}`,
            headMovedLine(run.task, now.value),
          );
      return;
    }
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
        lenses: plan.value.lenses,
        performance: plan.value.performance,
        openIssues: checkpoint.data.openIssues,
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
      return await this.missed(run, round, `a reviewer ended without a verdict on the head (${silent.join(', ')})`);
    if (roles.every(role => given(role.ferret))) {
      await rounds.updateRound(`round-judging:${run.task}:${String(round.n)}:${head.slice(0, 12)}`, run.task, round.n, {
        state: 'judging',
      });
      return;
    }
    if (this.deps.nowMs() - checkpoint.data.at > this.roleMs(run, ROUND_TIMES.reviewMs)) {
      for (const role of roles)
        if (!given(role.ferret)) await ferrets.stop(role.ferret, `round ${String(round.n)} ran past its time`);
      return await this.missed(run, round, 'a reviewer did not send a verdict in time');
    }
  }

  // ── judging ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async judging(run: RoundRunRow, round: RoundRecord, facts: TaskFacts, spec: MakeSpecChecks): Promise<void> {
    const { rounds } = this.deps;
    const parsed = CheckpointSchema.safeParse(round.checkpoint);
    const head = round.headSha;
    if (!parsed.success || head === null) return await this.missed(run, round, 'the round has no readable checkpoint');
    let checkpoint = parsed.data;
    // The head must still be the one the verdicts are about. A push since voids them: back to reviewing, which re-checkpoints.
    const now = await this.deps.git.head(run.lead, run.config.folder);
    if (now.ok && now.value !== head) {
      await rounds.updateRound(
        `round-unjudge:${run.task}:${String(round.n)}:${now.value.slice(0, 12)}`,
        run.task,
        round.n,
        {
          state: 'reviewing',
        },
      );
      return;
    }

    const read = await this.readChecks(run, spec, head, checkpoint);
    if (read.kind === 'wait') return await this.waiting(run, round, checkpoint, read.why);
    const unsettled = unsettledChecks(read, head);
    if (unsettled.length > 0) {
      if (this.deps.nowMs() - checkpoint.at < ROUND_TIMES.checksGraceMs) return;
      return await this.waiting(
        run,
        round,
        checkpoint,
        `${unsettled.join(', ')} still ${unsettled.length === 1 ? 'has' : 'have'} no result on ${head.slice(0, 10)}. A check GitHub skipped on this head reads pending: if that is why, name a check that always runs in the spec's \`Built check\``,
      );
    }
    for (const note of read.notes) checkpoint = await this.say(run, round, checkpoint, note);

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
    const unverified = (judgement.round?.verify ?? []).length;
    const outcome = judgement.outcome;
    if (outcome.outcome === 'pass') return await this.passed(run, round, facts, head, unverified);
    if (outcome.outcome === 'stop') {
      const reasons = [...new Set(outcome.reason.reasons)].join(', ');
      return await this.tripped(run, round, `${outcome.reason.message} (${reasons})`, outcome.reason.choices);
    }
    // Another round: the next row first, THEN this one closes, so a crash between them leaves a judging round nobody reads.
    await this.open(run, round.n + 1);
    await rounds.updateRound(`round-close:${run.task}:${String(round.n)}`, run.task, round.n, {
      state: 'closed',
      endedAt: this.deps.nowMs(),
    });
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

  /** Records what the judgement waits on and tells the lead ONCE per distinct reason. A restart does not tell it again. */
  private async waiting(run: RoundRunRow, round: RoundRecord, checkpoint: Checkpoint, why: string): Promise<void> {
    if (checkpoint.waiting === why) return;
    const next = await this.say(
      run,
      round,
      { ...checkpoint, waiting: why },
      `Round ${String(round.n)} is waiting: ${why}`,
    );
    this.deps.warn('a round is waiting', { task: run.task, n: round.n, why: next.waiting });
  }

  /** Writes a line on the task and to the lead, once per round and head: the checkpoint remembers what was said. */
  private async say(run: RoundRunRow, round: RoundRecord, checkpoint: Checkpoint, line: string): Promise<Checkpoint> {
    if (checkpoint.said.includes(line)) return checkpoint;
    const next = { ...checkpoint, said: [...checkpoint.said, line].slice(-20) };
    await this.deps.rounds.updateRound(
      `round-said:${run.task}:${String(round.n)}:${String(next.said.length)}:${checkpoint.head.slice(0, 12)}`,
      run.task,
      round.n,
      { checkpoint: next },
    );
    await this.deps.board.note(run.task, run.lead, line);
    await this.deps.wake.send(
      run.lead,
      `round:${run.task}:${String(round.n)}:said:${String(next.said.length)}`,
      `${run.task}: ${line}`,
    );
    return next;
  }

  // ── how a round ends ────────────────────────────────────────────────────────────────────────────────────────────────────

  private async passed(
    run: RoundRunRow,
    round: RoundRecord,
    facts: TaskFacts,
    head: string,
    unverified: number,
  ): Promise<void> {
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
    await this.deps.wake.send(run.lead, `round:${run.task}:${String(round.n)}:pass`, `${run.task}: ${message}`);
    await this.deps.runs.end(
      `run-end:${run.task}:${String(round.n)}`,
      run.task,
      'passed',
      `passed on ${head}`,
      this.deps.nowMs(),
    );
    await this.deps.rounds.updateRound(`round-close:${run.task}:${String(round.n)}`, run.task, round.n, {
      state: 'closed',
      endedAt: this.deps.nowMs(),
    });
  }

  private async tripped(run: RoundRunRow, round: RoundRecord, text: string, choices: readonly string[]): Promise<void> {
    const message = `Rounds stopped after round ${String(round.n)}: ${text}. Ask the owner which: ${choices.join(' | ')}.`;
    await this.deps.board.note(run.task, run.lead, message);
    await this.deps.wake.send(run.lead, `round:${run.task}:${String(round.n)}:trip`, `${run.task}: ${message}`);
    await this.deps.runs.end(`run-end:${run.task}:${String(round.n)}`, run.task, 'tripped', text, this.deps.nowMs());
    await this.deps.rounds.updateRound(`round-close:${run.task}:${String(round.n)}`, run.task, round.n, {
      state: 'closed',
      endedAt: this.deps.nowMs(),
    });
  }

  /** A round in which a role never came back. It costs no round against the cap, but two of them trip the breaker. */
  private async missed(run: RoundRunRow, round: RoundRecord, why: string): Promise<void> {
    for (const role of await this.deps.rounds.roles(run.task, round.n))
      if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
        await this.deps.ferrets.stop(role.ferret, `round ${String(round.n)} was missed`);
    await this.deps.board.note(run.task, run.lead, `Round ${String(round.n)} was missed: ${why}.`);
    await this.deps.rounds.updateRound(`round-missed:${run.task}:${String(round.n)}`, run.task, round.n, {
      state: 'closed',
      missed: true,
      endedAt: this.deps.nowMs(),
    });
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
    const round = await this.deps.rounds.latestRoundMeta(run.task);
    if (round !== undefined && round.state !== 'closed') {
      for (const role of await this.deps.rounds.roles(run.task, round.n))
        if ((await this.deps.ferrets.standing(role.ferret)) === 'live')
          await this.deps.ferrets.stop(role.ferret, `rounds ended: ${reason}`);
      await this.deps.rounds.updateRound(`round-end:${run.task}:${String(round.n)}`, run.task, round.n, {
        state: 'closed',
        endedAt: this.deps.nowMs(),
      });
    }
    await this.deps.runs.end(
      `run-end-final:${run.task}:${String(this.deps.nowMs())}`,
      run.task,
      state,
      reason,
      this.deps.nowMs(),
    );
    if (facts !== undefined) await this.deps.board.note(run.task, run.lead, `Rounds ended (${state}): ${reason}.`);
    if (tell !== undefined)
      await this.deps.wake.send(run.lead, `round:${run.task}:end:${state}`, `${run.task}: ${tell}`);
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
