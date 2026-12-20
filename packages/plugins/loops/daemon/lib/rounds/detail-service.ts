/** The detail read has no writes, launches, kicks or Inbox raises. A missing watch is ordinary; a failed read stays a failure. */
import { ApiError } from '@ferretry/kernel/contract';
import {
  ROUND_TIMES,
  RoundTaskSchema,
  readMakeSpec,
  type RoundDetail,
  type RoundRunRow,
  type WatchRow,
} from '../../../contract/index.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { reviewPlanOf } from './assess.ts';
import { CheckpointSchema } from './checkpoint.ts';
import { projectRoundDetail, type DetailFacts } from './detail.ts';
import type { Ledger } from './ledger.ts';
import type { RoundBoard, RoundCi, RoundFerrets, RoundGit, RoundLimits, TaskFacts } from './ports.ts';
import type { RunStore } from './run-store.ts';
import { currentReviewers, readRoundChecks, readRoundLedger } from './snapshot.ts';
import { pendingName, verifyQueue, verifySlot } from './verify.ts';

export interface DetailDeps {
  readonly rounds: RoundStore;
  readonly runs: Pick<RunStore, 'get'>;
  readonly ledger: Pick<Ledger, 'starts'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly ci: RoundCi;
  readonly git: RoundGit;
  readonly ferrets: Pick<RoundFerrets, 'standing'>;
  readonly limits: Pick<RoundLimits, 'roleMs'>;
  readonly nowMs: () => number;
  readonly watch: (task: string) => Promise<WatchRow>;
  readonly ask: (key: string) => Promise<string | null>;
}

export class RoundDetailService {
  constructor(private readonly deps: DetailDeps) {}

  async show(raw: string): Promise<RoundDetail> {
    const task = RoundTaskSchema.safeParse(raw);
    if (!task.success) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
    const { rounds, runs } = this.deps;
    const run = await runs.get(task.data);
    const latest = await rounds.latestRound(task.data);
    // A restarted run never reads the preceding generation's round or verdicts.
    const round = run === undefined || latest?.generation === run.generation ? latest : undefined;
    const facts = run === undefined ? undefined : await this.deps.board.facts(task.data);
    const identity = { task: task.data, generation: run?.generation ?? round?.generation ?? 0 };
    const ledger = await readRoundLedger(rounds, identity, facts);
    const verdicts = round === undefined ? [] : await rounds.verdicts(task.data, round.n);
    const nowMs = this.deps.nowMs();
    const judgement = await this.judgement(run, round, facts, ledger, nowMs);
    const watch = await this.deps.watch(task.data).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    });
    const picture = projectRoundDetail({
      task: task.data,
      run,
      round,
      total: (await rounds.roundNumbers(task.data)).length,
      ledger,
      verdicts,
      judgement,
      deadlineMs: facts?.deadlineMs,
      nowMs: this.deps.nowMs(),
      watch,
      askId: null,
    });
    const answer =
      picture.breaker === null
        ? picture
        : { ...picture, breaker: { ...picture.breaker, askId: await this.deps.ask(picture.breaker.askKey) } };
    // Fence an asynchronous read too: returning to the same SHA on a new visit while CI is read must not resurrect READY.
    const currentRun = await runs.get(task.data);
    const currentRound = await rounds.latestRound(task.data);
    const currentFacts = run === undefined ? undefined : await this.deps.board.facts(task.data);
    if (
      currentRun?.generation !== run?.generation ||
      currentRun?.state !== run?.state ||
      currentRound?.rev !== latest?.rev ||
      currentRound?.n !== latest?.n ||
      currentFacts?.specDigest !== facts?.specDigest ||
      currentFacts?.specApproved !== facts?.specApproved
    )
      throw new ApiError(409, 'the review changed while it was read: retry the detail', 'conflict');
    return answer;
  }

  private async judgement(
    run: RoundRunRow | undefined,
    round: RoundRecord | undefined,
    facts: TaskFacts | undefined,
    ledger: Awaited<ReturnType<typeof readRoundLedger>>,
    nowMs: number,
  ): Promise<DetailFacts['judgement']> {
    if (run === undefined) return null;
    if (facts === undefined) return 'the task could not be read';
    if (!facts.specApproved || facts.specDigest !== round?.specDigest)
      return 'the current spec has no matching approved checkpoint';
    const spec = readMakeSpec(facts.specMarkdown ?? '');
    if (!spec.ok) return spec.error.join('; ');
    const checkpoint = CheckpointSchema.safeParse(round?.checkpoint);
    if (!checkpoint.success || round?.headSha === null || round === undefined)
      return 'the round has no readable checkpoint';
    const head = round.headSha;
    const before = await this.deps.git.head(run.lead, run.config.folder);
    if (!before.ok) return 'the head of the work folder cannot be confirmed';
    if (before.value !== head) return 'the head moved: waiting for its next checkpoint';
    const checks = await readRoundChecks(this.deps.ci, run, spec.value, head, checkpoint.data);
    if (checks.kind === 'wait') return checks.why;
    const plan = reviewPlanOf(facts);
    if (!plan.ok) return plan.error;
    const roles = await this.deps.rounds.roles(run.task, round.n);
    const starts = await this.deps.ledger.starts(run.task, round.n);
    const live = new Set<string>();
    for (const intent of starts) {
      if (intent.role !== 'verifier' || intent.visit !== checkpoint.data.visit || intent.ferret === null) continue;
      const since = roles.find(role => role.ferret === intent.ferret)?.startedAt ?? 0;
      if (
        nowMs - since <= Math.min(ROUND_TIMES.reviewMs, this.deps.limits.roleMs(run.project)) &&
        (await this.deps.ferrets.standing(intent.ferret)) === 'live'
      )
        live.add(intent.ferret);
    }
    const queue = verifyQueue(ledger.rounds.at(-1)?.verify ?? [], starts, checkpoint.data.visit, live);
    const after = await this.deps.git.head(run.lead, run.config.folder);
    if (!after.ok || after.value !== head) return 'the head changed or became unreadable during the check read';
    const expected = currentReviewers(roles);
    // Before all seats start, the runner is waiting for them; it cannot pass from a partly staffed review.
    if (expected.length < plan.value.reviewers) return 'waiting for every reviewer seat to start';
    return {
      head,
      spec: spec.value,
      checks,
      expectedReviewers: expected,
      pendingReviewers: [...queue.pending, ...queue.toStart.map(finding => pendingName(verifySlot(finding.id)))],
    };
  }
}
