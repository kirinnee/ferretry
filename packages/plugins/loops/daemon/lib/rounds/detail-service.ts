/** The detail read has no writes, launches, kicks or Inbox raises. A missing watch is ordinary; a failed read stays a failure. */
import { ApiError } from '@ferretry/kernel/contract';
import {
  DEFAULT_ROUNDS,
  RoundTaskSchema,
  readMakeSpec,
  type RoundDetail,
  type RoundRunRow,
  type RoundSettings,
  type WatchRow,
} from '../../../contract/index.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { reviewPlanOf } from './assess.ts';
import { CheckpointSchema } from './checkpoint.ts';
import { projectRoundDetail, type DetailFacts } from './detail.ts';
import { isAnswered } from './design-store.ts';
import type { Ledger } from './ledger.ts';
import type { RoundBoard, RoundCi, RoundFerrets, RoundGit, RoundLimits, TaskFacts } from './ports.ts';
import type { RunStore } from './run-store.ts';
import { currentVerdicts, readRoundChecks, readRoundLedger } from './snapshot.ts';
import {
  checksWaitReason,
  headWaitReason,
  readQuickFixGate,
  readReviewerGate,
  readVerifierGate,
  verificationWaitReason,
} from './runner.ts';

export interface DetailDeps {
  readonly rounds: RoundStore;
  readonly runs: Pick<RunStore, 'get'>;
  readonly ledger: Pick<Ledger, 'starts' | 'decisionOf' | 'lastJudgement'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly ci: RoundCi;
  readonly git: RoundGit;
  readonly ferrets: Pick<RoundFerrets, 'standing'>;
  readonly limits: Pick<RoundLimits, 'roleMs' | 'rounds'>;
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
    const settings = this.settingsOf(run, facts);
    const ledger = await readRoundLedger(rounds, identity, facts, settings);
    const verdicts = round === undefined ? [] : await rounds.verdicts(task.data, round.n);
    const head = await this.head(run);
    const read = await this.read(run, round, facts, ledger, head);
    const decision = run === undefined ? undefined : await this.deps.ledger.decisionOf(run.task, run.generation);
    const recorded = run === undefined ? undefined : await this.deps.ledger.lastJudgement(run.task, run.generation);
    const held = run === undefined ? undefined : await rounds.designs.of(run.task, run.generation);
    // A decision the runner has NOT applied yet is about the head and visit it was started for: once the head moved (a push voids
    // it) it is not shown, even before the runner has seen the push. An APPLIED decision (the round moved on) always is.
    const unapplied = held !== undefined && round?.n === held.round && round.state === 'designing';
    const design = unapplied && (head !== held.headSha || round?.visit !== held.visit) ? undefined : held;
    const watch = await this.deps.watch(task.data).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    });
    const pictureInput: DetailFacts = {
      task: task.data,
      run,
      round,
      total: (await rounds.roundNumbers(task.data)).length,
      ledger,
      verdicts,
      ...read,
      head,
      decision,
      ...(recorded === undefined ? {} : { recorded }),
      watch,
      askId: null,
      ...(isAnswered(design) ? { stepBack: design } : {}),
    };
    const picture = projectRoundDetail(pictureInput);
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
    const after = await this.head(run);
    if (after !== head)
      return projectRoundDetail({
        ...pictureInput,
        head: after,
        judgement: headWaitReason(after, round?.headSha ?? null) ?? 'the head changed during the detail read',
        verdicts: [],
        askId: answer.breaker?.askId ?? null,
      });
    return answer;
  }

  /** The numbers of the rounds for the run's project, else its task's; no project known reads the built-in defaults. */
  private settingsOf(run: RoundRunRow | undefined, facts: TaskFacts | undefined): RoundSettings {
    const project = run?.project ?? facts?.project;
    return project === undefined ? DEFAULT_ROUNDS : this.deps.limits.rounds(project);
  }

  private async head(run: RoundRunRow | undefined): Promise<string | null> {
    if (run === undefined) return null;
    try {
      const head = await this.deps.git.head(run.lead, run.config.folder);
      return head.ok ? head.value : null;
    } catch {
      return null;
    }
  }

  private async read(
    run: RoundRunRow | undefined,
    round: RoundRecord | undefined,
    facts: TaskFacts | undefined,
    ledger: Awaited<ReturnType<typeof readRoundLedger>>,
    head: string | null,
  ): Promise<Pick<DetailFacts, 'judgement' | 'queue'>> {
    const empty = { toStart: [], pending: [] };
    if (run === undefined) return { judgement: null, queue: empty };
    const checkpoint = CheckpointSchema.safeParse(round?.checkpoint);
    const queue =
      round === undefined || !checkpoint.success || run.state !== 'active'
        ? empty
        : await readVerifierGate(this.deps, run, round, ledger, checkpoint.data.visit);
    const holding = (judgement: string) => ({ judgement, queue });
    if (run.state !== 'active') return { judgement: null, queue };
    if (facts === undefined) return holding('the task could not be read');
    if (!facts.specApproved || facts.specDigest !== round?.specDigest)
      return holding('the current spec has no matching approved checkpoint');
    const spec = readMakeSpec(facts.specMarkdown ?? '');
    if (!spec.ok) return holding(spec.error.join('; '));
    if (round?.state === 'building') return holding('waiting for the builder or fixer to finish and checkpoint');
    if (round?.state === 'designing') return holding('the design reviewer is deciding: patch or redesign');
    if (!checkpoint.success || round === undefined || round.headSha == null)
      return holding('the round has no readable checkpoint');
    const headWait = headWaitReason(head, round.headSha);
    if (headWait !== undefined) return holding(headWait);
    const plan = reviewPlanOf(facts, this.settingsOf(run, facts));
    if (!plan.ok) return holding(plan.error);
    const roles = await this.deps.rounds.roles(run.task, round.n);
    const verdicts = await this.deps.rounds.verdicts(run.task, round.n);
    const reviewers = await readReviewerGate(
      this.deps,
      run,
      checkpoint.data,
      roles,
      verdicts,
      currentVerdicts(round, verdicts),
      plan.value.reviewers,
    );
    if (round.state === 'reviewing' && reviewers.kind !== 'ready') return holding(reviewers.why);
    const verification = verificationWaitReason(queue);
    if (verification !== undefined) return holding(verification);
    const quickFix = await readQuickFixGate(this.deps, run, round, facts, checkpoint.data, ledger);
    if (round.state === 'reviewing' && 'why' in quickFix)
      return holding(quickFix.why ?? 'the quick fix is not finished');
    const checks = await readRoundChecks(this.deps.ci, run, spec.value, round.headSha, checkpoint.data);
    const checksWait = checksWaitReason(checks, round.headSha);
    return holding(checksWait ?? 'waiting for the runner to record its judgement');
  }
}
