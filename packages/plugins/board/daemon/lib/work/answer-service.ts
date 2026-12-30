/**
 * THE END OF A DISCOVERY, AND SOMETHING UNKNOWN ON THE WAY (docs/board.md "The end of a Discovery"): `fy task answer` and `fy task unknown`.
 *
 * - `answer`: what was found, the end of the task and every task that comes out of it are ONE store write, or nothing. A next task is born in Triage and
 *   triaged by itself. Whose ask it is, its owner, project, topic and visibility come from the Discovery's own record: no request can say them.
 * - `unknown`: a task under way gets a Discovery under it, triaged and at work, and waits for it.
 *
 * A helper does neither: like a triage, it is its lead's to do.
 */
import {
  CardCreateRequestSchema,
  formatTaskRef,
  kindWord,
  MAX_ASKED_DISCOVERIES,
  MAX_NEXT_TASKS,
  MAX_TASK_NOTE_LENGTH,
  type NextTask,
  type RiskLevel,
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkAnswerRequest,
  type WorkBlock,
  type WorkMoveResponse,
  type WorkUnknownRequest,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { ferretAskSource } from '../board/ferret-tasks.ts';
import { BoardIndex } from '../board/graph.ts';
import { helperRefusal, NO_HELPERS } from '../board/helper-limits.ts';
import { taskAskedBy } from '../board/origin.ts';
import { queueMoved } from '../board/queue-view.ts';
import { newTask, withEvent } from '../board/task-actions.ts';
import { deriveTaskTitle } from '../board/task-title.ts';
import { writeStamp } from '../board/working-index.ts';
import { freshNext, nextAnswer } from './answer-rules.ts';
import { waitingOn } from './dependencies.ts';
import { notTiny } from './design-rules.ts';
import { neverTinyIn } from './never-small.ts';
import { changedUnasked, isQuick, isUntriaged } from './quick-path.ts';
import { admitted } from './stage-admission.ts';
import { correctedWork } from './stage-correction.ts';
import { stagedWork, triagedWork } from './stage-rules.ts';
import type { WorkHost, WorkPorts, WorkService } from './stage-service.ts';
import { discoveryPromotion, triageFirstSentence } from './triage-first.ts';

const LEVELS: readonly RiskLevel[] = ['low', 'medium', 'high'];
type Risk = Pick<TriageRecord['risk'], 'level' | 'tags'>;

/** The higher of two risks, with the tags of both. */
const riskOf = (one: Risk | undefined, other: Risk | undefined): Risk => ({
  level: LEVELS[Math.max(LEVELS.indexOf(one?.level ?? 'low'), LEVELS.indexOf(other?.level ?? 'low'))] ?? 'low',
  tags: [...new Set([...(one?.tags ?? []), ...(other?.tags ?? [])])],
});

/** A text as the notes that keep it whole in a task's story. */
const kept = (text: string): readonly string[] => {
  const lead = 'the answer before: ';
  const room = MAX_TASK_NOTE_LENGTH - lead.length;
  return Array.from(
    { length: Math.ceil(text.length / room) },
    (_, at) => lead + text.slice(at * room, (at + 1) * room),
  );
};

/** The answers of a Discovery somebody needs on the way: its question is its one blocking unknown, and it risks nothing. */
const questionRecord = (question: string, size: WorkUnknownRequest['size']): TriageRecord => ({
  kind: 'find-out',
  size,
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: false,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [{ text: question.slice(0, 500), blocking: true }],
  discovery: ['investigation'],
  risk: { level: 'low', tags: [] },
  emergency: false,
});

export class AnswerService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
    private readonly work: WorkService,
    /** Tells the ferret of a task that it is not tiny any more. Best effort. */
    private readonly tell?: (task: Task, sentence: string) => Promise<void>,
  ) {}

  async answer(
    id: TaskId,
    request: WorkAnswerRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, answer: request }, () => (replayed = true));
    const seen = await this.work.answerOf(stamp);
    if (seen !== undefined) return this.work.repeated(seen.answer);
    const planned = await this.work.orTwin(stamp, async () => {
      const task = await this.work.requireTask(id);
      await this.requireLead(caller, task, 'end a Discovery');
      this.requireAnswerable(task, request);
      const there = await this.nextOf(task);
      const { fresh, said } = freshNext(request.next, there);
      if ((task.work.next?.length ?? 0) + fresh.length > MAX_NEXT_TASKS)
        throw new BoardError(
          'invalid',
          `${formatTaskRef(task)} would have more than ${String(MAX_NEXT_TASKS)} next tasks: put some of them together (nothing was written)`,
        );
      return { fresh, said };
    });
    if ('twin' in planned) return planned.twin;
    const { fresh, said } = planned.value;
    let queued = false;
    // archived: refuse (default) — an answer on an archived board is turned away, inside this write.
    const write = (inSection: boolean) =>
      this.host.write(
        id,
        async (current, reserved) => {
          const held = this.work.requireCard(current, id);
          await this.work.requireMayMove(caller, held);
          this.requireAnswerable(held, request);
          if (freshNext(request.next, await this.nextOf(held)).fresh.length !== fresh.length)
            throw new BoardError(
              'version-conflict',
              'the task changed while you were writing it; read it again and retry (nothing was written)',
            );
          const now = this.ports.clock.now();
          const actor = await this.ports.actorOf(caller);
          const by = caller.kind === 'ferret' ? caller.ferret : 'owner';
          const before = held.work.answer;
          const text = request.answer;
          const better =
            text !== undefined && text !== before?.text && !(before?.later ?? []).some(each => each.text === text);
          let written = held;
          const lacks = caller.kind === 'ferret' ? await this.endsWithout(held) : undefined;
          if (lacks !== undefined) written = withEvent(written, { type: 'note', text: lacks }, { now, actor });
          if (better) {
            const answer = nextAnswer(held, { text, at: now, by });
            if (before !== undefined && answer.text !== before.text)
              for (const note of kept(before.text))
                written = withEvent(written, { type: 'note', text: note }, { now, actor });
            written = { ...written, work: { ...written.work, answer } };
          }
          const over = await this.askedFor(held);
          const born: Task[] = [];
          for (const [at, next] of fresh.entries()) {
            const reservedId = reserved[at];
            if (reservedId !== undefined)
              born.push(this.ports.valid(await this.nextTask(held, over, next, reservedId, caller)));
          }
          if (born.length > 0)
            written = withEvent(
              {
                ...written,
                work: { ...written.work, next: [...(written.work.next ?? []), ...born.map(each => each.id)] },
              },
              {
                type: 'note',
                text: `next tasks: ${born.map(each => `${formatTaskRef(each)} ${each.title}`).join(', ')}`.slice(
                  0,
                  MAX_TASK_NOTE_LENGTH,
                ),
              },
              { now, actor },
            );
          if (held.work.stage === 'work') {
            const waiting = await waitingOn(held, this.ports);
            const holds = await this.work.holdsOn(held);
            const parts = await this.work.partsOf(held, waiting, holds);
            if (parts.length > 0)
              throw new BoardError(
                'blocked-by',
                `${formatTaskRef(held)} waits for ${parts.map(each => formatTaskRef(each.ref)).join(', ')}: end ${parts.length === 1 ? 'that' : 'those'} first (nothing was written)`,
              );
            const moved = stagedWork(written, { stage: 'done', reason: 'answered' }, now, waiting, holds);
            if (!moved.ok) throw new BoardError(moved.error.code, `${moved.error.message} (nothing was written)`);
            const lane = workLaneOfTask({ work: moved.value.work, assignee: held.assignee });
            written = withEvent(
              { ...written, work: moved.value.work, laneId: lane },
              { type: 'staged', from: moved.value.from, to: moved.value.to, reason: 'answered', lane },
              { now, actor },
            );
          }
          if (written === held) {
            const response = await this.work.responseOf(held, [], {
              made: [],
              next: [`${formatTaskRef(held)} says that already: nothing was changed.`, ...said].join(' '),
            });
            return { task: null, result: { task: held, born, response } };
          }
          const stored = this.ports.valid(written);
          queued = queueMoved(held, stored);
          const next = [
            ...said,
            ...(born.length === 0
              ? []
              : [`Each next task is triaged by itself before work: fy task triage ${born[0]?.id ?? ''} …`]),
          ].join(' ');
          const response = await this.work.responseOf(stored, born, {
            made: born.map(each => ({ id: each.id })),
            ...(next === '' ? {} : { next }),
          });
          return { task: stored, created: born, result: { task: stored, born, response }, answer: { response } };
        },
        stamp,
        { creates: fresh.map(() => 'feature' as const) },
        inSection,
      );
    const done = await admitted(this.ports, this.host, true, write);
    if (queued && !replayed) await this.host.settleAfterWrite();
    if (replayed || done === undefined) return this.work.repeated((await this.work.answerOf(stamp))?.answer);
    const bigger = await this.judgeAgain(done.task);
    await this.host.afterWrite(caller, done.task, [done.task.projectId]);
    for (const made of done.born) await this.host.afterWrite({ kind: 'daemon' }, made, [made.projectId]);
    return bigger === undefined
      ? done.response
      : { ...done.response, next: [done.response.next, bigger].filter(Boolean).join(' ') };
  }

  async unknown(
    id: TaskId,
    request: WorkUnknownRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkMoveResponse> {
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, unknown: request }, () => (replayed = true));
    const seen = await this.work.answerOf(stamp);
    if (seen !== undefined) return this.work.repeated(seen.answer);
    const planned = await this.work.orTwin(stamp, async () => {
      const task = await this.work.requireTask(id);
      await this.requireLead(caller, task, 'open a Discovery');
      this.requireUnderWay(task);
      // The same question again is the same Discovery.
      const asked = await this.ports.store.many(task.work.asks ?? []);
      return asked.find(each => each.ask.text === request.question && each.dropped === null);
    });
    if ('twin' in planned) return planned.twin;
    const twin = planned.value;
    if (twin !== undefined)
      return await this.work.responseOf(await this.work.requireTask(id), [], {
        made: [],
        next: `${formatTaskRef(twin)} is the Discovery for that already: fy task answer ${twin.id} --text "<the answer>" ends it.`,
      });
    let queued = false;
    // archived: refuse (default) — a question on an archived board is turned away, inside this write.
    const write = (inSection: boolean) =>
      this.host.write(
        id,
        async (current, reserved) => {
          const held = this.work.requireCard(current, id);
          await this.work.requireMayMove(caller, held);
          this.requireUnderWay(held);
          const [reservedId] = reserved;
          if (reservedId === undefined) throw new BoardError('invalid', 'no id was kept for the Discovery');
          const now = this.ports.clock.now();
          const actor = await this.ports.actorOf(caller);
          const born = this.ports.valid(await this.question(held, request, reservedId, caller));
          const asked: Task = { ...held, work: { ...held.work, asks: [...(held.work.asks ?? []), born.id] } };
          const stored = this.ports.valid(this.work.waitingOn(asked, born.id, now, actor));
          queued = queueMoved(held, stored);
          const response = await this.work.responseOf(stored, [born], {
            made: [{ id: born.id }],
            next: `${formatTaskRef(born)} is the Discovery, and ${formatTaskRef(held)} waits for it. Its answer: fy task answer ${born.id} --text "<the answer>"`,
          });
          return { task: stored, created: [born], result: { task: stored, born, response }, answer: { response } };
        },
        stamp,
        { creates: ['feature'] },
        inSection,
      );
    // A new wait is an edge: it takes the board's dependency section, like every writer of one.
    const done = await admitted(this.ports, this.host, true, write);
    if (queued && !replayed) await this.host.settleAfterWrite();
    if (replayed || done === undefined) return this.work.repeated((await this.work.answerOf(stamp))?.answer);
    await this.host.afterWrite(caller, done.task, [done.task.projectId]);
    await this.host.afterWrite({ kind: 'daemon' }, done.born, [done.born.projectId]);
    return done.response;
  }

  /**
   * A Discovery that a task asked for on its way is over: a TINY task is judged again, with the question and the answer among its words. What nobody
   * knew when it was called tiny may be one of the four, and then it gets its plan and its yes. Never rejects; the sentence for its ferret.
   */
  async judgeAgain(discovery: Task): Promise<string | undefined> {
    const answer = discovery.work.answer;
    if (discovery.work.stage !== 'done' || answer === undefined || discovery.parent === null) return undefined;
    try {
      const over = await this.askedFor(discovery);
      if (
        over === undefined ||
        over.dropped !== null ||
        !isQuick(over) ||
        !['make', 'act'].includes(over.work.kind) ||
        over.work.stage !== 'work'
      )
        return undefined;
      const found = [discovery.ask.text, answer.text].map(neverTinyIn).find(each => each !== undefined);
      if (found === undefined) return undefined;
      const sentence = `${formatTaskRef(over)} is not tiny any more: its answer in ${formatTaskRef(discovery)} is about ${found.what} ("${found.words}"). It is at its spec now: change nothing before that has the owner's yes. fy task spec ${over.id} --file <plan>`;
      const now = this.ports.clock.now();
      const written = await this.host.write<Task | null>(
        over.id,
        async current => {
          if (current === undefined || !isQuick(current) || current.work.stage !== 'work')
            return { task: null, result: null };
          const by = { now, actor: { kind: 'daemon' as const } };
          // The step back a ferret may make by hand: an act has it too.
          const plan = correctedWork(current, { stage: 'spec', reason: 'it is not tiny' }, now);
          const noted = withEvent(
            notTiny(current),
            { type: 'note', text: sentence.slice(0, MAX_TASK_NOTE_LENGTH) },
            by,
          );
          const work = notTiny({ ...noted, work: plan.ok ? plan.value.work : noted.work }).work;
          const lane = workLaneOfTask({ work, assignee: current.assignee });
          const next = this.ports.valid(
            plan.ok
              ? withEvent(
                  { ...noted, work, laneId: lane },
                  { type: 'staged', from: plan.value.from, to: plan.value.to, reason: plan.value.reason, lane },
                  by,
                )
              : noted,
          );
          return { task: next, result: next };
        },
        undefined,
        { archived: 'maintain' },
      );
      if (written === null) return undefined;
      await this.host.afterWrite({ kind: 'daemon' }, written, [written.projectId]);
      await this.tell?.(written, sentence).catch(() => undefined);
      return sentence;
    } catch (error) {
      this.ports.warn?.(`the task that asked for ${formatTaskRef(discovery)} was not judged again: ${String(error)}`);
      return undefined;
    }
  }

  /** Whether a tiny task has an answer that says it is not tiny and that it was not judged by yet: it is judged now, and no done ends it. */
  async isNotTiny(task: Task): Promise<boolean> {
    const asks = task.work.asks ?? [];
    if (asks.length === 0 || !isQuick(task)) return false;
    for (const each of await this.ports.store.many(asks)) if ((await this.judgeAgain(each)) !== undefined) return true;
    return false;
  }

  // ── what a write is judged on ─────────────────────────────────────────────────────────────────────────────────────

  private async requireLead(caller: BoardCaller, task: Task, doing: string): Promise<void> {
    await this.work.requireMayMove(caller, task);
    if (caller.kind !== 'ferret') return;
    const refused = await helperRefusal(this.ports.helpers ?? NO_HELPERS, caller.ferret, doing);
    if (refused !== null) throw new BoardError('forbidden', refused);
  }

  /** Only a Discovery at work, or one that is done, takes an answer: it never moves a task that stands elsewhere. */
  private requireAnswerable(task: Task, request: WorkAnswerRequest): void {
    const ref = formatTaskRef(task);
    const { kind, stage, answer, ownerHold } = task.work;
    if (isUntriaged(task)) throw new BoardError('invalid', triageFirstSentence(task));
    if (kind !== 'find-out')
      throw new BoardError(
        'invalid',
        `${ref} is ${kindWord(kind)}, and only a Discovery ends with an answer. Something unknown on the way: fy task unknown ${task.id} "<the question>"`,
      );
    if (task.dropped !== null || ownerHold !== undefined || (stage !== 'work' && stage !== 'done'))
      throw new BoardError(
        'invalid',
        `${ref} is at ${task.dropped === null ? stage : 'dropped'}${ownerHold === undefined ? '' : ' and held for the owner'}: an answer ends a Discovery that is at work${
          task.dropped === null && ownerHold === undefined ? ` (fy task stage ${task.id} work --reason "…" first)` : ''
        }`,
      );
    if (stage === 'work' && request.answer === undefined && answer === undefined)
      throw new BoardError('invalid', `say what was found: fy task answer ${task.id} --text "<the answer>"`);
  }

  /** What a Discovery ends without: said in its story, and nothing is held back by it. */
  private async endsWithout(task: Task): Promise<string | undefined> {
    if (task.work.stage !== 'work') return undefined;
    const design = await this.ports.designGo?.(task, 'done', false).then(
      () => false,
      () => true,
    );
    const lacks = [
      ...(changedUnasked(task) ? ['a yes to the change its pull request makes'] : []),
      ...(design === true ? ['the owner’s yes to its design'] : []),
    ];
    return lacks.length === 0 ? undefined : `ended without ${lacks.join(', and without ')}`;
  }

  private requireUnderWay(task: Task): void {
    const ref = formatTaskRef(task);
    if (isUntriaged(task)) throw new BoardError('invalid', triageFirstSentence(task));
    if (task.dropped !== null || ['done', 'failed', 'superseded', 'dropped'].includes(task.work.stage))
      throw new BoardError('invalid', `${ref} is over: a new question is a new task (fy task new)`);
    if ((task.work.asks?.length ?? 0) >= MAX_ASKED_DISCOVERIES)
      throw new BoardError(
        'invalid',
        `${ref} had ${String(MAX_ASKED_DISCOVERIES)} Discoveries already: put this question to one that is open, or triage ${ref} again as a Discovery (nothing was written)`,
      );
  }

  private async nextOf(task: Task): Promise<readonly Task[]> {
    const ids = task.work.next ?? [];
    return ids.length === 0 ? [] : await this.ports.store.many(ids);
  }

  /** The task that asked for this Discovery on its way (`fy task unknown`). */
  private async askedFor(discovery: Task): Promise<Task | undefined> {
    if (discovery.parent === null) return undefined;
    const over = await this.ports.store.get(discovery.parent.id);
    return over?.work.asks?.includes(discovery.id) === true ? over : undefined;
  }

  // ── the tasks it makes ────────────────────────────────────────────────────────────────────────────────────────────

  private async born(
    request: { title: string; ask: Task['ask']; brief: string; parent: Task['parent'] },
    near: Task,
    id: TaskId,
    caller: BoardCaller,
  ): Promise<Task> {
    const machineId = this.work.requireMachine();
    const parsed = CardCreateRequestSchema.parse({ kind: 'feature', ...request, projectId: near.projectId });
    const parent =
      request.parent === null
        ? undefined
        : request.parent.id === near.id
          ? near
          : await this.ports.store.get(request.parent.id);
    return newTask(
      { ...parsed, ...(parent === undefined ? { parent: null } : {}) },
      {
        ...{
          id,
          machineId,
          now: this.ports.clock.now(),
          actor: await this.ports.actorOf(caller),
          standing: 'owner' as const,
        },
        ...{
          owner: near.owner,
          projectId: near.projectId,
          index: new BoardIndex(parent === undefined ? [] : [parent], machineId),
        },
      },
    );
  }

  /** One next task: in Triage, untriaged, beside the Discovery and never under it. */
  private async nextTask(
    from: Task,
    over: Task | undefined,
    next: NextTask,
    id: TaskId,
    caller: BoardCaller,
  ): Promise<Task> {
    const base = await this.born(
      { title: next.title, ask: from.ask, brief: next.change, parent: from.parent },
      from,
      id,
      caller,
    );
    // A task under another one is on its top task's topic; it never keeps one of its own.
    const topic = base.parent === null ? (from.work.topic ?? from.topic) : undefined;
    const work: WorkBlock = {
      kind: next.kind,
      stage: 'triage',
      origin: {
        kind: 'discovery',
        of: from.id,
        change: next.change,
        risk: riskOf(from.work.triage?.risk, over?.work.triage?.risk),
      },
      ...(topic === undefined ? {} : { topic }),
    };
    return {
      ...base,
      askedBy: from.askedBy ?? taskAskedBy(from),
      ...(topic === undefined ? {} : { topic }),
      ...(from.visibility === undefined ? {} : { visibility: from.visibility }),
      ...(from.visibilitySource === undefined ? {} : { visibilitySource: from.visibilitySource }),
      work,
      laneId: workLaneOfTask({ work, assignee: null }),
    };
  }

  /** The Discovery for a question: under the task, private, triaged and at work, held by whoever asked. */
  private async question(over: Task, request: WorkUnknownRequest, id: TaskId, caller: BoardCaller): Promise<Task> {
    const ferret = caller.kind === 'ferret' ? caller.ferret : (over.assignee ?? over.owner);
    const base = await this.born(
      {
        title: deriveTaskTitle(request.question) ?? 'Open question',
        ask: { text: request.question, source: ferretAskSource(ferret) },
        brief: request.question,
        parent: { id: over.id },
      },
      over,
      id,
      caller,
    );
    const now = this.ports.clock.now();
    const by = { now, actor: { kind: 'daemon' as const } };
    const asked: Task = {
      ...base,
      assignee: ferret,
      askedBy: 'agent',
      visibility: 'private',
      visibilitySource: 'default',
      work: { kind: 'find-out', stage: 'triage' },
    };
    const record = questionRecord(request.question, request.size);
    const decided = triagedWork(asked, record, { hasChildren: false, byOwner: false });
    if (!decided.ok) throw new BoardError(decided.error.code, decided.error.message);
    const go = discoveryPromotion(asked, decided.value, now, []);
    if (go === null) throw new BoardError('invalid', 'the Discovery could not begin (nothing was written)');
    const triaged = withEvent(
      { ...asked, work: decided.value.work },
      {
        type: 'triaged',
        kind: 'find-out',
        size: record.size,
        risk: 'low',
        route: decided.value.route,
        made: [],
        lane: workLaneOfTask({ work: decided.value.work, assignee: ferret }),
      },
      by,
    );
    return withEvent(
      { ...triaged, work: go.work, laneId: go.lane },
      { type: 'staged', from: go.from, to: go.to, reason: go.reason, lane: go.lane },
      by,
    );
  }
}
