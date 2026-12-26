/**
 * WHAT THE TASK'S PAGE READS OF ITS ROUNDS. It writes nothing, starts nothing and raises nothing. A run of the loop before this one is shown
 * the same way, from its rows. A missing watch is ordinary; a failed read stays a failure.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { RoundTaskSchema, type RoundDetail, type RoundRunRow, type WatchRow } from '../../../contract/index.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { projectRoundDetail } from './detail.ts';
import { isAnswered } from './design-store.ts';
import type { Ledger } from './ledger.ts';
import type { RoundBoard, RoundGit, TaskFacts } from './ports.ts';
import type { RunStore } from './run-store.ts';
import { readRoundLedger } from './snapshot.ts';

export interface DetailDeps {
  readonly rounds: RoundStore;
  readonly runs: Pick<RunStore, 'get'>;
  readonly ledger: Pick<Ledger, 'decisionOf' | 'lastJudgement'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly git: RoundGit;
  readonly watch: (task: string) => Promise<WatchRow>;
  readonly ask: (key: string) => Promise<string | null>;
}

/** What a run that goes on waits for, in words for a person. */
const WAITS_FOR: Readonly<Record<RoundRecord['state'], string>> = {
  building: 'the builder works, or the checks run on what it built',
  reviewing: 'the reviewers read the build, and their findings are weighed',
  designing: 'the goal and the design are looked at again before the next round',
  judging: 'the program judges the round',
  closed: 'the next round is about to begin',
};

const waitingFor = (
  run: RoundRunRow | undefined,
  round: RoundRecord | undefined,
  facts: TaskFacts | undefined,
): string | null => {
  if (run?.state !== 'active') return null;
  if (facts === undefined) return 'the task could not be read';
  return round === undefined ? 'the first round is about to begin' : WAITS_FOR[round.state];
};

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
    const recorded = run === undefined ? undefined : await this.deps.ledger.lastJudgement(run.task, run.generation);
    const design = run === undefined ? undefined : await rounds.designs.of(run.task, run.generation);
    const picture = projectRoundDetail({
      task: task.data,
      run,
      round,
      total: (await rounds.roundNumbers(task.data)).length,
      ledger: await readRoundLedger(rounds, identity, facts),
      verdicts: round === undefined ? [] : await rounds.verdicts(task.data, round.n),
      judgement: waitingFor(run, round, facts),
      head: await this.head(run, round),
      decision: run === undefined ? undefined : await this.deps.ledger.decisionOf(run.task, run.generation),
      ...(recorded === undefined ? {} : { recorded }),
      watch: await this.deps.watch(task.data).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }),
      askId: null,
      ...(isAnswered(design) ? { stepBack: design } : {}),
    });
    const answer =
      picture.breaker === null
        ? picture
        : { ...picture, breaker: { ...picture.breaker, askId: await this.deps.ask(picture.breaker.askKey) } };
    // What was read in several steps is one picture only when nothing moved meanwhile.
    const currentRun = await runs.get(task.data);
    const currentRound = await rounds.latestRound(task.data);
    if (
      currentRun?.generation !== run?.generation ||
      currentRun?.state !== run?.state ||
      currentRound?.rev !== latest?.rev ||
      currentRound?.n !== latest?.n
    )
      throw new ApiError(409, 'the review changed while it was read: retry the detail', 'conflict');
    return answer;
  }

  /** The commit the verdicts are held against. A loop builds in a folder of its own, so its round names the commit; the loop before it built in the lead's folder. */
  private async head(run: RoundRunRow | undefined, round: RoundRecord | undefined): Promise<string | null> {
    if (run === undefined) return null;
    if (run.config.loop === 'rebuild') return round?.headSha ?? null;
    try {
      const head = await this.deps.git.head(run.lead, run.config.folder);
      return head.ok ? head.value : null;
    } catch {
      return null;
    }
  }
}
