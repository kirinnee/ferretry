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
 * A pass is admitted exactly as a move to built is (`admitted`: the dependency section, the pending clash settle), with the spec
 * version checked inside the same guarded task write: there is no second path to built. A trip is idempotent by its own durable
 * identity (its key, kept on the task as `roundTrips`): applying it twice is one effect, and after the owner's disposition a replay
 * changes nothing. A task already stalled for capacity takes the owner hold for the current trip. A pass is idempotent by the stage. A refusal is an ANSWER (a `BoardError` the port turns into a refusal sentence: the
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
  TRIPS_KEPT,
  type TaskId,
  type WorkBlock,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { queueMoved } from '../board/queue-view.ts';
import { withEvent } from '../board/task-actions.ts';
import { pastDeadline } from './deadline.ts';
import { waitingOn } from './dependencies.ts';
import { admitted } from './stage-admission.ts';
import { stagedWork } from './stage-rules.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import type { WorkTask } from './to-scheduler.ts';
import { unreadFields } from './unread-fields.ts';

const DAEMON: BoardCaller = { kind: 'daemon' };

/** Where a built task stands: the pass is already recorded, whoever recorded it. */
const BUILT_STAGES: readonly string[] = ['built', 'proven', 'done'];

const invalid = (message: string): BoardError => new BoardError('invalid', message);

/** Canonical keys are parsed at the contract boundary. Bigints preserve ordering even at the key's size limit. */
const tripPosition = (key: string): readonly [bigint, bigint] => {
  const parts = key.split(':');
  return [BigInt((parts[2] as string).slice(1)), BigInt(parts[3] as string)];
};

export class RoundOutcomeService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
  ) {}

  /** The judge passed `id` on `told.sha` under spec version `told.specVersion`: built, or the sentence that says why not. */
  async passed(id: TaskId, told: RoundPass): Promise<RoundMoved> {
    const parsed = RoundPassSchema.safeParse(told);
    if (!parsed.success) throw invalid(`the board cannot read the pass: ${unreadFields(parsed.error)}`);
    const pass = parsed.data;
    let queued = false;
    // A move to built reads the STORED clash waits: it is admitted by the stage service's own admission (the dependency section, and
    // the queue settled first when a write there left it owed), so a pass can never be built on waits the queue has not stored yet.
    const write = async (inSection: boolean) =>
      await this.host.write<{ readonly answer: RoundMoved; readonly written: Task | null }>(
        id,
        async current => {
          const held = this.requireTask(current, id);
          const work = held.work;
          if (work.kind !== 'make') throw invalid(`&${id} is a ${work.kind} task: only a make task is built by rounds`);
          if (BUILT_STAGES.includes(work.stage)) {
            // Built before the pass arrived (a merge, the owner): the pass is still a pass, so the mark is kept for the version it judged.
            if (work.spec?.version === pass.specVersion)
              await this.mark(id, pass, this.ports.clock.now()).catch(() => undefined);
            return { task: null, result: { answer: { outcome: 'already', stage: work.stage }, written: null } };
          }
          if (work.stage !== 'work')
            throw invalid(`&${id} is at ${work.stage}: the rounds pass only a task at work, and it stays there`);
          const spec = work.spec;
          if (spec?.approved === undefined)
            throw invalid(
              `&${id} holds no approved spec: a pass is judged against an approved one, so nothing is built`,
            );
          if (spec.version !== pass.specVersion)
            throw invalid(
              `the rounds judged spec version ${String(pass.specVersion)}, and &${id} holds version ${String(spec.version)} now: a pass for a spec that was replaced builds nothing`,
            );
          const now = this.ports.clock.now();
          if (pastDeadline(held as WorkTask, InstantSchema.parse(now)))
            throw invalid(`&${id}'s deadline has passed: it fails, it is not built`);
          // The mark comes BEFORE the move: a pass refused by a wait still counts, so the lead may move the task by hand when the wait is over.
          // A mark that cannot be written never stops a pass that moves the task (the pass is the proof); it throws only when a wait refused the move,
          // so the pass is asked again and the mark is not lost.
          const markFailed = await this.mark(id, pass, now).then(
            () => undefined,
            (error: unknown) => ({ error }),
          );
          const reason = `the rounds passed on ${pass.sha.slice(0, 10)} (spec version ${String(pass.specVersion)})`;
          const decided = stagedWork(held, { stage: 'built', reason }, now, await waitingOn(held, this.ports));
          if (!decided.ok) {
            if (markFailed !== undefined) throw markFailed.error;
            throw new BoardError(decided.error.code, decided.error.message);
          }
          const { work: nextWork, from, to } = decided.value;
          const written = this.ports.valid(
            withEvent(
              { ...held, work: nextWork, laneId: workLaneOfTask({ work: nextWork, assignee: held.assignee }) },
              { type: 'staged', from, to, reason, lane: workLaneOfTask({ work: nextWork, assignee: held.assignee }) },
              { now, actor: await this.ports.actorOf(DAEMON) },
            ),
          );
          queued = queueMoved(held, written);
          return { task: written, result: { answer: { outcome: 'moved', stage: to }, written } };
        },
        undefined,
        undefined,
        inSection,
      );
    const moved = await admitted(this.ports, this.host, true, write);
    if (queued) await this.host.settleAfterWrite();
    if (moved.written !== null) await this.host.afterWrite(DAEMON, moved.written, [moved.written.projectId]);
    return moved.answer;
  }

  /** Records that a round passed `id` for the spec version it judged (idempotent; a failure throws, so the pass is asked again). */
  private async mark(id: TaskId, pass: RoundPass, at: string): Promise<void> {
    await this.ports.reviews.mark(id, { specVersion: pass.specVersion, sha: pass.sha, at });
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
    // A loop that passed has moved its task on already, so its end is said wherever the task stands now.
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

  /** The breaker tripped `id`: stalled with an owner hold, or (for the deadline) answered and left to the deadline sweep. */
  async tripped(id: TaskId, told: RoundTrip): Promise<RoundMoved> {
    const parsed = RoundTripSchema.safeParse(told);
    if (!parsed.success) throw invalid(`the board cannot read the trip: ${unreadFields(parsed.error)}`);
    const trip = parsed.data;
    const moved = await this.host.write<{ readonly answer: RoundMoved; readonly written: Task | null }>(
      id,
      async current => {
        const held = this.requireTask(current, id);
        if (!trip.ask.startsWith(`loops.trip:${id}:`)) throw invalid('the trip question names another task');
        const work = held.work;
        if (trip.stage === 'failed') {
          if (work.stage === 'failed')
            return { task: null, result: { answer: { outcome: 'already', stage: 'failed' }, written: null } };
          throw invalid(
            `&${id} is at ${work.stage}: a task fails only when the Board's own deadline sweep finds its deadline passed, and it does on its next pass`,
          );
        }
        // The newest applied trip is a durable high-water mark: even an evicted older key cannot reinstate an owner hold.
        const newest = work.roundTrips?.at(-1);
        if (newest !== undefined) {
          const [generation, round] = tripPosition(trip.ask);
          const [heldGeneration, heldRound] = tripPosition(newest);
          if (generation < heldGeneration || (generation === heldGeneration && round <= heldRound))
            return { task: null, result: { answer: { outcome: 'already', stage: work.stage }, written: null } };
        }
        // A task stalled for capacity (or for an older trip) is not moved: it takes the owner hold for THIS trip, and stays stalled.
        if (work.stage !== 'work' && work.stage !== 'stalled')
          throw invalid(`&${id} is at ${work.stage}: the breaker stalls only a task at work, and it stays there`);
        const now = this.ports.clock.now();
        const reason = trip.words;
        const decided = work.stage === 'stalled' ? undefined : stagedWork(held, { stage: 'stalled', reason }, now);
        if (decided !== undefined && !decided.ok) throw new BoardError(decided.error.code, decided.error.message);
        const from = decided === undefined ? 'stalled' : decided.value.from;
        const to = 'stalled' as const;
        const nextWork: WorkBlock = {
          ...(decided === undefined ? work : decided.value.work),
          ownerHold: { by: 'rounds', ask: trip.ask, since: now, words: trip.words },
          roundTrips: [...(work.roundTrips ?? []), trip.ask].slice(-TRIPS_KEPT),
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
