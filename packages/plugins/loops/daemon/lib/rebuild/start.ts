/**
 * PUTTING A TASK ON THE LOOP, and the words of its pass. Only its holder or the owner may start it, and
 * only for a make task in the work stage. What is NOT refused here is anything the owner already said yes to: a check that only GitHub runs is
 * named with the pass, and with fewer reviewer runtimes than wanted each area is read by those that are there.
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type RoundRunRow,
  type RoundStartRequest,
  RoundStartRequestSchema,
  RoundTaskSchema,
  readMakeSpec,
  tinyPlanForm,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { type LoopCaller, callerKey } from '../caller.ts';
import type { RoundBoard, RoundCommands, RoundLimits, TaskFacts } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { clip } from '../rounds/lead-words.ts';
import { LoopsStoreError } from '../store.ts';
import type { BookStore } from './book-store.ts';
import { type ReadPlan, planOf, shownOnlyOnGitHub } from './plan.ts';
import { type ShortPlans, TINY_MOVES, boardHasPlan, isTiny, withShortPlan } from './short-plan.ts';
import { commitRef } from './tries.ts';
import type { LoopFerrets, PassWords, Tries } from './ports.ts';

export interface StartDeps {
  readonly runs: RunStore;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly ferrets: Pick<LoopFerrets, 'leadStanding' | 'missing'>;
  readonly limits: Pick<RoundLimits, 'gate'>;
  readonly commands: Pick<RoundCommands, 'reaches'>;
  /** Where a tiny task's three lines are kept. */
  readonly plans: Pick<ShortPlans, 'put'>;
  readonly nowMs: () => number;
  readonly kick: () => void;
}

/** What a tiny task with no plan is told: the three lines to copy into a file, and the same command with that file. */
const noPlanWords = (task: string): string =>
  `${task} is a tiny task and has no plan yet. Copy these three lines into a file, fill them in, then start again with the same command and the file added (${SHOWN_COMMANDS.roundStart(task)} --plan <file>):\n${tinyPlanForm()}`;

const refused = (status: 400 | 403 | 404 | 409 | 422 | 503, code: string, words: string): ApiError =>
  new ApiError(status, words, code);

export class RebuildStart {
  /** Starts go one after the other: a second one never rewrites the plan of a run the first one is just putting on. */
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: StartDeps) {}

  private async facts(rawTask: string): Promise<TaskFacts> {
    const parsed = RoundTaskSchema.safeParse(rawTask.replace(/^&/u, ''));
    if (!parsed.success) throw refused(400, 'invalid', `${rawTask} is not a task id (for example F12)`);
    const facts = await this.deps.board.facts(parsed.data).catch((error: unknown) => {
      throw refused(503, 'unavailable', `the Board could not be read: ${String(error)}`);
    });
    if (facts === undefined) throw refused(404, 'not-found', `there is no task ${parsed.data}`);
    return facts;
  }

  start(caller: LoopCaller, requestId: string, rawTask: string, body: RoundStartRequest): Promise<RoundRunRow> {
    const turn = this.line.then(
      async () => await this.begin(caller, requestId, rawTask, body),
      async () => await this.begin(caller, requestId, rawTask, body),
    );
    this.line = turn.catch(() => undefined);
    return turn;
  }

  private async begin(
    caller: LoopCaller,
    requestId: string,
    rawTask: string,
    body: RoundStartRequest,
  ): Promise<RoundRunRow> {
    const { runs, ferrets, limits, commands, plans, nowMs, kick } = this.deps;
    const seen = await this.facts(rawTask);
    const { task, project } = seen;
    const request = RoundStartRequestSchema.parse(body);
    const lead = caller.kind === 'owner' ? request.lead : caller.ferret;
    if (lead === undefined) throw refused(422, 'invalid', 'the owner names the lead with --lead <ferret>');
    if (caller.kind === 'ferret' && request.lead !== undefined && request.lead !== caller.ferret)
      throw refused(403, 'forbidden', 'a ferret starts a loop only under itself: leave --lead out');
    if (caller.kind === 'ferret' && seen.holder !== caller.ferret)
      throw refused(403, 'forbidden', `${task} is held by ${seen.holder ?? 'nobody'}: only its holder starts its loop`);
    const standing = await ferrets.leadStanding(lead);
    if (standing === 'unknown')
      throw refused(503, 'unavailable', 'the daemon is still loading its ferrets: try again in a few seconds');
    if (standing === 'gone') throw refused(422, 'invalid', `the lead ${lead} does not exist`);
    if (seen.kind !== 'make')
      throw refused(
        422,
        'invalid',
        `${task} is a ${seen.kind ?? 'task the board’s work lanes do not know'}: a loop builds make tasks`,
      );
    if (seen.stage !== 'work')
      throw refused(422, 'invalid', `${task} is in ${seen.stage ?? 'no stage'}: a loop runs in the work stage`);
    // A tiny task's three lines count from here on; they are written only once everything else is settled, and never over a run that is going.
    const given = request.plan;
    const tiny = isTiny(seen);
    if (given !== undefined) {
      if (!tiny)
        throw refused(
          422,
          'invalid',
          `${task} is not judged a tiny task (nobody triaged it as tiny, low risk, no review tag), so it takes its plan from the Board: triage it first, or write a plan the usual way, and leave --plan out`,
        );
      if (boardHasPlan(seen))
        throw refused(422, 'invalid', `${task} has a plan on the Board, and that one wins: leave --plan out`);
      const read = readMakeSpec(given);
      if (!read.ok)
        throw refused(
          422,
          'invalid',
          `the three lines of ${task} do not read: ${read.error.join('; ')}. The form:\n${tinyPlanForm()}`,
        );
    }
    const running = given !== undefined && (await runs.get(task))?.state === 'active';
    const facts = given === undefined || running ? seen : withShortPlan(seen, given);
    const plan = planOf(facts);
    const problems = plan.ok ? [] : tiny && facts.specMarkdown === undefined ? [noPlanWords(task)] : [...plan.error];
    // Marked tiny but never judged: the way to a loop is a judgement, or a plan.
    if (!plan.ok && !tiny && seen.size === 'tiny')
      problems.push('nobody has judged it tiny: triage it (size tiny, risk low), or write a plan the usual way');
    if (!commands.reaches(lead, request.folder))
      problems.push(`${request.folder} is not ${lead}'s work folder or inside it`);
    const { builder, reviewers, verifier } = request.runtimes;
    const missing = await ferrets.missing([builder, ...reviewers, ...(verifier === undefined ? [] : [verifier])]);
    if (missing.length > 0) problems.push(`there is no runtime ${missing.join(', ')} on this computer`);
    if (problems.length > 0) throw refused(422, 'invalid', `${task} cannot start its loop: ${problems.join('; ')}`);
    const gate = await limits.gate(project);
    if (!gate.open) throw refused(409, 'conflict', `no loop may start now: ${gate.reason}`);

    const { lead: _lead, plan: _plan, ...config } = request;
    // BEFORE the run row, so a run never stands without its plan.
    if (given !== undefined && !running) await plans.put(task, { text: given, by: callerKey(caller), at: nowMs() });
    const started = await runs
      .start(callerKey(caller), requestId, { task, project, lead, config: { ...config, loop: 'rebuild' }, at: nowMs() })
      .catch((error: unknown) => {
        if (error instanceof LoopsStoreError && error.failure.kind === 'conflict')
          throw refused(409, 'conflict', 'that request id was already used for a different request');
        throw error;
      });
    const row = await runs.get(task);
    if (row === undefined) throw new ApiError(500, `${task}'s run was not stored`, 'internal');
    if (!started && row.state === 'active' && row.lead !== lead)
      throw refused(409, 'conflict', `${task} is already on a loop under ${row.lead}`);
    kick();
    return row;
  }
}

export interface PassDeps {
  readonly runs: Pick<RunStore, 'get'>;
  readonly books: Pick<BookStore, 'read'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly tries: Pick<Tries, 'land'>;
}

/** What only GitHub can still show, in one sentence; empty when there is nothing. */
const afterThePush = (plan: Pick<ReadPlan, 'goals' | 'checks' | 'onGitHub'>): string => {
  if (plan.onGitHub.length === 0) return '';
  const only = shownOnlyOnGitHub(plan);
  const goals = only.length === 0 ? '' : ` Only they can show ${only.join(', ')}, so nothing here has shown it yet.`;
  return ` Must be green on GitHub after the push: ${plan.onGitHub.map(check => check.name).join(', ')}.${goals}`;
};

/** Twelve letters are enough for git, and the 28 saved leave room for what GitHub still has to show. */
const pickOf = (sha: string): string => `\`git cherry-pick ${sha.slice(0, 12)}\``;

/** Where a pass of this loop lives, read at any later time: never on the lead's own branch by itself, and always kept under its own ref. */
export const besideWords = (sha: string): string => `Beside your branch, not on it, until you take it: ${pickOf(sha)}.`;

/**
 * What the lead is told of a pass: THE commit, where it stands and what is still theirs to do. `undefined`: not a pass of this loop.
 * The task's note keeps all of it; the message is cut at 300 letters (`forLead`), so what the lead must DO stands first.
 */
export const passWords =
  (deps: PassDeps): PassWords =>
  async (entry, sha, board) => {
    const book = await deps.books.read(entry.task);
    const ours = book.tries.some(each => each.generation === entry.generation && each.sha === sha);
    const run = await deps.runs.get(entry.task);
    if (!ours || run === undefined) return undefined;
    const landed = await deps.tries.land(
      { task: run.task, generation: entry.generation, lead: run.lead, folder: run.config.folder },
      sha,
    );
    const facts = await deps.board.facts(entry.task);
    const plan = facts === undefined ? undefined : planOf(facts);
    const pick = pickOf(sha);
    const [take, where] = !landed.ok
      ? [
          pick,
          ` It could not be put on its own branch (${landed.error}): it is kept under \`${commitRef({ task: run.task, generation: entry.generation }, sha)}\`.`,
        ]
      : landed.value.standsElsewhere !== undefined
        ? [
            pick,
            ` The branch ${landed.value.branch} has gone on past it already and is left as it is: it is kept under \`${landed.value.standsElsewhere.ref}\`.`,
          ]
        : [`\`git merge --ff-only ${landed.value.branch}\` or ${pick}`, ''];
    // Only that somebody read it: whoever takes this commit must know that nothing ran on it.
    const unchecked =
      plan?.ok === true && plan.value.checks.length === 0 ? ' No check was run on it, a reviewer only read it.' : '';
    const moved = board.moved
      ? 'The task is built.'
      : board.reason === TINY_MOVES
        ? `The loop does not move the task: ${TINY_MOVES}.`
        : `NOT built (${clip(board.reason ?? 'the Board said no', 50)}): move it yourself.`;
    return `The loop passed (round ${String(entry.round)}). Take its ONE commit: ${take}.${unchecked} ${moved} Nothing is pushed: push ONCE, after the last plan.${plan?.ok === true ? afterThePush(plan.value) : ''}${where}`;
  };
