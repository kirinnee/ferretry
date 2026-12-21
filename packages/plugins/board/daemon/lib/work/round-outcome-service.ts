/**
 * THE ROUND OUTCOME (Work wiring): what the board does when the loops runner tells it how a run ended. Two writes, each the
 * board's own task write (`WorkHost.write`) deciding through part A's table (`stagedWork`), so the stamp, the `card.moving` ask
 * and the change feed are the board's and not a second copy of them:
 *
 * - `passed`: the judge passed a make task, so it goes `work → built` by the same rules as any move (its open waits, its deadline).
 *   The pass names the approved spec VERSION the run was judged against; a task that holds another version (or none approved) is
 *   REFUSED, in words, and stays at work: a spec replaced while the verdicts were in is never built on the old words.
 * - `tripped`: the breaker stopped the run, so the task goes `work → stalled` with an OWNER HOLD (`work.ownerHold`) that only the
 *   owner's disposition clears. The planner never resumes it and a new round start is refused while it stands (it is not at work).
 *   A trip for the deadline is the deadline sweep's to write (`failed`): this write answers it, and writes nothing for it.
 *
 * Each is idempotent by the task's own stage. A refusal is an ANSWER (a `BoardError` the port turns into a refusal sentence: the
 * lead moves the task by hand); anything else thrown is the board being unavailable, and the caller asks again. The caller is the
 * daemon (the loops plugin through the board port): it needs no standing on the task, because it decides nothing; the board does.
 */
import { InstantSchema } from '@ferretry/std';
import {
  type RoundMoved,
  type RoundPass,
  RoundPassSchema,
  type RoundTrip,
  RoundTripSchema,
  type Task,
  type TaskId,
  type WorkBlock,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { withEvent } from '../board/task-actions.ts';
import { pastDeadline } from './deadline.ts';
import { waitingOn } from './dependencies.ts';
import { stagedWork } from './stage-rules.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import type { WorkTask } from './to-scheduler.ts';

const DAEMON: BoardCaller = { kind: 'daemon' };

/** Where a built task stands: the pass is already recorded, whoever recorded it. */
const BUILT_STAGES: readonly string[] = ['built', 'proven', 'done'];

const invalid = (message: string): BoardError => new BoardError('invalid', message);

export class RoundOutcomeService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
  ) {}

  /** The judge passed `id` on `told.sha` under spec version `told.specVersion`: built, or the sentence that says why not. */
  async passed(id: TaskId, told: RoundPass): Promise<RoundMoved> {
    const parsed = RoundPassSchema.safeParse(told);
    if (!parsed.success) throw invalid(`the pass is not one the board reads: ${parsed.error.message.slice(0, 200)}`);
    const pass = parsed.data;
    const moved = await this.host.write<{ readonly answer: RoundMoved; readonly written: Task | null }>(
      id,
      async current => {
        const held = this.requireTask(current, id);
        const work = held.work;
        if (work.kind !== 'make') throw invalid(`&${id} is a ${work.kind} task: only a make task is built by rounds`);
        if (BUILT_STAGES.includes(work.stage))
          return { task: null, result: { answer: { outcome: 'already', stage: work.stage }, written: null } };
        if (work.stage !== 'work')
          throw invalid(`&${id} is at ${work.stage}: the rounds pass only a task at work, and it stays there`);
        const spec = work.spec;
        if (spec?.approved === undefined)
          throw invalid(`&${id} holds no approved spec: a pass is judged against an approved one, so nothing is built`);
        if (spec.version !== pass.specVersion)
          throw invalid(
            `the rounds judged spec version ${String(pass.specVersion)}, and &${id} holds version ${String(spec.version)} now: a pass for a spec that was replaced builds nothing`,
          );
        const now = this.ports.clock.now();
        if (pastDeadline(held as WorkTask, InstantSchema.parse(now)))
          throw invalid(`&${id}'s deadline has passed: it fails, it is not built`);
        const reason = `the rounds passed on ${pass.sha.slice(0, 10)} (spec version ${String(pass.specVersion)})`;
        const decided = stagedWork(held, { stage: 'built', reason }, now, await waitingOn(held, this.ports));
        if (!decided.ok) throw new BoardError(decided.error.code, decided.error.message);
        const { work: nextWork, from, to } = decided.value;
        const written = this.ports.valid(
          withEvent(
            { ...held, work: nextWork, laneId: workLaneOfTask({ work: nextWork, assignee: held.assignee }) },
            { type: 'staged', from, to, reason, lane: workLaneOfTask({ work: nextWork, assignee: held.assignee }) },
            { now, actor: await this.ports.actorOf(DAEMON) },
          ),
        );
        return { task: written, result: { answer: { outcome: 'moved', stage: to }, written } };
      },
    );
    if (moved.written !== null) await this.host.afterWrite(DAEMON, moved.written, [moved.written.projectId]);
    return moved.answer;
  }

  /** The breaker tripped `id`: stalled with an owner hold, or (for the deadline) answered and left to the deadline sweep. */
  async tripped(id: TaskId, told: RoundTrip): Promise<RoundMoved> {
    const parsed = RoundTripSchema.safeParse(told);
    if (!parsed.success) throw invalid(`the trip is not one the board reads: ${parsed.error.message.slice(0, 200)}`);
    const trip = parsed.data;
    const moved = await this.host.write<{ readonly answer: RoundMoved; readonly written: Task | null }>(
      id,
      async current => {
        const held = this.requireTask(current, id);
        const work = held.work;
        if (trip.stage === 'failed') {
          if (work.stage === 'failed')
            return { task: null, result: { answer: { outcome: 'already', stage: 'failed' }, written: null } };
          throw invalid(
            `&${id} is at ${work.stage}: a task fails only when the Board's own deadline sweep finds its deadline passed, and it does on its next pass`,
          );
        }
        if (work.stage === 'stalled' && work.ownerHold !== undefined)
          return { task: null, result: { answer: { outcome: 'already', stage: 'stalled' }, written: null } };
        if (work.stage !== 'work')
          throw invalid(`&${id} is at ${work.stage}: the breaker stalls only a task at work, and it stays there`);
        const now = this.ports.clock.now();
        const reason = trip.words;
        const decided = stagedWork(held, { stage: 'stalled', reason }, now);
        if (!decided.ok) throw new BoardError(decided.error.code, decided.error.message);
        const { from, to } = decided.value;
        const nextWork: WorkBlock = {
          ...decided.value.work,
          ownerHold: { by: 'rounds', ask: trip.ask, since: now, words: trip.words },
        };
        const lane = workLaneOfTask({ work: nextWork, assignee: held.assignee });
        const written = this.ports.valid(
          withEvent(
            { ...held, work: nextWork, laneId: lane },
            { type: 'staged', from, to, reason, lane },
            { now, actor: await this.ports.actorOf(DAEMON) },
          ),
        );
        return { task: written, result: { answer: { outcome: 'moved', stage: to }, written } };
      },
    );
    if (moved.written !== null) await this.host.afterWrite(DAEMON, moved.written, [moved.written.projectId]);
    return moved.answer;
  }

  private requireTask(current: Task | undefined, id: TaskId): Task {
    if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    return current;
  }
}
