/**
 * A LOOP THAT STANDS STILL (docs/board.md "Loops switched off"). The loop wakes the ferret that holds its task; switched off it wakes nobody,
 * so a task a loop has taken would wait in silence. After a start with Loops off each such task at work gets one line in its history
 * and its holder one message: go on without. After a start with Loops on again the same tasks say that too, so nobody builds beside a loop.
 *
 * THE MARK IS THE TASK'S HISTORY, so a restart repeats nothing and no field is added. Which task a loop has taken stands there too ({@link markLoop}):
 * while Loops is off nobody can be asked. A task from before that line counts by the answer an older build kept for it.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import type { AlertAbout } from '../board/alert-sends.ts';
import type { LoopDecisions } from './loop-decisions.ts';

const OFF = 'Loops is off: the loop of this task stands still, and its ferret goes on without it';
const ON = 'Loops is on again: a loop of this task that was running goes on';
const TOOK = 'A loop works on this task now';
const LEFT = 'The loop of this task has ended';

/** The last line the Board itself wrote that is one of `lines`. */
const lastOf = (task: Task, lines: readonly string[]): { readonly text: string; readonly seq: number } | undefined => {
  const said = task.history.findLast(
    event => event.type === 'note' && event.actor.kind === 'daemon' && lines.includes(event.text),
  );
  return said?.type === 'note' ? { text: said.text, seq: said.seq } : undefined;
};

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

/** Whether a loop has the task: by its own last line, else by the answer an older build kept. */
const hasLoop = async (task: Task, decisions: LoopStandsPorts['decisions']): Promise<boolean> => {
  const line = lastOf(task, [TOOK, LEFT]);
  if (line !== undefined) return line.text === TOOK;
  const kept = await decisions.kept(task.id);
  return kept !== undefined && kept !== 'unreadable' && kept.loop === 'yes';
};

/** Loops says whether a loop runs on `id` now: one line when it took the task, one when it ended, and none when that stands there already. */
export const markLoop = async (
  ports: Pick<LoopStandsPorts, 'get' | 'note' | 'warn'>,
  id: TaskId,
  runs: boolean,
): Promise<void> => {
  try {
    const task = await ports.get(id, { tail: LOOK_BACK });
    if (task === undefined) return;
    const last = lastOf(task, [TOOK, LEFT]);
    if ((last?.text === TOOK) === runs) return;
    await ports.note(id, runs ? TOOK : LEFT, `board.loop-mark-${id}-${String(last?.seq ?? 0)}`);
  } catch (error) {
    ports.warn(`board: the history of ${id} does not say whether a loop works on it: ${String(error)}`);
  }
};

/** Once after a start. One task that fails is warned about and looked at again at the next start; the others are told. */
export const sayLoopsStand = async (ports: LoopStandsPorts): Promise<void> => {
  const on = ports.loopsOn();
  for (const { id } of await ports.atWork()) {
    try {
      const task = await ports.get(id, { tail: LOOK_BACK });
      if (task === undefined || !(await hasLoop(task, ports.decisions))) continue;
      const last = lastOf(task, [OFF, ON]);
      // Never said: it was on. The same as last time: said already.
      if ((last === undefined || last.text === ON) === on) continue;
      const key = `loop-stands-${id}-${String(last?.seq ?? 0)}`;
      if (typeof task.assignee === 'string')
        await ports.tell(task.assignee, words(task, on), key, { task: id, start: false, news: true });
      await ports.note(id, on ? ON : OFF, `board.${key}`);
    } catch (error) {
      ports.warn(`board: the ferret of ${id} was not told that Loops is ${on ? 'on' : 'off'}: ${String(error)}`);
    }
  }
};
