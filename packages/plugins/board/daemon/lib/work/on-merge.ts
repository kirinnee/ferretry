/**
 * "WHEN IT IS MERGED, MOVE IT FROM X TO Y": a word a task's lead says before (`fy task on-merge`; docs/board.md "A merge wakes the lead").
 *
 * - The Board carries it out as the lead's OWN move, by the same call, so it may what `fy task stage` of that lead may, and what it goes without stands in the story as after
 *   a move by hand. A task that changed hands is moved in the name of the lead it has then.
 * - FROM X COUNTS: a task that stands elsewhere by then is not moved, and the story says why.
 * - TO DONE it is no second word beside a done that is kept (`lead-done.ts`): it IS that one, so a task has one word for its merge and never two. The later one counts.
 * - Only who leads the task says it and takes it back, as only a lead moves one.
 */
import {
  formatTaskRef,
  livePrs,
  MAX_TASK_NOTE_LENGTH,
  type OnMerge,
  type OnMergeRequest,
  prUrlParts,
  samePr,
  type Task,
  type TaskId,
  type WorkMoveResponse,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { withEvent } from '../board/task-actions.ts';
import { writeStamp } from '../board/working-index.ts';
import { mergedAll } from './github-moves.ts';
import { MOVED_REASON, notMovedNote } from '../../../contract/work/merge-story.ts';
import { isDoneKept } from './lead-done.ts';
import { prStillOpen } from './quick-path.ts';
import type { WorkHost, WorkPorts, WorkService } from './stage-service.ts';

/** Whether what the word waits for has happened. */
export const isOnMergeDue = (task: Task, word: OnMerge): boolean => {
  const { pr } = word;
  if (pr === undefined) return mergedAll(task);
  return livePrs(task).some(each => samePr(each.url, pr) && each.state === 'merged');
};

const without = (task: Task): Task => {
  const { onMerge: _word, ...links } = task.links;
  const { doneSignalledAt: _done, ...work } = task.work;
  return { ...task, links, work };
};

const invalid = (message: string): BoardError => new BoardError('invalid', message);
const numberOf = (url: string): string => `#${String(prUrlParts(url)?.number ?? url)}`;

export class OnMergeService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: Pick<WorkHost, 'write' | 'afterWrite'>,
    private readonly work: Pick<
      WorkService,
      'answerOf' | 'repeated' | 'responseOf' | 'requireCard' | 'requireLeads' | 'move'
    >,
    /** Whether this machine looks at GitHub at all. */
    private readonly watching: () => boolean,
  ) {}

  /** `fy task on-merge`: says the word, or takes it back. */
  async say(id: TaskId, request: OnMergeRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse> {
    let replayed = false;
    const stamp =
      requestId === undefined
        ? undefined
        : writeStamp(caller, requestId, { id, onMerge: request }, () => (replayed = true));
    const seen = await this.work.answerOf(stamp);
    if (seen !== undefined) return this.work.repeated(seen.answer);
    // archived: refuse (default) — a word about a task of an archived board is turned away, inside this write.
    const next = await this.host.write(
      id,
      async current => {
        const task = this.work.requireCard(current, id);
        await this.work.requireLeads(caller, task);
        const { told, next: said } = 'off' in request ? this.takenBack(task) : this.said(task, request, caller);
        const context = { now: this.ports.clock.now(), actor: await this.ports.actorOf(caller) };
        const stored = this.ports.valid(withEvent(said, { type: 'note', text: told }, context));
        const response = await this.work.responseOf(stored, [], { made: [], next: `${formatTaskRef(task)}: ${told}.` });
        return { task: stored, result: { task: stored, response }, answer: { response } };
      },
      stamp,
    );
    if (replayed || next === undefined) return this.work.repeated((await this.work.answerOf(stamp))?.answer);
    await this.host.afterWrite(caller, next.task, [next.task.projectId]);
    return next.response;
  }

  private takenBack(task: Task): { readonly told: string; readonly next: Task } {
    if (task.links.onMerge === undefined && task.work.doneSignalledAt === undefined)
      throw invalid(`${formatTaskRef(task)} has no word for its merge, so there is nothing to take back`);
    return { told: 'nothing is moved on the merge any more', next: without(task) };
  }

  private said(
    task: Task,
    request: Exclude<OnMergeRequest, { readonly off: true }>,
    caller: BoardCaller,
  ): { readonly told: string; readonly next: Task } {
    const ref = formatTaskRef(task);
    const { to, pr } = request;
    const from = request.from ?? task.work.stage;
    if (!this.watching())
      throw invalid(
        'this machine does not look at GitHub (github.watch in config/board.yaml is off), so it would never see the merge: turn it on, or move the task yourself',
      );
    if (task.dropped !== null || ['done', 'superseded'].includes(task.work.stage))
      throw invalid(`${ref} is ${task.dropped === null ? task.work.stage : 'dropped'}: no merge moves it any more`);
    if (from === to) throw invalid(`${ref} would go from ${from} to ${to}, which is no move`);
    const live = livePrs(task);
    if (pr !== undefined && !live.some(each => samePr(each.url, pr)))
      throw invalid(`${numberOf(pr)} is not linked to ${ref}: link it first (fy task link ${task.id} --pr <url>)`);
    const at = this.ports.clock.now();
    const word: OnMerge = {
      ...{ from, to, at },
      ...(pr === undefined ? {} : { pr }),
      ...(caller.kind === 'ferret' ? { by: caller.ferret } : {}),
    };
    if (isOnMergeDue(task, word)) throw invalid(`it is merged already, so move it now: fy task stage ${task.id} ${to}`);
    const which = pr === undefined ? 'its last open pull request' : `PR ${numberOf(pr)}`;
    if (to !== 'done')
      return {
        told: `when ${which} is merged, it goes from ${from} to ${to}${live.some(prStillOpen) ? '' : ' (none is linked yet, and one that is linked later counts)'}`,
        next: { ...without(task), links: { ...task.links, onMerge: word } },
      };
    if (!live.some(prStillOpen))
      throw invalid(`${ref} has no open pull request yet: link it first (fy task link ${task.id} --pr <url>)`);
    if (from !== task.work.stage)
      throw invalid(`${ref} stands at ${task.work.stage}, not at ${from}: a word for done counts from where it stands`);
    if (pr !== undefined && live.filter(prStillOpen).length > 1)
      throw invalid(
        `${ref} has more than one open pull request, and it is done after the last of them: leave --pr out`,
      );
    const kept = without(task);
    return {
      told: 'when its last open pull request is merged, it is done',
      next: { ...kept, links: { ...kept.links, onMerge: word }, work: { ...kept.work, doneSignalledAt: at } },
    };
  }

  /**
   * Carries the word out where what it waits for has happened: the lead's own move, and then the word is over. Asked at every look, and the move has one name, so a
   * stop in the middle moves nothing twice. The task as it is now; `undefined`: nothing was to do.
   */
  async carryOut(task: Task): Promise<Task | undefined> {
    const word = task.links.onMerge;
    if (word === undefined || task.dropped !== null || !isOnMergeDue(task, word)) return undefined;
    // A done said since is the later word, and it ends the task by itself.
    if (isDoneKept(task) || task.work.stage === word.to) return await this.over(task.id, word);
    if (task.work.stage !== word.from)
      return await this.over(task.id, word, `it stands at ${task.work.stage} by now, not at ${word.from}`);
    try {
      await this.work.move(
        task.id,
        { stage: word.to, reason: MOVED_REASON },
        { kind: 'ferret', ferret: task.owner },
        `on-merge:${task.id}:${word.at}`,
      );
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      return await this.over(task.id, word, error.message);
    }
    return await this.over(task.id, word);
  }

  /** The word is over; `why`: it moved nothing, and the story says so. */
  private async over(id: TaskId, word: OnMerge, why?: string): Promise<Task> {
    const task = await this.host.write<Task>(
      id,
      async current => {
        const held = this.work.requireCard(current, id);
        // Another word was said meanwhile: that one stands.
        if (held.links.onMerge?.at !== word.at) return { task: null, result: held };
        const { onMerge: _over, ...links } = held.links;
        const context = { now: this.ports.clock.now(), actor: { kind: 'daemon' } as const };
        const text =
          why === undefined ? undefined : notMovedNote(`${why} (it was to go from ${word.from} to ${word.to})`);
        const cleared = { ...held, links };
        const stored = this.ports.valid(
          text === undefined
            ? cleared
            : withEvent(cleared, { type: 'note', text: text.slice(0, MAX_TASK_NOTE_LENGTH) }, context),
        );
        return { task: stored, result: stored };
      },
      undefined,
      { archived: 'maintain' },
    );
    await this.host.afterWrite({ kind: 'daemon' }, task, [task.projectId]);
    return task;
  }
}
