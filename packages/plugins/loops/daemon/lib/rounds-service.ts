/**
 * THE ROUND VERBS (E9): what a reviewer ferret says in a round, and what anyone may read of it. Each act checks WHO is speaking
 * here (`round-authority.ts`), then WHAT the round allows (words are taken only while it is under review, and a verdict only on the
 * commit that is the head now). The rules about what a finding MEANS are the round rules' (`contract/round`) and are not here: this
 * stores what a reviewer said, with the engine's own ids, so the runner (E10) can hand it to those rules.
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type Finding,
  type FindingsAnswer,
  type FindingsRequest,
  RoundTaskSchema,
  type RoundsAnswer,
  type VerdictAnswer,
  type VerdictRequest,
} from '../../contract/index.ts';
import { type LoopCaller, callerKey } from './caller.ts';
import type { RoundAuthority } from './round-authority.ts';
import { type RoundRecord, type RoundStore, findingsPayload, verdictPayload } from './round-store.ts';
import { LoopsStoreError } from './store.ts';

export interface RoundsServiceDeps {
  readonly store: RoundStore;
  readonly authority: RoundAuthority;
}

const forbidden = (reason: string): ApiError => new ApiError(403, reason, 'forbidden');
const conflict = (reason: string): ApiError => new ApiError(409, reason, 'conflict');

/** A request id used again for something else is the caller's mistake (a 409), not a database failure. */
const asConflict = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LoopsStoreError && error.failure.kind === 'conflict')
      throw conflict('that request id was already used for a different request');
    throw error;
  }
};

export class RoundsService {
  constructor(private readonly deps: RoundsServiceDeps) {}

  private task(raw: string): string {
    const parsed = RoundTaskSchema.safeParse(raw.startsWith('&') ? raw.slice(1) : raw);
    if (!parsed.success) throw new ApiError(400, `${raw} is not a task id (for example F12)`, 'invalid');
    return parsed.data;
  }

  /** The round a reviewer is speaking in: the latest one, and the reviewer must be one of its own. */
  private async roundOf(caller: LoopCaller, task: string): Promise<RoundRecord> {
    const round = await this.deps.store.latestRound(task);
    if (round === undefined) throw new ApiError(404, `${task} has no round`, 'not-found');
    const verdict = await this.deps.authority.mayReview(caller, task, round.n);
    if (!verdict.allowed) throw forbidden(verdict.reason);
    return round;
  }

  /** Words are taken only while the round is under review. */
  private underReview(task: string, round: RoundRecord): void {
    if (round.state !== 'reviewing')
      throw conflict(
        `${task} round ${String(round.n)} is ${round.state}: words are taken only while it is under review`,
      );
  }

  async submitFindings(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: FindingsRequest,
  ): Promise<FindingsAnswer> {
    const task = this.task(rawTask);
    return await asConflict(async () => {
      const { store } = this.deps;
      const reviewer = callerKey(caller);
      // A request this caller already made answers where it FIRST landed, whatever the round has done since; the same id with
      // anything else (another task, another operation, another word) is a conflict. Both are settled before the round is looked at.
      const landed = await store.replayOf(reviewer, requestId, findingsPayload(task, request.findings));
      if (landed !== undefined)
        return { task, round: landed.round, findings: [...(await store.receiptOf(reviewer, requestId, landed))] };
      const round = await this.roundOf(caller, task);
      this.underReview(task, round);
      for (const finding of request.findings) {
        if (finding.issue !== undefined && !(await store.hasIssue(task, finding.issue)))
          throw new ApiError(
            422,
            `${finding.issue} is not an issue of ${task}: leave --issue out to raise a new one`,
            'invalid',
          );
      }
      const written = await store.submitFindings(
        { caller: reviewer, requestId },
        { task, round: round.n, findings: request.findings },
      );
      if (!written.ok)
        throw conflict(
          `${task} round ${String(round.n)} cannot take these findings: it is no longer under review, it is full, or an issue named is not its own`,
        );
      // An exact retry that raced this one is answered by the first request's round.
      const first = (await store.replayOf(reviewer, requestId, findingsPayload(task, request.findings))) ?? {
        task,
        round: round.n,
      };
      return { task, round: first.round, findings: [...(await store.receiptOf(reviewer, requestId, first))] };
    });
  }

  async submitVerdict(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: VerdictRequest,
  ): Promise<VerdictAnswer> {
    const task = this.task(rawTask);
    return await asConflict(async () => {
      const { store } = this.deps;
      const reviewer = callerKey(caller);
      const verdict = { reviewer, sha: request.sha, verdict: request.verdict };
      const landed = await store.replayOf(reviewer, requestId, verdictPayload(task, verdict));
      if (landed !== undefined) return { task, round: landed.round, verdict };
      const round = await this.roundOf(caller, task);
      this.underReview(task, round);
      if (round.headSha !== request.sha)
        throw conflict(
          `the head of ${task} is ${round.headSha ?? 'not set yet'}, not ${request.sha}: review the head and send that`,
        );
      const given = (await store.verdicts(task, round.n)).find(
        each => each.reviewer === reviewer && each.sha === request.sha,
      );
      if (given !== undefined) {
        if (given.verdict === request.verdict) return { task, round: round.n, verdict: given };
        throw conflict(`you already gave ${given.verdict} on ${request.sha}: a verdict on a commit is final`);
      }
      const written = await store.recordVerdict({ caller: reviewer, requestId }, { task, round: round.n, verdict });
      if (!written.ok)
        throw conflict(`${task} round ${String(round.n)} cannot take that verdict now: the head or the round moved`);
      return { task, round: round.n, verdict };
    });
  }

  /** The asked round (the latest by default) with its roles, findings and verdicts, every round's number, every issue and every ruling. */
  async show(rawTask: string, wanted: number | undefined): Promise<RoundsAnswer> {
    const task = this.task(rawTask);
    const { store } = this.deps;
    const rounds = await store.roundNumbers(task);
    const record = wanted === undefined ? await store.latestRound(task) : await store.round(task, wanted);
    if (wanted !== undefined && record === undefined)
      throw new ApiError(404, `${task} has no round ${String(wanted)}`, 'not-found');
    const round =
      record === undefined
        ? null
        : {
            n: record.n,
            headSha: record.headSha,
            state: record.state,
            startedAt: record.startedAt,
            endedAt: record.endedAt,
            missed: record.missed,
            checkpoint: record.checkpoint,
            roles: (await store.roles(task, record.n)).map(({ role, ferret, lead, startedAt }) => ({
              role,
              ferret,
              lead,
              startedAt,
            })),
            findings: [...(await store.findings(task, record.n))] as Finding[],
            verdicts: [...(await store.verdicts(task, record.n))],
          };
    return {
      task,
      rounds: [...rounds],
      round,
      issues: [...(await store.issues(task))],
      rulings: [...(await store.rulings(task))],
    };
  }
}
