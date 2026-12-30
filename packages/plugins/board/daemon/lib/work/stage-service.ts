/**
 * THE WORK SERVICE: the two writes that give a task its Work shape and move it (Work wiring E2) — `triage` writes a triage
 * record, `move` moves a task to another stage — over the board's own ports and nothing else.
 *
 * It owns no rule. `stage-rules.ts` decides what a record or a move gives the task (calling part A's `phaseContextOf`,
 * `moveTo`, `routeAfterTriage`); this file reads the stored task, asks authority, makes the child a route calls for, and
 * hands the decision to the board's one task write, so the stamp, the `card.moving` ask and the change feed are the
 * board's own and not a second copy of them.
 *
 * - **Authority is the board's `move`**: the owner, the task's owner ferret, a lead above it, or the ferret holding it. A
 *   helper never triages (that is its lead's call); it moves only a task it holds, like any other move.
 * - **A hold is a recorded fact** (`holds.ts`): what keeps a task at triage or out of spec is read from the children's stored
 *   origin and the tasks discovery stored as fanned into, never from a dependency edge a person can delete.
 * - **A replay answers what the stamped write answered**: the response is built INSIDE the write and stored in the request's
 *   own row in the same transaction as the mutation, and every answer (the first request's too, and a replay's, sequential or
 *   concurrent) is that stored response, never a fresh read of a task a later write may have moved; a twin that commits
 *   between the probe and the write is answered by probing again.
 * - **An archived project takes no Work write**: the board's one task write refuses it before deciding a change.
 * - **A route's child is stored BY the parent's own write**: the record, the child and the parent's wait on it are one
 *   store transaction after every check has run, so a refusal (or a crash) leaves no child, and a retry of the same
 *   request is answered from the first write's stored answer.
 */
import { topicReference } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import {
  askedAtNote,
  type BoardDependency,
  type BoardProjectId,
  CardCreateRequestSchema,
  type CardStage,
  type Task,
  type TaskId,
  type TriageRecord,
  type TaskResponse,
  WorkMoveResponseSchema,
  type WorkBlock,
  type WorkHoldChoice,
  type WorkHoldRequest,
  type WorkMoveResponse,
  type WorkStageRequest,
  type WorkTriageRequest,
  formatTaskRef,
  namedOnNote,
  putOnNote,
  isPlanOwed,
  isTerminalStage,
  kindOfUntil,
  MAX_TASK_NOTE_LENGTH,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller, BoardStanding } from '../board/authority.ts';
import { BoardError, BoardUnavailableError } from '../board/errors.ts';
import { BoardIndex } from '../board/graph.ts';
import { helperRefusal, NO_HELPERS } from '../board/helper-limits.ts';
import type { BoardThreads, BoardWrite, WriteOptions, WriteStamp } from '../board/ports.ts';
import { queueMoved } from '../board/queue-view.ts';
import { type FollowUps, heldThenFollowed } from '../board/section-followups.ts';
import { type BoardServiceDependencies, DEPENDENCY_SECTION } from '../board/service.ts';
import { newTask, requireStanding, withEvent } from '../board/task-actions.ts';
import { askedLater, FIRST_MESSAGE, type HisMessage, isHeldReady } from '../board/held-ready.ts';
import { MAX_ASK_LENGTH } from '../board/ferret-tasks.ts';
import { isBornTitle } from '../board/task-title.ts';
import { workingIndex, writeStamp } from '../board/working-index.ts';
import { defaultFreedBy } from './blocks.ts';
import { cycleCheck } from './blocks-service.ts';
import { type Waiting, waitingOn } from './dependencies.ts';
import { type Holds, holdsOf } from './holds.ts';
import { endOf } from './no-review-service.ts';
import {
  asPart,
  changedUnasked,
  changedUnaskedSentence,
  isQuick,
  isUntriaged,
  quickRecord,
  quickStart,
  quickStartRefusal,
} from './quick-path.ts';
import {
  chainOf,
  discoveryPromotion,
  planPromotion,
  holdSentence,
  type PartOf,
  partOf,
  readyForTriage,
  heldAbove,
  heldAboveSentence,
  isTinyReady,
  tinyPromotion,
  waitsSentence,
} from './triage-first.ts';
import { lessThanTheWish, recordOf } from './triage-given.ts';
import { withAnswer } from './answer-rules.ts';
import { admitted } from './stage-admission.ts';
import { claimedGo } from './owner-go.ts';
import { backToTriage, GREW_REASON, isTinyAtWork } from './outgrown.ts';
import { type NamedTopics, requireTopic, topicTaken } from './threads.ts';
import type { LoopDecisions } from './loop-decisions.ts';
import { neverTinyBeside } from './never-small.ts';
import { besideUnread, heldToTheFour, neverTinyRefusal } from './never-tiny.ts';
import { type CourseRead, courseUnreadWords } from './course.ts';
import { type ReviewMarks, reviewStandingOf } from './review-marks.ts';
import type { RoundRuns } from './round-runs.ts';
import { freeSpecDecision } from './spec-rules.ts';
import { type Correction, correctedWork, roadTo } from './stage-correction.ts';
import { isFinished, isPhase, rank, standsAt } from './step-back.ts';
import {
  NEEDS_UNBLOCKED,
  stagedWork,
  triageChildOf,
  triagedWork,
  type TriageChild,
  type TriagedWork,
  type WorkRefusal,
} from './stage-rules.ts';

/** The block kind of every wait a parent holds on what its triage or discovery made (frees when that task is done). */
const WORK_WAIT_KIND = 'done-after';

/**
 * What the Work service takes from the board service: the one task write (stamped, `card.moving` asked, the move told),
 * the standing a caller has on a task, the task as a view, and what follows a committed write. `BoardService` is one.
 */
export interface WorkHost {
  write<T>(
    id: TaskId,
    decide: (current: Task | undefined, reserved: readonly TaskId[]) => Promise<BoardWrite<T>>,
    stamp?: WriteStamp,
    options?: WriteOptions,
    inSection?: boolean,
  ): Promise<T>;
  /** Settles the board's clash queue (it takes the dependency section itself: never call it from inside one). */
  settleAfterWrite(): Promise<void>;
  /** Inside the dependency section: settles the queue first when a write there left it owed (a refusal if that fails). */
  settlePending(follow: FollowUps): Promise<void>;
  /** The task as a view; `after` are tasks a write in flight is about to store, which the view reads instead of the stored rows. */
  view(id: TaskId, after?: readonly Task[]): Promise<TaskResponse>;
  standing(caller: BoardCaller, task: Task): Promise<BoardStanding>;
  afterWrite(caller: BoardCaller, task: Task, projects: readonly BoardProjectId[], anchor?: boolean): Promise<void>;
}

/** The board's ports the Work service reads; the same objects the board service was built with. */
export type WorkPorts = Pick<
  BoardServiceDependencies,
  'store' | 'clock' | 'names' | 'machineId' | 'helpers' | 'serial' | 'archived'
> & {
  /** The refusal-or-task check the board applies to every task it stores (`CardSchema`). */
  readonly valid: (task: Task) => Task;
  /** The actor a caller is recorded as. */
  readonly actorOf: (caller: BoardCaller) => Promise<Task['createdBy']>;
  /** Which tasks a round passed: read by a ferret's move to built, written by the rounds' pass. */
  readonly reviews: ReviewMarks;
  /** Whoever takes part in a task beside its own ferret: asked before a FERRET calls it built. Absent: nobody. */
  readonly course?: Pick<CourseRead, 'hold'>;
  /** Which tasks have a round run now (`round-runs.ts`): the lane of a task at work. Absent in a board with no Loops. */
  readonly rounds?: RoundRuns;
  /** Loop or no loop as an older build kept it (`loops.json`): nothing asks for it any more. */
  readonly loops?: LoopDecisions;
  /** Says a line in the history of a task that waited on one that went back: by the board, as a note. Absent: nobody says it. */
  readonly note?: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly warn?: (message: string) => void;
  /** Refuses a ferret's move past a design that waits for the owner or was never agreed (`design-rules.ts`). Absent: no designs here. */
  readonly designGo?: (task: Task, to: CardStage, said: boolean) => Promise<void>;
  /** What the owner wrote to the ferret of a first message's task since it was made, oldest first: added to its ask at the triage. Absent: nothing. */
  readonly laterWords?: (task: Task) => Promise<readonly HisMessage[]>;
  /** The caller's own open topics, for `--topic`. Absent: a triage that names one is refused. */
  readonly threads?: BoardThreads;
  /** The open topics a ferret did not raise, for `--topic` when the owner's own message names one. Absent: only its own can be named. */
  readonly olderTopics?: NamedTopics;
  /** What the owner wrote beside a "Build it" that may be about this task (`besideWarning`), from `since` on. Absent: nobody looks. A read that fails throws. */
  readonly beside?: (task: Task, since?: string) => Promise<string | undefined>;
  /** Writes into the task's history that a loop took it, or that its loop ended (`loop-stands.ts`). Absent: nothing is written. */
  readonly markLoop?: (task: TaskId, runs: boolean) => Promise<void>;
};

/** The task with the owner's words beside their press: what `neverTiny` has to read as well. Words that cannot be read are left out: only a TINY task is held then ({@link WorkService}). */
export const withBeside = async (
  task: Task,
  ports: Pick<WorkPorts, 'beside'>,
): Promise<Task & { readonly beside?: string | undefined }> => ({
  ...task,
  beside: await ports.beside?.(task).catch(() => undefined),
});
/** What each choice on a stop the rounds made is called in the task's history. */
const HOLD_LABELS: Readonly<Record<WorkHoldChoice, string>> = {
  'more-rounds': 'more rounds',
  'new-spec': 'new spec',
  drop: 'drop',
};

const refusal = (failed: WorkRefusal): BoardError => new BoardError(failed.code, failed.message);

/** What a write stores in its request's row, in the same transaction as the mutation: the response the caller was given. */
const StoredAnswerSchema = z.object({ response: WorkMoveResponseSchema });

/**
 * The wait a fan-out may reuse: a `done-after` on the child that nobody overrode and whose freeing event is the kind's own.
 * Any other wait on the same child (another kind, an owner's override, another event) is a different fact and stays as it is.
 */
const equivalentWait = (dependency: BoardDependency): boolean =>
  dependency.until === WORK_WAIT_KIND &&
  dependency.override === undefined &&
  (dependency.freedBy === undefined || dependency.freedBy === defaultFreedBy(WORK_WAIT_KIND));

/** The live wait `task` holds on `on` (an entry an older build marked freed is history, so it is no wait). */
const heldWait = (task: Task, on: TaskId): BoardDependency | undefined =>
  task.dependsOn.find(dependency => dependency.task.id === on && dependency.freedAt === undefined);

/** The plan's own question to the owner, when a ferret says where the task really stands (`SpecService`). */
export interface PlanQuestion {
  /** Before the task leaves its plan: the question is taken back, so no yes goes to a task that stands elsewhere. Throws while the owner is just answering. The answer puts it back, for a move that was not written. */
  leaving(task: Task, caller: BoardCaller, on?: boolean): Promise<() => Promise<void>>;
  /** The task came back to its plan: the owner is asked again when nobody answered, or the yes was used. What the ferret does now, if it has to do something. */
  arrived(id: TaskId, caller: BoardCaller): Promise<string | undefined>;
  /** The task was dropped and stands again: a design that still waits is asked about once more (`DesignService`). What went wrong, if anything did. */
  back?(id: TaskId, caller: BoardCaller): Promise<string | undefined>;
}

/** The request id of one stage on the way to the one that was asked for. */
const hop = (requestId: string | undefined, stage: string): string | undefined =>
  requestId === undefined ? undefined : `${requestId}.${stage}`;

/** The task with the record it begins with, when nobody triaged it: a part of a triaged task, or one that was at work before a triage was asked of everything. */
const quickly = (task: Task, part: PartOf | undefined): Task =>
  task.work.triage !== undefined
    ? task
    : part !== undefined
      ? asPart(task, part)
      : {
          ...task,
          work: {
            ...task.work,
            triage: quickRecord(task.work.kind),
            discovery: task.work.discovery ?? { outcome: null, assumptions: [] },
          },
        };

/** What is still open after a ferret said where a task stands, as its story says it. */
const openNote = (notes: readonly string[], without: readonly string[]): string =>
  openWords(notes, without).slice(0, MAX_TASK_NOTE_LENGTH);

/** What a move left behind: `moved without the owner’s yes to its plan; still open: …`. */
const openWords = (notes: readonly string[], without: readonly string[]): string =>
  [
    ...(without.length === 0 ? [] : [`moved without ${without.join(', and without ')}`]),
    ...(notes.length === 0 ? [] : [`still open: ${notes.join('; ')}`]),
  ].join('; ');

/** Runs a check that refuses; for a lead what is missing is said (`what`) and refuses nothing, also when it cannot be read just now. */
const missing = async (leads: boolean, what: string, check: () => Promise<void>): Promise<readonly string[]> => {
  try {
    await check();
    return [];
  } catch (error) {
    if (!leads || !(error instanceof BoardError || error instanceof BoardUnavailableError)) throw error;
    return [what];
  }
};

const sentence = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}.`;

export class WorkService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
    /** Told when a task a helper holds under his ask could not start after the triage (it waits on another task): to its holder, with why. */
    private readonly startRefused?: (task: Task, holder: string, sentence: string) => Promise<void>,
    /** Asked before a move is written, once the caller may make it, so what the review gate says is true. A throw refuses it; an answer: the owner said to begin without a plan, and what is left to do once that is written. */
    private readonly beforeMove?: (
      id: TaskId,
      request: WorkStageRequest,
      caller: BoardCaller,
      /** The lead of the task asks: nothing but a false word of the owner's is refused. */
      leads: boolean,
    ) => Promise<((task: Task) => Promise<void>) | undefined>,
    /** The owner's open question about the plan, when a ferret moves the task out of its plan or back to it. Absent: nobody is asked anything. */
    private readonly plans?: PlanQuestion,
  ) {}

  /**
   * `fy task triage`: writes the record, and makes what its route calls for. The task stays at `triage`: where it goes next
   * is `route` in the answer, and the move is its own call (`move`).
   *
   * The record, the task its route makes and the parent's wait on it are ONE store write: every check (the record against
   * what the task holds, the lane move, the dependency limit, the schema) runs inside it before anything is stored, so a
   * refusal leaves no child behind.
   */
  async triage(
    id: TaskId,
    request: WorkTriageRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    const given = request.triage;
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(
            caller,
            requestId,
            {
              id,
              triage: given,
              ...(request.title === undefined ? {} : { title: request.title }),
              ...(request.lessRisk === undefined ? {} : { lessRisk: request.lessRisk }),
              ...(request.topic === undefined ? {} : { topic: request.topic }),
            },
            () => (replayed = true),
          );
    // A request this caller already made is answered from the first write, before anything that could have changed since.
    const seen = await this.answerOf(stamp);
    if (seen !== undefined) return this.repeated(seen.answer);
    const planned = await this.orTwin(stamp, async () => {
      const stood = await this.requireTask(id);
      await this.requireMayMove(caller, stood);
      const words = await this.laterWordsOf(stood);
      const ready = readyForTriage(askedLater(stood, words, MAX_ASK_LENGTH));
      if (caller.kind === 'ferret') {
        const refused = await helperRefusal(this.ports.helpers ?? NO_HELPERS, caller.ferret, 'triage tasks');
        if (refused !== null) throw new BoardError('forbidden', refused);
      }
      const judged = recordOf(ready, given, isTinyAtWork(ready));
      if (!judged.ok) throw refusal(judged.error);
      const record = judged.value;
      const back = backToTriage(ready, record);
      const task = back ?? ready;
      if (caller.kind === 'ferret') {
        const never = neverTinyRefusal(
          await this.withBesideOf(task, record),
          record,
          request.title,
          await this.wordsOf(task),
        );
        if (never !== undefined) throw new BoardError('invalid', never);
        const less = lessThanTheWish(task, record);
        if (less !== undefined && request.lessRisk === undefined)
          throw new BoardError(
            'invalid',
            `the wish ${formatTaskRef(task)} came out of was triaged with ${less}: keep that, or say why it is less here: --less-risk "<why>"`,
          );
      }
      const topic = await requireTopic(this.ports.threads, caller, task, request.topic, this.ports.olderTopics);
      // What the record calls for is read once to know whether the write reserves an id; the write judges it again on the task it holds.
      return {
        record,
        words,
        topic,
        grew: back !== undefined,
        child: triageChildOf(task, (await this.judgedTriage(task, record, caller, back !== undefined)).route),
      };
    });
    if ('twin' in planned) return planned.twin;
    const { record, words, topic } = planned.value;
    let queued = false;
    // A triage that may send the task to work reads the STORED clash waits, as every move into work does: it takes the dependency section.
    const promotable = record.kind === 'find-out' || (record.size === 'tiny' && record.risk.level === 'low');
    // archived: refuse (default) — a person's or a ferret's triage of a task on an archived board is turned away, inside this write.
    const write = (inSection: boolean) =>
      this.host.write(
        id,
        async (current, reserved) => {
          const read = this.requireCard(current, id);
          const ready = readyForTriage(askedLater(read, words, MAX_ASK_LENGTH));
          const back = backToTriage(ready, record);
          const held = back ?? ready;
          // Standing is judged on the row this write holds (as `act` does): a ferret reassigned since the read above moves nothing.
          await this.requireMayMove(caller, held);
          // Another write may have put it on a topic, or under a task, since it was read above.
          const taken = topic === undefined ? undefined : topicTaken(held, topic.ref.id);
          if (taken !== undefined) throw new BoardError('invalid', taken);
          const decided = await this.triagedOf(
            topic === undefined ? held : { ...held, topic: topic.ref },
            record,
            caller,
            back !== undefined,
          );
          if (!decided.ok) throw refusal(decided.error);
          // A title somebody set stays, whoever triages: judged on the row as it is stored, for `held` may have the name of a later message.
          const named =
            request.title !== undefined && request.title !== held.title && isBornTitle(read.title, read.ask.text)
              ? { ...held, title: request.title }
              : held;
          const child = triageChildOf(named, decided.value.route);
          if (child?.purpose !== planned.value.child?.purpose)
            throw new BoardError(
              'version-conflict',
              'the task changed while you were writing it; read it again and retry (nothing was written)',
            );
          const now = this.ports.clock.now();
          const actor = await this.ports.actorOf(caller);
          const reservedId = reserved[0];
          const born =
            child === null || reservedId === undefined
              ? []
              : [this.ports.valid(await this.childTask(named, child, reservedId, caller))];
          // The ids a route made are stored on the PARENT's block, the fact its holds are read from: no edit of the child's
          // parent pointer or of an edge can release them.
          const triagedBlock: WorkBlock =
            born.length === 0 ? decided.value.work : { ...decided.value.work, made: born.map(made => made.id) };
          // Tiny, low risk and clear, or a Discovery: it goes to work (the Board marks it quick: no spec step).
          // A ferret that triages a task nobody holds holds it from then on (it shows in Doing, not Ready); a sub-task waits for whoever its lead gives it to.
          const claimer =
            held.assignee === null && held.parent === null && caller.kind === 'ferret' ? caller.ferret : null;
          const begins = claimer === null ? held : { ...held, assignee: claimer };
          const waiting = await waitingOn(held, this.ports);
          const above = (await this.chainOf(held)).slice(1);
          const promotion =
            discoveryPromotion(begins, decided.value, now, waiting) ??
            tinyPromotion(begins, decided.value, now, waiting, above);
          const holder = heldAbove(above);
          const waitsAbove =
            promotion === null && holder !== undefined && isTinyReady({ ...held, work: decided.value.work })
              ? holder
              : undefined;
          if (promotion !== null) await this.ports.designGo?.(held, 'work', false);
          // It needs a plan: from this write on it stands at its spec. Where a design has to be agreed first it stays, and its ferret is told by the move.
          const toPlan =
            promotion === null && waitsAbove === undefined
              ? await this.toItsPlan(held, decided.value, now, waiting)
              : null;
          const begun = promotion ?? toPlan;
          const work: WorkBlock = triagedBlock;
          const assignee = promotion !== null && claimer !== null ? claimer : held.assignee;
          const lane = workLaneOfTask({ work, assignee });
          const returned =
            read.work.stage === held.work.stage
              ? named
              : withEvent(
                  named,
                  {
                    type: 'staged',
                    from: read.work.stage,
                    to: 'triage',
                    reason:
                      back !== undefined
                        ? GREW_REASON
                        : read.work.triage === undefined
                          ? 'it had no triage: it gets one now'
                          : 'triaged again before its plan was written',
                    lane,
                  },
                  { now, actor },
                );
          const titled =
            named === held ? returned : withEvent(returned, { type: 'field-edited', field: 'title' }, { now, actor });
          // What they wrote for the question before is no word for this work (`onHisWord`).
          const newest = words.at(-1);
          const since =
            isHeldReady(held) && newest !== undefined
              ? withEvent(titled, { type: 'note', text: askedAtNote(newest.at) }, { now, actor: { kind: 'daemon' } })
              : titled;
          let written: Task = withEvent(
            { ...since, assignee, work, laneId: lane },
            {
              type: 'triaged',
              kind: decided.value.work.kind,
              size: record.size,
              risk: record.risk.level,
              route: decided.value.route,
              made: born.map(made => made.id),
              lane,
            },
            { now, actor },
          );
          if (topic !== undefined)
            written = withEvent(
              written,
              { type: 'note', text: (topic.named ? namedOnNote : putOnNote)(topicReference(topic.ref.id)) },
              { now, actor: { kind: 'daemon' } },
            );
          if (request.lessRisk !== undefined && lessThanTheWish(held, record) !== undefined)
            written = withEvent(
              written,
              {
                type: 'note',
                text: `less risk than the wish it came out of: ${request.lessRisk}`.slice(0, MAX_TASK_NOTE_LENGTH),
              },
              { now, actor },
            );
          // The parent waits for what its route made: a mitigation or a scoping find-out is finished work or the parent is not.
          for (const made of born) written = this.waitingOn(written, made.id, now, actor);
          if (begun !== null)
            written = withEvent(
              { ...written, work: begun.work, laneId: begun.lane },
              { type: 'staged', from: begun.from, to: begun.to, reason: begun.reason, lane: begun.lane },
              { now, actor },
            );

          const stored = this.ports.valid(written);
          queued = queueMoved(held, stored);
          // The response is built from what this write stores and goes into the request's row WITH it: no later read can change it.
          const response = await this.responseOf(stored, born, {
            route: decided.value.route,
            made: born.map(each => ({ id: each.id })),
            ...(back === undefined ? {} : { grew: true as const }),
            ...(waitsAbove === undefined ? {} : { next: heldAboveSentence(held, waitsAbove) }),
          });
          return { task: stored, created: born, result: { task: stored, born, response }, answer: { response } };
        },
        stamp,
        { creates: planned.value.child === null ? [] : ['feature'] },
        inSection,
      );
    const done = await admitted(this.ports, this.host, promotable, write);
    if (promotable && queued && !replayed) await this.host.settleAfterWrite();
    if (replayed || done === undefined) return this.repeated((await this.answerOf(stamp))?.answer);
    await this.host.afterWrite(caller, done.task, [done.task.projectId]);
    for (const made of done.born) await this.host.afterWrite({ kind: 'daemon' }, made, [made.projectId]);
    // Whatever the size, the tasks a helper holds under it were waiting for this triage: they are its parts, and start now.
    await this.startHeldUnder(done.task);
    return done.response;
  }

  /** The move to its spec that a triage makes by itself ({@link planPromotion}), unless a design has to be agreed before. */
  private async toItsPlan(held: Task, decided: TriagedWork, now: string, waiting: readonly Waiting[]) {
    const change = planPromotion(held, decided, now, waiting, await this.holdsOn(held));
    if (change === null) return null;
    try {
      await this.ports.designGo?.(held, 'spec', false);
      return change;
    } catch {
      // Not agreed, or the designs cannot be read: the triage stands, and the task waits where it is.
      return null;
    }
  }

  /** What the owner wrote since the task of a first message was made. It is part of the ask, so words that cannot be read refuse the triage. */
  private async laterWordsOf(task: Task): Promise<readonly HisMessage[]> {
    try {
      return (await this.ports.laterWords?.(task)) ?? [];
    } catch (error) {
      if (task.ask.source !== FIRST_MESSAGE) return [];
      const why = error instanceof Error ? error.message : String(error);
      throw new BoardError(
        'blocked-by',
        `what the owner wrote after ${formatTaskRef(task)} was made cannot be read right now (${why}): run the same command again in a moment`,
      );
    }
  }

  /** {@link withBeside} for a ferret that calls the task tiny: words that cannot be read refuse it, for nobody can say that they ask for nothing big. */
  private async withBesideOf(task: Task, record: TriageRecord, since?: string) {
    if (record.size !== 'tiny' || !heldToTheFour(task, record)) return await withBeside(task, this.ports);
    try {
      return { ...task, beside: await this.ports.beside?.(task, since) };
    } catch (error) {
      throw new BoardError('blocked-by', besideUnread(task, error));
    }
  }

  /**
   * A task nobody triaged is not a ferret's to begin: the triage says out loud how big it is. A part of a triaged task is let by, and so is a task that
   * was at work before a triage was asked of everything (parked or stalled since). Answers the triaged task it is a part of.
   */
  private async requireTriaged(task: Task, ferret: string): Promise<PartOf | undefined> {
    if (rank(standsAt(task)) >= rank('work')) return undefined;
    const asNew: Task = { ...task, work: { ...task.work, stage: 'triage' }, dropped: null };
    const chain = [asNew, ...(await this.chainOf(task)).slice(1)];
    const helper = (await this.ports.helpers?.leadOf(ferret).catch(() => undefined)) !== undefined;
    const held = holdSentence(asNew, chain, helper);
    if (held !== undefined) throw new BoardError('invalid', held);
    return partOf(chain);
  }

  /** What a task says it is about, whoever wrote it, and what the wish it came out of says: a tiny one is read whole for the four. */
  async wordsOf(task: Task): Promise<readonly string[]> {
    const words = (of: Task): string[] => [of.title, of.ask.text];
    const { origin } = task.work;
    const wish = origin?.kind === 'discovery' ? await this.ports.store.get(origin.of as TaskId) : undefined;
    const over = wish?.parent == null ? undefined : await this.ports.store.get(wish.parent.id);
    return [
      task.ask.text,
      task.brief,
      task.summary,
      task.premise,
      ...(task.work.answer === undefined ? [] : [task.work.answer.text]),
      ...(await this.chainOf(task)).slice(1).flatMap(words),
      ...(origin?.change === undefined ? [] : [origin.change]),
      ...(wish === undefined ? [] : words(wish)),
      ...(over === undefined ? [] : words(over)),
    ];
  }

  /**
   * A tiny task that did not go to work at its triage goes there now, with no plan and no yes: what the owner wrote beside "Build it" SINCE
   * that triage was never looked at, so it is looked at here, with the same sentence. Older words were judged with the triage.
   */
  private async requireStillTiny(task: Task): Promise<void> {
    const { spec } = task.work;
    const triage = task.work.triage ?? quickRecord(task.work.kind);
    if (triage.size !== 'tiny' || spec !== undefined) return;
    // At its plan it is no quick task any more: the yes to that plan is what it waits for.
    if (task.work.stage === 'spec' && triage.quick !== true) return;
    const read = await this.withBesideOf(task, triage, task.history.findLast(event => event.type === 'triaged')?.at);
    const beside = neverTinyBeside(read.beside ?? '');
    // Nobody looked at a task nobody triaged: there its own words are judged too.
    if (beside === undefined && task.work.triage !== undefined) return;
    const never = neverTinyRefusal(read, triage);
    if (never === undefined) return;
    // It began already (parked, stalled, built), and a triage is written at triage alone: what it needs now is its plan.
    if (beside !== undefined && task.work.stage !== 'triage')
      throw new BoardError(
        'invalid',
        `the owner wrote about ${beside.what} ("${beside.words}") beside "Build it" since ${formatTaskRef(task)} was called tiny, so it gets a plan first: fy task stage ${task.id} spec --reason "…"`,
      );
    throw new BoardError('invalid', never);
  }

  /**
   * A ferret started work on a part of a triaged task (docs/board.md "Everything goes through triage"): the Board writes the smallest true
   * triage record and moves the task to work with no spec step. `null` for every other task (nothing is written): one nobody triaged stays in Triage.
   */
  async quickStart(id: TaskId, caller: BoardCaller): Promise<Task | null> {
    let queued = false;
    const write = async () =>
      await this.host.write<Task | null>(
        id,
        async current => {
          const read = this.requireCard(current, id);
          // A ferret that starts on a task nobody holds holds it from then on (it shows in Doing, not Ready).
          const held: Task =
            read.assignee === null && caller.kind === 'ferret' ? { ...read, assignee: caller.ferret } : read;
          const now = this.ports.clock.now();
          // The SAME dependency rule as an explicit move to work, asked of the task this write holds: a task that waits on
          // something stays where it is (nothing is assigned or moved).
          const waiting = await waitingOn(held, this.ports);
          const refused = quickStartRefusal(held, now, waiting);
          if (refused !== null) throw refusal(refused);
          const chain = await this.chainOf(held);
          const change = quickStart(held, now, waiting, partOf(chain));
          if (change === null) return { task: null, result: null };
          const actor = await this.ports.actorOf(caller);
          const stored = this.ports.valid(
            withEvent(
              { ...held, work: change.work, laneId: change.lane },
              { type: 'staged', from: change.from, to: change.to, reason: change.reason, lane: change.lane },
              { now, actor },
            ),
          );
          queued = queueMoved(read, stored);
          return { task: stored, result: stored };
        },
        undefined,
        undefined,
        true,
      );
    // Like a move to work, it reads the STORED clash waits: it takes the dependency section and settles first when a write there left the queue owed.
    const started = await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
      await this.host.settlePending(follow);
      return await write();
    });
    if (queued) await this.host.settleAfterWrite();
    if (started === null) return null;
    await this.host.afterWrite(caller, started, [started.projectId]);
    return started;
  }

  /** The lock of `board.course`: a task somebody still holds is not built, and neither is one where that cannot be read. */
  private async requireNothingHolds(task: Task): Promise<void> {
    const hold = await this.ports.course?.hold(task).catch(() => ({ why: courseUnreadWords(task.id) }));
    if (hold !== undefined) throw new BoardError('blocked-by', hold.why);
  }

  /** `fy task stage`: moves the task to `request.stage` by part A's table, or records what discovery found. */
  async move(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    if (caller.kind === 'ferret') return await this.corrected(id, request, caller, requestId);
    // A tiny task is over in one word: it is built first and then done, each move with every check of its own.
    const standing = await this.ports.store.get(id);
    if (
      request.stage === 'done' &&
      standing !== undefined &&
      isQuick(standing) &&
      standing.work.stage === 'work' &&
      standing.work.kind === 'make' &&
      (await this.answerOf(this.stampOf(id, request, caller, requestId))) === undefined
    )
      await this.moveOnce(id, { ...request, stage: 'built' }, caller, hop(requestId, 'built'));
    return await this.moveOnce(id, request, caller, requestId);
  }

  /**
   * A FERRET SAYS WHERE THE TASK REALLY STANDS, forward or back (`stage-correction.ts`). A jump goes the whole road, one move a stage, each
   * with every check of its own: so nothing is built that was not at work, whatever it came from. A stage it does not reach leaves it at the last
   * true one, and the refusal says where.
   */
  private async corrected(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId: string | undefined,
  ): Promise<WorkMoveResponse> {
    const stamp = this.stampOf(id, request, caller, requestId);
    const seen = await this.answerOf(stamp);
    if (seen !== undefined) return this.repeated(seen.answer);
    const checked = await this.orTwin(stamp, async () => {
      await this.requireMayMove(caller, await this.requireTask(id), 'correct');
    });
    if ('twin' in checked) return checked.twin;
    const task = await this.requireTask(id);
    if (request.stage === task.work.stage && request.discovery === undefined)
      return await this.responseOf(task, [], {
        made: [],
        next: `${formatTaskRef(task)} is at ${request.stage} already: nothing was changed.`,
      });
    const leads = await this.leadsCard(caller, task);
    const road = roadTo(task, request.stage, leads);
    if (!leads && road.length > 1 && !isQuick(task) && (request.reason ?? '').trim() === '')
      throw new BoardError(
        'invalid',
        `say why &${id} is at ${request.stage} and not at ${task.work.stage}: fy task stage ${id} ${request.stage} --reason "…"`,
      );
    let reached: string | undefined;
    // What each step was made without, so the one answer says it all.
    const said: string[] = [];
    const { discovery, ...plain } = request;
    try {
      for (const stage of road.slice(0, -1)) {
        const { next } = await this.moveOnce(
          id,
          reached === undefined ? { ...request, stage } : { ...plain, stage },
          caller,
          hop(requestId, stage),
        );
        if (next !== undefined) said.push(next);
        reached = stage;
      }
      const last = await this.moveOnce(id, reached === undefined ? request : plain, caller, requestId);
      const next = [...said, ...(last.next === undefined ? [] : [last.next])];
      return next.length === 0 ? last : { ...last, next: [...new Set(next)].join(' ') };
    } catch (error) {
      if (reached === undefined || !(error instanceof BoardError)) throw error;
      throw new BoardError(error.code, `${error.message}. &${id} is at ${reached} now`);
    }
  }

  /** The stamp of one stage request; `onReplay`: told when the store finds that it was written before. */
  private stampOf(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId: string | undefined,
    onReplay: () => void = () => undefined,
  ): WriteStamp | undefined {
    return requestId === undefined ? undefined : writeStamp(caller, requestId, { id, stage: request }, onReplay);
  }

  /** Its own parts that are not done: what its discovery fanned out into, and the tasks under it that it waits on. */
  async partsOf(task: Task, waiting: readonly Waiting[], holds: Holds): Promise<readonly Waiting[]> {
    const local = waiting.filter(each => each.ref.machineId === undefined || each.ref.machineId === task.machineId);
    const found = local.length === 0 ? [] : await this.ports.store.many(local.map(each => each.ref.id));
    const ids = new Set([
      ...holds.fanned.map(ref => ref.id),
      ...found.filter(each => each.parent?.id === task.id).map(each => each.id),
    ]);
    return [...ids].map(each => ({ ref: { id: each } }));
  }

  /**
   * WHO LEADS THE CARD: its own ferret, a lead above that one or above who holds it, or a ferret nobody started that holds it. A helper that
   * only holds the card does not. The Board holds a lead back with nothing (the owner, 29 Dec 2026: "the board is really the ferret's tool").
   */
  private async leadsCard(caller: BoardCaller, task: Task): Promise<boolean> {
    if (caller.kind !== 'ferret') return false;
    const standing = await this.host.standing(caller, task);
    if (standing !== 'assignee') return standing === 'owner' || standing === 'ancestor' || standing === 'assignee-lead';
    // One whose lead cannot be read is taken for a helper: the lead itself is never asked here.
    return (await (this.ports.helpers ?? NO_HELPERS).leadOf(caller.ferret).catch(() => 'unread')) === undefined;
  }

  /** What a ferret's correction gives the task: the rules with what the store says about it, on the row the write holds. */
  private async correction(held: Task, request: WorkStageRequest, now: string, leave: boolean, leads: boolean) {
    const waiting = await waitingOn(held, this.ports);
    const holds = await this.holdsOn(held);
    const review =
      request.stage === 'built' || (request.stage === 'done' && held.work.stage === 'work')
        ? await reviewStandingOf(held, this.ports.reviews)
        : undefined;
    const parts = request.stage === 'done' ? await this.partsOf(held, waiting, holds) : [];
    const decided = correctedWork(held, request, now, { waiting, holds, parts, review, leave, leads });
    if (!decided.ok) throw refusal(decided.error);
    if (review === undefined) return decided.value;
    const holding = await missing(
      leads,
      'the end of what still runs on it',
      async () => await this.requireNothingHolds(held),
    );
    return { ...decided.value, without: [...decided.value.without, ...holding] };
  }

  private async moveOnce(
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    const ferret = caller.kind === 'ferret';
    let replayed = false;
    const stamp = this.stampOf(id, request, caller, requestId, () => (replayed = true));
    const seen = await this.answerOf(stamp);
    if (seen !== undefined) return this.repeated(seen.answer);
    const checked = await this.orTwin(stamp, async () => {
      await this.requireMayMove(caller, await this.requireTask(id), ferret ? 'correct' : 'move');
    });
    if ('twin' in checked) return checked.twin;
    const standing = await this.requireTask(id);
    if (!ferret && standing.dropped !== null)
      throw new BoardError(
        'invalid',
        `${formatTaskRef(standing)} was dropped: bring it back first (fy task bring-back ${id})`,
      );
    const leads = await this.leadsCard(caller, standing);
    const without: string[] = [];
    const onHisWord = await this.beforeMove?.(id, request, caller, leads);
    // Somebody moved it there while this was asked: nothing is left to move.
    const moved = ferret && standing.work.stage !== request.stage ? await this.ports.store.get(id) : undefined;
    if (moved?.work.stage === request.stage)
      return await this.responseOf(moved, [], {
        made: [],
        next: `${formatTaskRef(moved)} was moved to ${request.stage} meanwhile: nothing was changed.`,
      });
    const part =
      caller.kind === 'ferret' && request.stage === 'work' && standing.work.triage === undefined
        ? await this.requireTriaged(standing, caller.ferret).catch((error: unknown) => {
            if (!leads || !(error instanceof BoardError)) throw error;
            return 'none' as const;
          })
        : undefined;
    if (ferret && request.stage === 'done' && changedUnasked(standing)) {
      if (!leads) throw new BoardError('blocked-by', changedUnaskedSentence(standing));
      without.push('a yes to the change its pull request makes');
    }
    if (leads && onHisWord === undefined && claimedGo(standing, request.stage, request.reason) !== undefined)
      without.push('the owner’s own word (what the reason quotes was not found)');
    const grown =
      ferret && request.stage === 'work' && onHisWord === undefined
        ? await missing(leads, 'a plan, and it is not tiny any more', async () => await this.requireStillTiny(standing))
        : [];
    // Tiny, and triaged while the task above it was not at work: it needs no plan, and it begins when that one is.
    const above =
      ferret && request.stage === 'work' && isTinyReady(standing) ? (await this.chainOf(standing)).slice(1) : undefined;
    const holder = above === undefined ? undefined : heldAbove(above);
    const looped = above === undefined ? undefined : await this.ports.loops?.of(id);
    if (looped === 'unreadable' && !leads)
      throw new BoardError(
        'blocked-by',
        `whether ${formatTaskRef(standing)} takes a loop cannot be read right now, so it does not begin: run the same command again in a moment`,
      );
    const tinyNow =
      above !== undefined &&
      (looped === undefined || looped === 'unreadable' || looped.loop === 'no') &&
      (holder === undefined || leads) &&
      grown.length === 0;
    if (holder !== undefined && onHisWord === undefined) {
      if (!leads) throw new BoardError('blocked-by', heldAboveSentence(standing, holder));
      without.push(`${formatTaskRef(holder)} at work, the task above it`);
    }
    const askAgain = ferret ? await this.planLeft(standing, request, caller, leads) : undefined;
    let queued = false;
    let undone: Task | undefined;
    let still: WorkMoveResponse | undefined;
    // archived: refuse (default) — a person's or a ferret's stage move on an archived board is turned away, inside this write.
    const write = (inSection: boolean) =>
      this.host.write(
        id,
        async current => {
          const stored0 = this.requireCard(current, id);
          // Standing is judged on the row this write holds (as `act` does): a ferret reassigned since the read above moves nothing.
          await this.requireMayMove(caller, stored0, ferret ? 'correct' : 'move');
          // A part of a triaged task begins with the smallest record that is true, and so does a task from before that has none.
          const begun =
            ferret && request.stage === 'work' && stored0.dropped === null && part !== 'none'
              ? quickly(stored0, part)
              : stored0;
          const held =
            tinyNow && isTinyReady(begun) && begun.work.triage !== undefined
              ? { ...begun, work: { ...begun.work, triage: { ...begun.work.triage, quick: true as const } } }
              : begun;
          // Its triage put it there: the owner who says so by hand, or a ferret that read it before that triage, is right, and nothing is written.
          if (
            request.stage === 'spec' &&
            request.discovery === undefined &&
            held.dropped === null &&
            isPlanOwed(held)
          ) {
            still = await this.responseOf(held, [], {
              made: [],
              next: `${formatTaskRef(held)} stands at its spec already: write its plan.`,
            });
            return { task: null, result: { task: held, response: still } };
          }
          const now = this.ports.clock.now();
          const fannedInto = await this.fannedInto(held, request);
          const leave = onHisWord !== undefined && claimedGo(held, request.stage, request.reason) !== undefined;
          const undesigned =
            caller.kind === 'owner'
              ? []
              : await missing(leads, 'the owner’s yes to its design', async () => {
                  await this.ports.designGo?.(held, request.stage, leave);
                });
          let decided: Omit<Correction, 'notes' | 'without'> & Partial<Pick<Correction, 'notes' | 'without'>>;
          if (ferret && !(request.stage === held.work.stage && request.discovery !== undefined))
            decided = await this.correction(held, request, now, leave, leads);
          else {
            // What the task waits on is read on the task this write holds, so a dependency added a moment ago still counts.
            const waiting = await waitingOn(held, this.ports);
            const strict = stagedWork(held, request, now, waiting, await this.holdsOn(held), caller.kind === 'owner');
            if (!strict.ok) throw refusal(strict.error);
            decided = strict.value;
          }
          const { work: next0, from, to, reason, notes = [] } = decided;
          const lacks = [...without, ...undesigned, ...(decided.without ?? [])];
          if (grown.length > 0 && !lacks.some(each => each.includes('plan'))) lacks.push(...grown);
          const open = notes.length > 0 || lacks.length > 0;
          // A Discovery that ends by a plain move has its answer in the reason: nobody reads "done" with nothing found.
          const work = to === 'done' ? withAnswer(next0, reason, now, ferret ? caller.ferret : undefined) : next0;
          const lane = workLaneOfTask({ work, assignee: held.assignee });
          const actor = await this.ports.actorOf(caller);
          const left = ferret && standsAt(held) === 'spec' && isPhase(to) && to !== 'spec';
          let written: Task = withEvent(
            {
              ...(left ? freeSpecDecision(held, now) : held),
              work,
              laneId: lane,
              ...(held.dropped !== null && to !== 'dropped' ? { dropped: null } : {}),
            },
            { type: 'staged', from, to, reason, lane },
            { now, actor },
          );
          if (open) written = withEvent(written, { type: 'note', text: openNote(notes, lacks) }, { now, actor });
          // The task fanned out waits on each of them in this same write: it is not finished while one is not.
          for (const child of fannedInto) written = this.waitingOn(written, child.id, now, actor);
          const stored = this.ports.valid(written);
          queued = queueMoved(held, stored);
          undone = ferret && isPhase(to) && isFinished(standsAt(held)) && !isFinished(to) ? held : undefined;
          const response = await this.responseOf(stored, [], {
            made: [],
            ...(open ? { next: sentence(openWords(notes, lacks)) } : {}),
          });
          return { task: stored, result: { task: stored, response }, answer: { response } };
        },
        stamp,
        undefined,
        inSection,
      );
    // A fan-out adds dependency edges: it takes the board's dependency section, as every other writer of an edge does, so
    // the cycle check and the write are one step. The write is told it is inside (it would wait for the section it is in)
    // and the queue settles once the section is let go.
    const fanning = request.discovery?.outcome?.outcome === 'fanned-out';
    // A move into a stage that needs every wait cleared reads the STORED clash waits, so it takes the same section the watcher's
    // batch holds from its first cache write to its settle, and settles first when a write there left the queue owed: it can
    // never be admitted on waits the queue has not stored yet.
    const admitting = NEEDS_UNBLOCKED.includes(request.stage);
    const next = await admitted(this.ports, this.host, fanning || admitting, write).catch(async (error: unknown) => {
      await askAgain?.();
      throw error;
    });
    if (still !== undefined) return still;
    if ((fanning || (admitting && queued)) && !replayed) await this.host.settleAfterWrite();
    if (replayed || next === undefined) return this.repeated((await this.answerOf(stamp))?.answer);
    await onHisWord?.(next.task);
    await this.host.afterWrite(caller, next.task, [next.task.projectId]);
    if (undone !== undefined) await this.tellWaiting(next.task, request.reason);
    // What waited in Triage under it begins with it.
    if (next.task.work.stage === 'work' && standsAt(standing) !== 'work') await this.startHeldUnder(next.task);
    // The drop took its questions back. Here a ferret takes its own drop back (`stage-correction.ts`); a person brings a task back with the Board's own action.
    const back = standing.dropped !== null && next.task.dropped === null;
    const design = back ? await this.plans?.back?.(id, caller) : undefined;
    const asked = ferret && next.task.work.stage === 'spec' ? await this.plans?.arrived(id, caller) : undefined;
    if (asked === undefined && design === undefined) return next.response;
    return { ...next.response, next: [next.response.next, design, asked].filter(Boolean).join(' ') };
  }

  /**
   * Back before its plan, a find-out that is done without one, or a lead that goes on past it with no yes: the owner is not asked about that plan any more. Only for a move that
   * is taken: one that is refused anyway takes no question away. The answer puts it back.
   */
  private async planLeft(
    task: Task,
    request: WorkStageRequest,
    caller: BoardCaller,
    leads: boolean,
  ): Promise<(() => Promise<void>) | undefined> {
    const { stage } = request;
    const on = leads && isPhase(stage) && rank(stage) > rank('spec');
    const left =
      isPhase(stage) && (on || rank(stage) < rank('spec') || (stage === 'done' && task.work.kind === 'find-out'));
    if (this.plans === undefined || !left || standsAt(task) !== 'spec' || task.dropped !== null) return undefined;
    await this.correction(task, request, this.ports.clock.now(), false, leads);
    return await this.plans.leaving(task, caller, on).catch((error: unknown) => {
      // Asks cannot be reached: a lead goes on all the same, and the Board's clock takes the question back (`dropped-asks.ts`).
      if (!leads || error instanceof BoardError) throw error;
      return undefined;
    });
  }

  /** A task that was built or done went back: one line in the story of each open task that waited on it. The move stands whatever fails here. */
  private async tellWaiting(task: Task, reason: string | undefined): Promise<void> {
    try {
      const machineId = this.requireMachine();
      const index = new BoardIndex(await this.ports.store.neighbourhood(task.id), machineId);
      const key = `board.step-back.${task.id}.${String(task.history.at(-1)?.seq ?? 0)}`;
      for (const dependent of index.dependents(task.id))
        if (dependent.dropped === null && !isTerminalStage(dependent.work.stage))
          await this.ports.note?.(
            dependent.id,
            `${formatTaskRef(task)}, which this one waited on, went back to ${task.work.stage}: ${reason ?? 'no reason was given'}`.slice(
              0,
              MAX_TASK_NOTE_LENGTH,
            ),
            `${key}.${dependent.id}`,
          );
    } catch (error) {
      this.ports.warn?.(
        `the tasks that waited on ${formatTaskRef(task)} do not say that it went back: ${String(error)}`,
      );
    }
  }

  /**
   * `POST /v1/board/tasks/:taskId/hold`: the owner's disposition of a stop the rounds made (`work.ownerHold`).
   *
   * ONE guarded write: it acts only while the task is `stalled` OR `parked` (a lead may park a held task: the hold is kept by design) and its
   * hold is the one the owner SAW (`request.ask`): ONE rule for a park by the lead and by the owner. Any other
   * state (a second device pressed first, a newer stop replaced it, the task has no hold or failed on its deadline) is refused
   * as already answered and writes nothing. The hold is cleared in the same write as the move:
   * - `more-rounds`: back to `work` through the SAME admission a person's `/stage` to work has; a refusal (open waits…) keeps the hold.
   * - `new-spec`: parked with no hold, his words in the history; the lead's `supersede` then works. A task already parked STAYS
   *   parked (no stage move exists from parked to parked): the event is written by hand in the same write.
   * - `drop`: dropped with no hold.
   * It is the owner's alone: a ferret never reaches it (the manifest says `person`, and this refuses again).
   */
  async hold(id: TaskId, request: WorkHoldRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse> {
    if (caller.kind !== 'owner')
      throw new BoardError(
        'forbidden',
        'the owner alone answers a stop the rounds made: it is not a ferret’s to answer',
      );
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, hold: request }, () => (replayed = true));
    const seen = await this.answerOf(stamp);
    if (seen !== undefined) return this.repeated(seen.answer);
    const checked = await this.orTwin(stamp, async () => {
      await this.requireMayMove(caller, await this.requireTask(id));
    });
    if ('twin' in checked) return checked.twin;
    let queued = false;
    // archived: refuse (default) — an answer on an archived board is turned away, inside this write.
    const write = (inSection: boolean) =>
      this.host.write(
        id,
        async current => {
          const held = this.requireCard(current, id);
          await this.requireMayMove(caller, held);
          const hold = held.work.ownerHold;
          // The check and the write are one step: the stop he saw must still be the task's current one.
          if (
            (held.work.stage !== 'stalled' && held.work.stage !== 'parked') ||
            hold === undefined ||
            hold.ask !== request.ask
          )
            throw new BoardError(
              'version-conflict',
              `&${held.id} was already answered: that stop is no longer the current one (nothing was written)`,
            );
          const now = this.ports.clock.now();
          const actor = await this.ports.actorOf(caller);
          const label = HOLD_LABELS[request.choice];
          const reason = request.words === undefined ? label : `${label}: ${request.words}`;
          let written: Task;
          if (request.choice === 'drop') {
            const { ownerHold: _lifted, proof: _ended, ...rest } = held.work;
            const work: WorkBlock = { ...rest, stage: 'dropped' };
            written = withEvent(
              {
                ...held,
                work,
                laneId: workLaneOfTask({ work, assignee: held.assignee }),
                dropped: { reason, at: now },
              },
              { type: 'dropped', reason },
              { now, actor },
            );
          } else if (request.choice === 'new-spec' && held.work.stage === 'parked') {
            // Already parked: a parked-to-parked stage is refused 'already at', so the disposition is written by hand, hold cleared.
            const { ownerHold: _cleared, ...work } = held.work;
            const lane = workLaneOfTask({ work, assignee: held.assignee });
            written = withEvent(
              { ...held, work, laneId: lane },
              { type: 'staged', from: 'parked', to: 'parked', reason, lane },
              { now, actor },
            );
          } else {
            const waiting = await waitingOn(held, this.ports);
            const decided = stagedWork(
              // The rounds stopped it at work: that is where more rounds go on, also when a ferret put it further back meanwhile.
              { ...held, work: { ...held.work, resumeTo: 'work' } },
              { stage: request.choice === 'more-rounds' ? 'work' : 'parked', reason },
              now,
              waiting,
              await this.holdsOn(held),
              true,
            );
            if (!decided.ok) throw refusal(decided.error);
            const { from, to } = decided.value;
            // A park keeps a hold (parking is no disposition); his choice IS one, so it goes in this write.
            const { ownerHold: _cleared, ...work } = decided.value.work;
            const lane = workLaneOfTask({ work, assignee: held.assignee });
            written = withEvent(
              { ...held, work, laneId: lane },
              { type: 'staged', from, to, reason, lane },
              { now, actor },
            );
          }
          const stored = this.ports.valid(written);
          queued = queueMoved(held, stored);
          const response = await this.responseOf(stored, [], { made: [] });
          return { task: stored, result: { task: stored, response }, answer: { response } };
        },
        stamp,
        undefined,
        inSection,
      );
    // Back to work needs every wait cleared: the same section and settling as `move`'s admission.
    const admitting = request.choice === 'more-rounds';
    const next = await admitted(this.ports, this.host, admitting, write);
    if (admitting && queued && !replayed) await this.host.settleAfterWrite();
    if (replayed || next === undefined) return this.repeated((await this.answerOf(stamp))?.answer);
    await this.host.afterWrite(caller, next.task, [next.task.projectId]);
    return next.response;
  }

  /**
   * What the FIRST write of this request answered: the response stored in the request's row by that write, and nothing else:
   * never a fresh read of a task a later write may have moved. A request row with no readable response is the board's fault
   * and the caller did nothing wrong.
   */
  repeated(answer: unknown): WorkMoveResponse {
    const stored = StoredAnswerSchema.safeParse(answer);
    if (!stored.success)
      throw new BoardUnavailableError('the stored answer of a Work write holds no readable response');
    return stored.data.response;
  }

  async answerOf(stamp: WriteStamp | undefined) {
    return stamp === undefined ? undefined : await this.ports.store.replayed(stamp);
  }

  /**
   * The response a write gives: the task as the view reads it WITH this write's tasks in place of the stored ones (it is not
   * stored yet), and what the write adds to it. Built inside the write, so it is one with what the write stores.
   */
  async responseOf(
    written: Task,
    born: readonly Task[],
    extra: Pick<WorkMoveResponse, 'route' | 'made' | 'next'>,
  ): Promise<WorkMoveResponse> {
    return WorkMoveResponseSchema.parse({ ...(await this.host.view(written.id, [written, ...born])), ...extra });
  }

  /**
   * Runs the checks made before a write. A refusal there is about the task as it stood a moment ago: when an identical request
   * has committed since (a twin racing this one), the answer is the twin's, not the refusal.
   */
  async orTwin<V>(
    stamp: WriteStamp | undefined,
    check: () => Promise<V>,
  ): Promise<{ readonly value: V } | { readonly twin: WorkMoveResponse }> {
    try {
      return { value: await check() };
    } catch (error) {
      const twin = await this.answerOf(stamp);
      if (twin === undefined) throw error;
      return { twin: this.repeated(twin.answer) };
    }
  }

  /** Why the task could not leave its Discovery now, if nothing but that were left to say; `undefined`: it could. */
  async discoveryHolds(task: Task): Promise<string | undefined> {
    if (task.work.stage !== 'discovery') return undefined;
    const decided = stagedWork(
      task,
      { stage: 'spec', discovery: { settle: [], add: [], outcome: { outcome: 'clear' } } },
      this.ports.clock.now(),
      await waitingOn(task, this.ports),
      await this.holdsOn(task),
    );
    return decided.ok ? undefined : decided.error.message;
  }

  /** Why a move of `task` to built would be refused with a passed review too; `undefined` when only the review is missing. */
  async otherwiseRefused(task: Task): Promise<BoardError | undefined> {
    const waiting = await waitingOn(task, this.ports);
    const decided = stagedWork(task, { stage: endOf(task) }, this.ports.clock.now(), waiting, await this.holdsOn(task));
    return decided.ok ? undefined : refusal(decided.error);
  }

  /** The holds on a task, read from what was stored (`holds.ts`): the tasks its triage made (ids on its block) and the tasks its discovery fanned into. */
  async holdsOn(task: Task): Promise<Holds> {
    const outcome = task.work.discovery?.outcome;
    const fannedOut = outcome?.outcome === 'fanned-out' ? outcome.children : [];
    // The tasks triage made for this one, by the ids stored on this block: where they sit in the tree does not matter.
    const made = task.work.made ?? [];
    const children = made.length === 0 ? [] : await this.ports.store.many(made);
    const fanned = fannedOut.length === 0 ? [] : await this.ports.store.many(fannedOut);
    return holdsOf(task, children, fannedOut, fanned);
  }

  /** Every task under `top`, level by level from the store. */
  private async treeUnder(top: Task): Promise<readonly Task[]> {
    const found: Task[] = [];
    for (let level = [top.id]; level.length > 0 && found.length < 256; ) {
      const next = await this.ports.store.childrenOf(level);
      found.push(...next);
      level = next.map(each => each.id);
    }
    return found;
  }

  /**
   * A task was just triaged: the tasks a helper already holds under it, which stayed in Triage while it was untriaged (also from before the update),
   * are its parts and start now. Best effort: the triage is already written.
   */
  private async startHeldUnder(top: Task): Promise<void> {
    for (const child of await this.treeUnder(top)) {
      if (child.assignee === null || (!isUntriaged(child) && !isTinyReady(child))) continue;
      const start = isUntriaged(child)
        ? this.quickStart(child.id, { kind: 'daemon' })
        : this.moveOnce(
            child.id,
            { stage: 'work', reason: 'the task above it is at work' },
            { kind: 'ferret', ferret: child.assignee },
          );
      await start.catch(async (error: unknown) => {
        const why = error instanceof BoardError ? error.message : 'it could not be started';
        await this.startRefused?.(child, child.assignee ?? '', waitsSentence(child, why)).catch(() => undefined);
      });
    }
  }

  /** The record as the stage rules judge it. */
  private async triagedOf(task: Task, record: TriageRecord, caller: BoardCaller, grew: boolean) {
    return triagedWork(task, record, { ...(await this.triageFacts(task, grew)), byOwner: caller.kind === 'owner' });
  }

  /** `task` and every task above it from the store, the top task last. */
  private async chainOf(task: Task): Promise<readonly Task[]> {
    const seen = new Map<TaskId, Task>();
    for (let current = task; current.parent !== null && seen.size < 64; ) {
      const parent = await this.ports.store.get(current.parent.id);
      if (parent === undefined) break;
      seen.set(parent.id, parent);
      current = parent;
    }
    return chainOf(task, id => seen.get(id));
  }

  /**
   * The parent with a wait on `on` (done before it is): a caller names only a task it holds no live wait on. The wait is the block kind `done-after`,
   * written as a block's row is (`since`, its event the kind's own: done): a mitigation is an act and a scoping or fanned-out
   * find-out is never built, so a `build-after` wait (what `shipped` reads as) on it would be DANGLING, never freed.
   */
  waitingOn(task: Task, on: TaskId, now: string, actor: Task['createdBy']): Task {
    return withEvent(
      {
        ...task,
        // A task lists a target once: an entry an older build marked freed is history, and this wait takes its place.
        dependsOn: [
          ...task.dependsOn.filter(dependency => dependency.task.id !== on),
          { task: { id: on }, until: WORK_WAIT_KIND, since: now },
        ],
      },
      { type: 'depended', task: { id: on }, until: WORK_WAIT_KIND },
      { now, actor },
    );
  }

  // -------------------------------------------------------------------------------------------------------------------
  // What a write is judged on
  // -------------------------------------------------------------------------------------------------------------------

  async requireTask(id: TaskId): Promise<Task> {
    this.requireMachine();
    return this.requireCard(await this.ports.store.get(id), id);
  }

  requireCard(current: Task | undefined, id: TaskId): Task {
    if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
    return current;
  }

  requireMachine(): string {
    const machineId = this.ports.machineId();
    if (machineId === undefined) throw new BoardError('invalid', 'the daemon identity is not open yet');
    return machineId;
  }

  /** The caller may move this task: the board's own `move` standings, so a triage and a stage move never widen them. */
  async requireMayMove(caller: BoardCaller, task: Task, operation: 'move' | 'correct' = 'move'): Promise<void> {
    const standing = await this.host.standing(caller, task);
    // Only who may drop a task takes a drop back: a helper does not undo what its lead dropped.
    requireStanding(operation === 'correct' && task.dropped !== null ? 'drop' : operation, standing, task);
  }

  /** Whether the record is acceptable for the task as it stands, before the write reserves anything for its route. */
  private async judgedTriage(task: Task, record: TriageRecord, caller: BoardCaller, grew: boolean) {
    const decided = await this.triagedOf(task, record, caller, grew);
    if (!decided.ok) throw refusal(decided.error);
    return decided.value;
  }

  private async triageFacts(task: Task, grew: boolean) {
    // Live work under the task, or live work its triage made wherever it sits now (a reparent does not free the route). The parts that
    // helpers have of a tiny task that grew are no reason to leave it without a plan.
    const made = task.work.made ?? [];
    const kept = [
      ...(grew ? [] : await this.ports.store.childrenOf([task.id])),
      ...(made.length === 0 ? [] : await this.ports.store.many(made)),
    ];
    return { hasChildren: kept.some(child => child.dropped === null) };
  }

  /**
   * The tasks a fanned-out discovery names that the task does not yet wait on. Each is one of THIS task's own live children
   * (what discovery made for it), none is the task itself, and none would wait on the task in turn.
   */
  private async fannedInto(task: Task, request: WorkStageRequest): Promise<readonly Task[]> {
    const outcome = request.discovery?.outcome;
    if (outcome?.outcome !== 'fanned-out') return [];
    if (outcome.children.includes(task.id))
      throw new BoardError('invalid', `${formatTaskRef(task)} cannot fan out into itself`);
    const found = new Map((await this.ports.store.many(outcome.children)).map(child => [child.id, child]));
    const missing = outcome.children.filter(child => !found.has(child));
    if (missing.length > 0)
      throw new BoardError(
        'invalid',
        `there is no task ${missing.map(child => `&${child}`).join(', ')} to fan out into`,
      );
    const strangers = outcome.children.filter(child => found.get(child)?.parent?.id !== task.id);
    if (strangers.length > 0)
      throw new BoardError(
        'invalid',
        `${strangers.map(child => `&${child}`).join(', ')} ${strangers.length === 1 ? 'is' : 'are'} not under ${formatTaskRef(task)}: a discovery fans out into the tasks it made for itself (put them under it first)`,
      );
    const dropped = outcome.children.filter(child => found.get(child)?.dropped !== null);
    if (dropped.length > 0)
      throw new BoardError(
        'invalid',
        `${dropped.map(child => `&${child}`).join(', ')} ${dropped.length === 1 ? 'is' : 'are'} dropped and would never finish: fan out into live tasks`,
      );
    // A wait the task already holds on a child is reused only when it is the very wait this would write; any other (an owner's
    // override, another kind) would leave the fan-out unrecorded behind it, so the fan-out is refused before anything is written.
    const clashing = outcome.children.flatMap(child => {
      const held = heldWait(task, child);
      return held === undefined || equivalentWait(held) ? [] : [{ child, held }];
    });
    if (clashing.length > 0)
      throw new BoardError(
        'invalid',
        clashing
          .map(
            ({ child, held }) =>
              `${formatTaskRef(task)} already waits on &${child} (${kindOfUntil(held.until)}${held.override === undefined ? '' : ', overridden by the owner'}): unblock it first, then fan out`,
          )
          .join('; '),
      );
    const fresh = outcome.children.filter(child => heldWait(task, child) === undefined);
    // The whole open board and every task the new edges reach: a cycle through tasks far from this one is found too.
    const index = await workingIndex(this.ports.store, this.requireMachine(), task.id, fresh);
    const cycleOf = cycleCheck(index);
    for (const child of fresh) {
      const cycle = cycleOf(task.id, { id: child });
      if (cycle !== null) throw new BoardError('invalid', `waiting on &${child} would close a loop: ${cycle}`);
    }
    return fresh.flatMap(child => found.get(child) ?? []);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The child a route calls for
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * The task a triage route makes under `parent`, built (not stored): owned by the same lead, private like any sub-task, born
   * in the Work shape the route names, with the id the write reserved for it. It is stored by the parent's own write.
   */
  private async childTask(parent: Task, child: TriageChild, id: TaskId, caller: BoardCaller): Promise<Task> {
    const machineId = this.requireMachine();
    const request = CardCreateRequestSchema.parse({
      kind: 'feature',
      title: child.title,
      ask: parent.ask,
      brief: child.brief,
      parent: { id: parent.id },
      projectId: parent.projectId,
    });
    const work: WorkBlock = {
      kind: child.kind,
      stage: 'triage',
      ...(child.emergency ? { emergency: true, priority: 'urgent' as const } : {}),
      ...(child.origin === undefined ? {} : { origin: child.origin }),
    };
    const base = newTask(request, {
      id,
      machineId,
      now: this.ports.clock.now(),
      actor: await this.ports.actorOf(caller),
      standing: 'owner',
      owner: parent.owner,
      projectId: parent.projectId,
      index: new BoardIndex([parent], machineId),
    });
    return {
      ...base,
      askedBy: parent.askedBy ?? 'agent',
      visibility: 'private',
      visibilitySource: 'default',
      work,
      laneId: workLaneOfTask({ work, assignee: null }),
    };
  }
}
