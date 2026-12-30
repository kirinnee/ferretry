/**
 * THE WINDOW PROOF (Work wiring E14): what the board answers when loops says a watch's window ended. It moves no task: `proofVerdict` says
 * whether the window proves the watch's parent, and the lead reads that with the commands that are its own to run. Anything thrown but a refusal
 * is the board being unavailable, and the caller asks again.
 */
import { type Task, type TaskId, type WindowEnd, WindowEndSchema, type WindowEnded } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { proofVerdict } from './prove-rules.ts';
import type { WorkPorts } from './stage-service.ts';
import { unreadFields } from './unread-fields.ts';

const capital = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

export class ProveService {
  constructor(private readonly ports: Pick<WorkPorts, 'store'>) {}

  async windowEnded(watchId: TaskId, told: WindowEnd): Promise<WindowEnded> {
    // The facts arrive over a port: they are read as untrusted as any request (a `canProve` on a window that did not pass quiet is no fact).
    const parsed = WindowEndSchema.safeParse(told);
    if (!parsed.success)
      throw new BoardError('invalid', `the board cannot read the window end: ${unreadFields(parsed.error)}`);
    const end = parsed.data;
    const watch = await this.ports.store.get(watchId);
    if (watch === undefined) throw new BoardError('not-found', `there is no task &${watchId} on this machine`);
    if (watch.work.kind !== 'watch')
      throw new BoardError('invalid', `&${watchId} is not a watch task: only a watch has a window`);
    const parent = watch.parent === null ? undefined : await this.ports.store.get(watch.parent.id);
    const verdict = proofVerdict(watch, parent, end);
    // The watch first: a wait the parent holds on it is over with it.
    const over = isOver(watch);
    const standing = over ? ('already-done' as const) : ('kept' as const);
    const own = over ? [] : [`fy task stage ${watchId} done`];
    if (verdict.kind === 'none' || parent === undefined)
      return {
        watch: standing,
        proof: 'none',
        reason: `${verdict.kind === 'none' ? capital(verdict.reason) : 'It proves nothing'}${nextWords(own)}.`,
      };
    if (verdict.kind === 'already')
      return {
        watch: standing,
        proof: 'already',
        proved: parent.id,
        reason: `&${parent.id} was already proven${nextWords(own)}.`,
      };
    return {
      watch: standing,
      // Nothing moved: the sentence says what the window proves and what its lead types.
      proof: 'none',
      reason: `It proves &${parent.id}${nextWords([
        ...own,
        ...(verdict.from === 'built' ? [`fy task stage ${parent.id} proven`] : []),
        `fy task stage ${parent.id} done`,
      ])}.`,
    };
  }
}

const isOver = (task: Task): boolean =>
  task.dropped !== null || ['done', 'dropped', 'superseded'].includes(task.work.stage);

const nextWords = (commands: readonly string[]): string =>
  commands.length === 0 ? '' : ` (next: ${commands.join(', then ')})`;
