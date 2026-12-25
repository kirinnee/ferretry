/**
 * PUTTING A TASK ON THE REBUILD LOOP, and the words of its pass. Who may start it and what the task must be are today's rules
 * (`../rounds/runs-service.ts`); what is NOT refused here is anything the owner already said yes to: a check that only GitHub runs is
 * named with the pass, and with fewer reviewer runtimes than wanted each area is read by those that are there.
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  type RebuildSettings,
  type RoundRunRow,
  type RoundStartRequest,
  RoundStartRequestSchema,
  RoundTaskSchema,
} from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { type LoopCaller, callerKey } from '../caller.ts';
import type { RoundBoard, RoundCommands, RoundLimits, TaskFacts } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import { clip } from '../rounds/lead-words.ts';
import { LoopsStoreError } from '../store.ts';
import type { BookStore } from './book-store.ts';
import { type ReadPlan, planOf, shownOnlyOnGitHub } from './plan.ts';
import { commitRef } from './tries.ts';
import type { LoopChoice, LoopElsewhere, LoopFerrets, Tries } from './ports.ts';

export interface StartDeps {
  readonly runs: RunStore;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly choice: LoopChoice;
  readonly ferrets: Pick<LoopFerrets, 'leadStanding' | 'missing'>;
  readonly limits: Pick<RoundLimits, 'gate'>;
  readonly commands: Pick<RoundCommands, 'reaches'>;
  readonly settings: (project: string) => RebuildSettings;
  readonly nowMs: () => number;
  readonly kick: () => void;
}

const refused = (status: 400 | 403 | 404 | 409 | 422 | 503, code: string, words: string): ApiError =>
  new ApiError(status, words, code);

export class RebuildStart {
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

  /** Whether a new run of this task is this loop's: what the project's file, else the machine's, says. */
  async wanted(rawTask: string): Promise<boolean> {
    return this.deps.settings((await this.facts(rawTask)).project).engine === 'rebuild';
  }

  async start(caller: LoopCaller, requestId: string, rawTask: string, body: RoundStartRequest): Promise<RoundRunRow> {
    const { runs, choice, ferrets, limits, commands, nowMs, kick } = this.deps;
    const facts = await this.facts(rawTask);
    const { task, project } = facts;
    const request = RoundStartRequestSchema.parse(body);
    const lead = caller.kind === 'owner' ? request.lead : caller.ferret;
    if (lead === undefined) throw refused(422, 'invalid', 'the owner names the lead with --lead <ferret>');
    if (caller.kind === 'ferret' && request.lead !== undefined && request.lead !== caller.ferret)
      throw refused(403, 'forbidden', 'a ferret starts a loop only under itself: leave --lead out');
    if (caller.kind === 'ferret' && facts.holder !== caller.ferret)
      throw refused(
        403,
        'forbidden',
        `${task} is held by ${facts.holder ?? 'nobody'}: only its holder starts its loop`,
      );
    const standing = await ferrets.leadStanding(lead);
    if (standing === 'unknown')
      throw refused(503, 'unavailable', 'the daemon is still loading its ferrets: try again in a few seconds');
    if (standing === 'gone') throw refused(422, 'invalid', `the lead ${lead} does not exist`);
    if (facts.kind !== 'make')
      throw refused(
        422,
        'invalid',
        `${task} is a ${facts.kind ?? 'task the board’s work lanes do not know'}: a loop builds make tasks`,
      );
    if (facts.stage !== 'work')
      throw refused(422, 'invalid', `${task} is in ${facts.stage ?? 'no stage'}: a loop runs in the work stage`);
    // Asked also for a run that goes on: a no ends that one at its next look, so to answer "it runs" would be untrue.
    const loop = await choice.loopOf(task).catch((error: unknown) => {
      throw refused(503, 'unavailable', `the Board could not be read: ${String(error)}`);
    });
    if (loop === 'no')
      throw refused(
        422,
        'invalid',
        `${task} is to be built without a loop: build it, run its checks and give the result. If it shall have a loop after all: ${SHOWN_COMMANDS.taskLoop(task)} (if the owner had said no, or read or approved its plan: ask the owner first, then add --said "<the owner's exact words>")`,
      );
    const plan = planOf(facts);
    const problems = plan.ok ? [] : [...plan.error];
    if (!commands.reaches(lead, request.folder))
      problems.push(`${request.folder} is not ${lead}'s work folder or inside it`);
    const { builder, reviewers, verifier } = request.runtimes;
    const missing = await ferrets.missing([builder, ...reviewers, ...(verifier === undefined ? [] : [verifier])]);
    if (missing.length > 0) problems.push(`there is no runtime ${missing.join(', ')} on this computer`);
    if (problems.length > 0) throw refused(422, 'invalid', `${task} cannot start its loop: ${problems.join('; ')}`);
    const gate = await limits.gate(project);
    if (!gate.open) throw refused(409, 'conflict', `no loop may start now: ${gate.reason}`);

    const { lead: _lead, ...config } = request;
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
export const besideWords = (sha: string): string =>
  `Beside your branch, not on it, until you take it: ${pickOf(sha)}.`;

/**
 * What the lead is told of a pass: THE commit, where it stands and what is still theirs to do. `undefined`: not a pass of this loop.
 * The task's note keeps all of it; the message is cut at 300 letters (`forLead`), so what the lead must DO stands first.
 */
export const passWords =
  (deps: PassDeps): LoopElsewhere['passWords'] =>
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
      : `NOT built (${clip(board.reason ?? 'the Board said no', 50)}): move it yourself.`;
    return `The loop passed (round ${String(entry.round)}). Take its ONE commit: ${take}.${unchecked} ${moved} Nothing is pushed: push ONCE, after the last plan.${plan?.ok === true ? afterThePush(plan.value) : ''}${where}`;
  };
