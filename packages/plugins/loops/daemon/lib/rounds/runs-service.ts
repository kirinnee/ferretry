/**
 * THE RUN VERBS: stop a loop, rule on a need, read a run. Each act checks WHO is asking, and every refusal says what to fix in one
 * sentence. Starting a loop is the loop's own (`../rebuild/start.ts`).
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type RoundRunRow,
  type RoundStopRequest,
  RoundTaskSchema,
  type Ruling,
  type RuleRequest,
} from '../../../contract/index.ts';
import { type LoopCaller, callerKey } from '../caller.ts';
import type { RoundStore } from '../round-store.ts';
import { LoopsStoreError } from '../store.ts';
import type { RunStore } from './run-store.ts';

export interface RunsServiceDeps {
  readonly runs: Pick<RunStore, 'get'>;
  /** The round store: a ruling is written here. */
  readonly rounds: Pick<RoundStore, 'addRuling' | 'latestFindingOf' | 'latestRoundMeta'>;
  readonly stopRun: (run: RoundRunRow, reason: string) => Promise<void>;
  /** Asks the job to look now instead of at its next tick. Never throws. */
  readonly kick: () => void;
}

const forbidden = (reason: string): ApiError => new ApiError(403, reason, 'forbidden');

export class RunsService {
  constructor(private readonly deps: RunsServiceDeps) {}

  private task(raw: string): string {
    const parsed = RoundTaskSchema.safeParse(raw.startsWith('&') ? raw.slice(1) : raw);
    if (!parsed.success) throw new ApiError(400, `${raw} is not a task id (for example F12)`, 'invalid');
    return parsed.data;
  }

  async stop(caller: LoopCaller, rawTask: string, request: RoundStopRequest): Promise<RoundRunRow> {
    const task = this.task(rawTask);
    const row = await this.deps.runs.get(task);
    if (row === undefined) throw new ApiError(404, `${task} has no rounds`, 'not-found');
    if (caller.kind === 'ferret' && caller.ferret !== row.lead)
      throw forbidden(`only ${row.lead}, the lead of ${task}'s rounds, or the owner stops them`);
    if (row.state === 'active')
      await this.deps.stopRun(row, request.reason ?? `stopped by ${callerKey(caller)}`);
    const after = await this.deps.runs.get(task);
    return after ?? row;
  }

  /**
   * `fy round rule` (E11): the task's lead or the owner rules that a disputed need does not block. The ruling is LOCKED: the same
   * issue raised again re-opens only with proof no ruling on it has weighed (Part C's dampener). It is made in the latest round, so
   * it holds the needs of that round and the rounds before it. A reviewer or a helper never rules.
   */
  async rule(caller: LoopCaller, requestId: string, rawTask: string, request: RuleRequest): Promise<Ruling> {
    const task = this.task(rawTask);
    const row = await this.deps.runs.get(task);
    if (row === undefined) throw new ApiError(404, `${task} has no rounds`, 'not-found');
    if (caller.kind === 'ferret' && caller.ferret !== row.lead)
      throw forbidden(`only ${row.lead}, the lead of ${task}'s rounds, or the owner rules on a need`);
    const finding = await this.deps.rounds.latestFindingOf(task, request.issue);
    if (finding === undefined) throw new ApiError(404, `${request.issue} is not an issue of ${task}`, 'not-found');
    const round = await this.deps.rounds.latestRoundMeta(task);
    if (round === undefined) throw new ApiError(404, `${task} has no round`, 'not-found');
    try {
      const ruled = await this.deps.rounds.addRuling(requestId, callerKey(caller), task, {
        findingId: finding,
        round: round.n,
        ruledBy: callerKey(caller),
        reason: request.reason,
        ...(request.given === undefined ? {} : { given: request.given }),
      });
      if (!ruled.ok) throw new ApiError(409, `the ruling could not be written (${ruled.error})`, 'conflict');
      this.deps.kick();
      return ruled.value;
    } catch (error) {
      if (error instanceof LoopsStoreError && error.failure.kind === 'conflict')
        throw new ApiError(409, 'that request id was already used for a different request', 'conflict');
      throw error;
    }
  }

  async show(rawTask: string): Promise<RoundRunRow> {
    const task = this.task(rawTask);
    const row = await this.deps.runs.get(task);
    if (row === undefined) throw new ApiError(404, `${task} has no rounds`, 'not-found');
    return row;
  }
}
