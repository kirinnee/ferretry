/**
 * THE ROUND OUTCOME (Work wiring): what the board does when the loops runner tells it that a run passed: it keeps that somebody else looked at the
 * work (`reviews.json`), for the spec VERSION the run was judged against. A pass for another version, or for a plan nobody said yes to, is refused in
 * words. IT MOVES NO TASK: the lead hears of a pass and of a stop from the loop itself, and says where the task goes. A refusal is an ANSWER (a
 * `BoardError` the port turns into a refusal sentence); anything else thrown is the board being unavailable, and the caller asks again.
 */
import {
  type RoundMoved,
  type RoundPass,
  RoundPassSchema,
  type TaskId,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import { unreadFields } from './unread-fields.ts';

const invalid = (message: string): BoardError => new BoardError('invalid', message);

export class RoundOutcomeService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
  ) {}

  /** The judge passed `id` on `told.sha` under spec version `told.specVersion`: that is kept, once however often it is told. It answers where the task stands. */
  async passed(id: TaskId, told: RoundPass): Promise<RoundMoved> {
    const parsed = RoundPassSchema.safeParse(told);
    if (!parsed.success) throw invalid(`the board cannot read the pass: ${unreadFields(parsed.error)}`);
    const pass = parsed.data;
    const task = await this.ports.store.get(id);
    if (task === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    const { kind, spec } = task.work;
    if (kind !== 'make') throw invalid(`&${id} is a ${kind} task: only a make task has rounds`);
    if (spec?.approved === undefined)
      throw invalid(`&${id} holds no approved spec: a pass is judged against an approved one`);
    if (spec.version !== pass.specVersion)
      throw invalid(
        `the rounds judged spec version ${String(pass.specVersion)}, and &${id} holds version ${String(spec.version)} now`,
      );
    await this.ports.reviews.mark(id, { specVersion: pass.specVersion, sha: pass.sha, at: this.ports.clock.now() });
    return { outcome: 'already', stage: task.work.stage };
  }

  /**
   * Loops says which tasks have a round run now (the whole set). The set is kept, then every task at `work` has its lane looked at against
   * it, so a task whose run began stands under Doing and one whose run ended goes back; a restart, a money stop and a drop need no special
   * case because the set is the truth. A lane change the Board refuses (a hold on the move) is left for the next tick.
   */
  async running(tasks: readonly TaskId[]): Promise<void> {
    const runs = this.ports.rounds;
    if (runs === undefined) return;
    // The first set since a start is held against every task at work: a loop may have ended while nobody was told.
    const first = runs.settling();
    const changed = new Set(runs.replace(tasks));
    // Its lead may have moved the task on already, so its end is said wherever the task stands now.
    for (const id of changed) if (!runs.has(id)) await this.ports.markLoop?.(id, false);
    for (const held of await this.ports.store.workAt(['work'])) {
      if (first || runs.has(held.id)) await this.ports.markLoop?.(held.id, runs.has(held.id));
      const lane = workLaneOfTask({ work: held.work, assignee: held.assignee, onRounds: runs.has(held.id) });
      if (lane === held.laneId) continue;
      await this.host
        .write(held.id, async current => {
          if (current === undefined || current.work.stage !== 'work') return { task: null, result: undefined };
          const next = workLaneOfTask({
            work: current.work,
            assignee: current.assignee,
            onRounds: runs.has(current.id),
          });
          return next === current.laneId
            ? { task: null, result: undefined }
            : { task: this.ports.valid({ ...current, laneId: next }), result: undefined };
        })
        .catch((error: unknown) => {
          if (!(error instanceof BoardError)) throw error;
        });
    }
  }
}
