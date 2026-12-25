/**
 * THE WINDOW PROOF (Work wiring E14): what the board does when loops says a watch's window ended. Two stage moves at most,
 * each the board's own task write (`WorkHost.write`) deciding through part A's table (`stagedWork`), so the stamp, the
 * `card.moving` ask and the change feed are the board's and not a second copy:
 *
 * 1. the watch task goes `work → done` (a window that passed, or a stop, is finished work);
 * 2. when `proofVerdict` says the window proves its parent, the parent goes `built → proven → done`.
 *
 * Order matters: the watch is done FIRST, because a make task that waits on its watch cannot be proven while the wait is
 * open (`stagedWork` refuses a move past `work` while a dependency is not done). Each move is idempotent by the task's own
 * stage (a task already there answers "already"), so a call that stopped half way, or is repeated, finishes the job and moves
 * nothing twice. The caller is the daemon (the loops plugin through the board port): it needs no standing on the task, because
 * it decides nothing; the board does.
 *
 * A refusal of a move (the table, a wait, an archived board) is an ANSWER, not an error, and is told in a sentence: the lead
 * moves the task by hand. Anything thrown is the board being unavailable, and the caller tries again.
 */
import {
  type CardStage,
  type Task,
  type TaskId,
  type WindowEnd,
  WindowEndSchema,
  type WindowEnded,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { withEvent } from '../board/task-actions.ts';
import { waitingOn } from './dependencies.ts';
import { proofVerdict } from './prove-rules.ts';
import { stagedWork } from './stage-rules.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import { unreadFields } from './unread-fields.ts';

const DAEMON: BoardCaller = { kind: 'daemon' };

/** The one outcome of a single move: it happened, the task was already there, or the table said no (with the sentence). */
type Step = { readonly kind: 'moved' | 'already' } | { readonly kind: 'refused'; readonly why: string };

export class ProveService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
  ) {}

  async windowEnded(watchId: TaskId, told: WindowEnd): Promise<WindowEnded> {
    // The facts arrive over a port: they are read as untrusted as any request (a `canProve` on a window that did not pass quiet is no fact).
    const parsed = WindowEndSchema.safeParse(told);
    if (!parsed.success)
      throw new BoardError('invalid', `the board cannot read the window end: ${unreadFields(parsed.error)}`);
    const end = parsed.data;
    const watch = await this.ports.store.get(watchId);
    if (watch === undefined) throw new BoardError('not-found', `there is no task &${watchId} on this machine`);
    if (watch.work?.kind !== 'watch')
      throw new BoardError('invalid', `&${watchId} is not a watch task: only a watch has a window`);
    // The watch first: a wait the parent holds on it is freed by this move, and the proof below needs it freed.
    const finished = await this.advance(
      watchId,
      'done',
      end.state === 'stopped' ? 'the watch was stopped' : 'the watch window passed',
    );
    const parentId = watch.parent?.id;
    const parent = parentId === undefined ? undefined : await this.ports.store.get(parentId);
    const verdict = proofVerdict(watch, parent, end);
    const watchResult =
      finished.kind === 'moved' ? 'done' : finished.kind === 'already' ? 'already-done' : ('kept' as const);
    const watchNote = finished.kind === 'refused' ? ` The watch itself stays: ${finished.why}.` : '';
    if (verdict.kind === 'none')
      return { watch: watchResult, proof: 'none', reason: `${capital(verdict.reason)}.${watchNote}` };
    if (verdict.kind === 'already' || parent === undefined || parentId === undefined)
      return {
        watch: watchResult,
        proof: 'already',
        proved: parentId,
        reason: `&${parentId ?? watchId} was already proven.${watchNote}`,
      };
    const reason = `the window of &${watchId} passed quiet with ${String(end.checks)} of ${String(end.expected)} checks`;
    if (verdict.from === 'built') {
      const proven = await this.advance(parentId, 'proven', reason);
      if (proven.kind === 'refused')
        return { watch: watchResult, proof: 'none', reason: `&${parentId} was not proven: ${proven.why}.${watchNote}` };
    }
    const done = await this.advance(parentId, 'done', reason);
    if (done.kind === 'refused')
      return {
        watch: watchResult,
        proof: 'none',
        reason: `&${parentId} is proven but not done: ${done.why}.${watchNote}`,
      };
    return {
      watch: watchResult,
      proof: 'proven',
      proved: parentId,
      reason: `&${parentId} is proven and done: ${reason}.${watchNote}`,
    };
  }

  /** One stage move by the daemon, one task write: idempotent by the stage the task stands at. */
  private async advance(id: TaskId, to: CardStage, reason: string): Promise<Step> {
    const step = await this.host.write<{ readonly step: Step; readonly written: Task | null }>(id, async current => {
      if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this machine`);
      if (current.work?.stage === to || (to === 'done' && current.work?.stage === 'done'))
        return { task: null, result: { step: { kind: 'already' }, written: null } };
      const now = this.ports.clock.now();
      const decided = stagedWork(current, { stage: to, reason }, now, await waitingOn(current, this.ports));
      if (!decided.ok)
        return { task: null, result: { step: { kind: 'refused', why: decided.error.message }, written: null } };
      const { work, from } = decided.value;
      const lane = workLaneOfTask({ work, assignee: current.assignee }) ?? 'new';
      const actor = await this.ports.actorOf(DAEMON);
      const written = this.ports.valid(
        withEvent({ ...current, work, laneId: lane }, { type: 'staged', from, to, reason, lane }, { now, actor }),
      );
      return { task: written, result: { step: { kind: 'moved' }, written } };
    });
    if (step.written !== null) await this.host.afterWrite(DAEMON, step.written, [step.written.projectId]);
    return step.step;
  }
}

const capital = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
