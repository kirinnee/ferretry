/**
 * THE RUN VERBS (E10): put a make task on rounds, stop it, read it. Each act checks WHO is asking, then WHAT the task allows, and
 * every refusal says what to fix in one sentence. Starting a run starts ferrets later (the runner's tick), so it is held to what
 * starting a ferret is: the LEAD that holds the task (or the owner naming a lead), a task on the Work model in its `work` stage
 * with an APPROVED, readable spec that nobody decided to build without a loop, and a loop gate that is open (no halt, no broken
 * settings file).
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type RoundRunRow,
  RoundStartRequestSchema,
  type RoundStartRequest,
  type RoundStopRequest,
  RoundTaskSchema,
  type Ruling,
  type RuleRequest,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { type LoopCaller, callerKey } from '../caller.ts';
import type { RoundStore } from '../round-store.ts';
import { LoopsStoreError } from '../store.ts';
import type { RoundBoard, RoundCommands, RoundFerrets, RoundLimits, RoundMakers } from './ports.ts';
import { RoundRunner } from './runner.ts';
import type { RunStore } from './run-store.ts';

export interface RunsServiceDeps {
  readonly runs: RunStore;
  /** The round store: a ruling is written here. */
  readonly rounds: Pick<RoundStore, 'addRuling' | 'latestFindingOf' | 'latestRoundMeta'>;
  readonly board: RoundBoard;
  readonly ferrets: RoundFerrets;
  readonly limits: RoundLimits;
  readonly commands: Pick<RoundCommands, 'reaches'>;
  /** Who makes each reviewer runtime: two reviewers of one maker are refused. */
  readonly makers: RoundMakers;
  readonly runner: RoundRunner;
  readonly nowMs: () => number;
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

  async start(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    request: RoundStartRequest,
  ): Promise<RoundRunRow> {
    const task = this.task(rawTask);
    const parsed = RoundStartRequestSchema.parse(request);
    const facts = await this.deps.board.facts(task).catch((error: unknown) => {
      throw new ApiError(503, `the Board could not be read: ${String(error)}`, 'unavailable');
    });
    if (facts === undefined) throw new ApiError(404, `there is no task ${task}`, 'not-found');
    // WHO: the lead that holds the task, or the owner naming a lead. Never a ferret naming someone else.
    const lead = caller.kind === 'owner' ? parsed.lead : caller.ferret;
    if (lead === undefined) throw new ApiError(422, 'the owner names the lead with --lead <ferret>', 'invalid');
    if (caller.kind === 'ferret' && parsed.lead !== undefined && parsed.lead !== caller.ferret)
      throw forbidden('a ferret starts rounds only under itself: leave --lead out');
    if (caller.kind === 'ferret' && facts.holder !== caller.ferret)
      throw forbidden(`${task} is held by ${facts.holder ?? 'nobody'}: only its holder starts its rounds`);
    const standing = await this.deps.ferrets.leadStanding(lead);
    if (standing === 'unknown')
      throw new ApiError(503, 'the daemon is still loading its ferrets: try again in a few seconds', 'unavailable');
    if (standing === 'gone') throw new ApiError(422, `the lead ${lead} does not exist`, 'invalid');
    if (facts.kind !== 'make')
      throw new ApiError(
        422,
        `${task} is a ${facts.kind ?? 'task with no work block'}: rounds are for make tasks`,
        'invalid',
      );
    if (facts.stage !== 'work')
      throw new ApiError(422, `${task} is in ${facts.stage ?? 'no stage'}: rounds run in the work stage`, 'invalid');
    await this.requireLoop(task);
    const config = {
      folder: parsed.folder,
      runtimes: parsed.runtimes,
      ...(parsed.repo === undefined ? {} : { repo: parsed.repo }),
      ...(parsed.branch === undefined ? {} : { branch: parsed.branch }),
    };
    const problems = [...RoundRunner.configProblems(facts, config)];
    if (!this.deps.commands.reaches(lead, config.folder))
      problems.push(`${config.folder} is not ${lead}'s work folder or inside it: checks run only where the lead could`);
    problems.push(...(await this.makerProblems(config.runtimes.reviewers)));
    if (problems.length > 0) throw new ApiError(422, `${task} cannot start rounds: ${problems.join('; ')}`, 'invalid');
    const gate = await this.deps.limits.gate(facts.project);
    if (!gate.open) throw new ApiError(409, `no round may start now: ${gate.reason}`, 'conflict');
    let started: boolean;
    try {
      started = await this.deps.runs.start(callerKey(caller), requestId, {
        task,
        project: facts.project,
        lead,
        config,
        at: this.deps.nowMs(),
      });
    } catch (error) {
      if (error instanceof LoopsStoreError && error.failure.kind === 'conflict')
        throw new ApiError(409, 'that request id was already used for a different request', 'conflict');
      throw error;
    }
    const row = await this.deps.runs.get(task);
    if (!started && row?.state === 'active' && row.lead !== lead)
      throw new ApiError(409, `${task} is already on rounds under ${row.lead}`, 'conflict');
    if (row === undefined) throw new ApiError(500, `${task}'s run was not stored`, 'internal');
    this.deps.kick();
    return row;
  }

  /**
   * "If user say no loop then no loop" (the owner, 24 Dec): a task decided to go without a loop is not put on rounds, whoever asks. The
   * way back is the decision itself, so the task's page and its rounds never say two things. Rounds that run already are left alone:
   * asking for them again answers as ever.
   */
  private async requireLoop(task: string): Promise<void> {
    if ((await this.deps.runs.get(task))?.state === 'active') return;
    const loop = await this.deps.board.loopOf(task).catch((error: unknown) => {
      throw new ApiError(503, `the Board could not be read: ${String(error)}`, 'unavailable');
    });
    if (loop !== 'no') return;
    throw new ApiError(
      422,
      `${task} goes without a loop, so no rounds start: build it, run its checks and report. If it shall have a loop after all: ${SHOWN_COMMANDS.taskLoop(task)} (if the owner had said no, or read or approved its plan: ask the owner first, then add --said "<the owner's exact words>")`,
      'invalid',
    );
  }

  /**
   * The model's rule: two reviewers are of DIFFERENT MAKERS (a second pair of eyes from the same maker finds what the first
   * did). Each runtime's maker is read from Runtimes' published catalogue; a runtime nobody can name a maker for is refused,
   * since "different" cannot be shown.
   */
  private async makerProblems(reviewers: readonly string[]): Promise<readonly string[]> {
    if (reviewers.length < 2) return [];
    const makers = await Promise.all(reviewers.map(async runtime => await this.deps.makers.makerOf(runtime)));
    const unknown = reviewers.filter((_runtime, at) => makers[at] === undefined);
    if (unknown.length > 0)
      return [
        `the maker of ${unknown.join(', ')} is not known (no such runtime): two reviewers must be of different makers`,
      ];
    return new Set(makers).size === reviewers.length
      ? []
      : [
          `the two reviewers must be of different makers, and ${reviewers.join(' and ')} are both made by ${String(makers[0])}`,
        ];
  }

  async stop(caller: LoopCaller, rawTask: string, request: RoundStopRequest): Promise<RoundRunRow> {
    const task = this.task(rawTask);
    const row = await this.deps.runs.get(task);
    if (row === undefined) throw new ApiError(404, `${task} has no rounds`, 'not-found');
    if (caller.kind === 'ferret' && caller.ferret !== row.lead)
      throw forbidden(`only ${row.lead}, the lead of ${task}'s rounds, or the owner stops them`);
    if (row.state === 'active')
      await this.deps.runner.stopRun(row, request.reason ?? `stopped by ${callerKey(caller)}`);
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
