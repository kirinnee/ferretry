/**
 * A LOOP THAT STANDS STILL (docs/board.md "Loops switched off"). The loop wakes the ferret that holds its task; switched off it wakes nobody,
 * so a task decided for a loop would wait in silence. After a start with Loops off each such task at work gets one line in its history
 * and its holder one message: go on without. After a start with Loops on again the same tasks say that too, so nobody builds beside a loop.
 *
 * THE MARK IS THE TASK'S HISTORY, so a restart repeats nothing and no field is added.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import type { AlertAbout } from '../board/alert-sends.ts';
import type { LoopDecisions } from './loop-decisions.ts';

const OFF = 'Loops is off: the loop of this task stands still, and its ferret goes on without it';
const ON = 'Loops is on again: a loop of this task that was running goes on';

/** Enough of the newest history to find the last of these lines in. */
const LOOK_BACK = 200;

const words = (task: Task, on: boolean): string => {
  const ref = formatTaskRef(task);
  return on
    ? `Loops is on again. If a loop of ${ref} was running, it goes on: look with \`fy round status ${task.id}\` before you build more of it yourself.`
    : `Loops is off on this machine, so the loop of ${ref} stands still and nobody wakes you. Go on without it: build what is left yourself, run its checks, then \`fy task stage ${task.id} built --reason "…"\`.`;
};

export interface LoopStandsPorts {
  readonly loopsOn: () => boolean;
  /** The tasks at work; what cannot be read is left out. */
  readonly atWork: () => Promise<readonly Task[]>;
  readonly get: (id: TaskId, options: { readonly tail: number }) => Promise<Task | undefined>;
  readonly decisions: Pick<LoopDecisions, 'kept'>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly warn: (message: string) => void;
}

/** Once after a start. One task that fails is warned about and looked at again at the next start; the others are told. */
export const sayLoopsStand = async (ports: LoopStandsPorts): Promise<void> => {
  const on = ports.loopsOn();
  for (const { id } of await ports.atWork()) {
    try {
      const decision = await ports.decisions.kept(id);
      if (decision === undefined || decision === 'unreadable' || decision.loop === 'no') continue;
      const task = await ports.get(id, { tail: LOOK_BACK });
      if (task === undefined) continue;
      const said = task.history.filter(
        event => event.type === 'note' && event.actor.kind === 'daemon' && (event.text === OFF || event.text === ON),
      );
      const last = said.at(-1);
      // Never said: it was on. The same as last time: said already.
      if ((last === undefined || (last.type === 'note' && last.text === ON)) === on) continue;
      const key = `loop-stands-${id}-${String(last?.seq ?? 0)}`;
      if (typeof task.assignee === 'string')
        await ports.tell(task.assignee, words(task, on), key, { task: id, start: false });
      await ports.note(id, on ? ON : OFF, `board.${key}`);
    } catch (error) {
      ports.warn(`board: the ferret of ${id} was not told that Loops is ${on ? 'on' : 'off'}: ${String(error)}`);
    }
  }
};
