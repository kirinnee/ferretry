/**
 * NOBODY ELSE HAS LOOKED AT ONE OF THE FOUR (sign-in, money, deleting, going live; the owner, 25 Dec: "Yes, only these four"). Where no
 * loop looks at such a task, no ferret finishes it and neither does the Board by itself: the owner gets one item, and only his answer ends
 * it (docs/board.md "The four, with nobody to look"). This is the ONE question every way to the end asks.
 *
 * The owner's own word stays through: his "no loop" (`loops.json`), and his "just do it" (`owner-go.ts`: at work with no approved plan).
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { fourAtTheEnd, neverTiny } from './never-tiny.ts';
import { onHisLeave } from './his-yes.ts';
import { isQuick } from './quick-path.ts';

/** Whether the task does something about one of the four, as `found` reads it. In an emergency the harm is stopped first. */
const oneOfTheFour = (task: Task, found: (task: Task) => unknown): boolean =>
  task.dropped === null &&
  (task.work.kind === 'make' || task.work.kind === 'act') &&
  task.work.triage?.emergency !== true &&
  task.work.origin?.kind !== 'mitigation' &&
  found(task) !== undefined;

/** At work on the owner's own "no plan", read in its story: a task with no approved plan is not taken for that alone. */
const onHisWord = (task: Task): boolean =>
  task.work.spec?.approved === undefined && !isQuick(task) && onHisLeave(task);

const ENDED: ReadonlySet<string> = new Set(['built', 'proven', 'done', 'superseded', 'dropped']);
const MAX_CLIMB = 32;

/** The nearest task above it (at any depth) that is about one of the four and has not ended: such a part is judged with the whole, whatever its own title says. */
export const wholeOfTheFour = async (
  task: Task,
  get: (task: TaskId) => Promise<Task | undefined>,
  /** Its wish alone, or at the end its plan's own risk too. */
  found: (task: Task) => unknown = neverTiny,
): Promise<Task | undefined> => {
  for (let at = task, climbed = 0; at.parent !== null && climbed < MAX_CLIMB; climbed += 1) {
    const parent = await get(at.parent.id as TaskId);
    if (parent === undefined) return undefined;
    if (oneOfTheFour(parent, found) && !ENDED.has(parent.work.stage)) return parent;
    at = parent;
  }
  return undefined;
};

export interface UnseenPorts {
  readonly loopsOn: () => boolean;
  readonly kept: (task: TaskId) => Promise<LoopDecision | 'unreadable' | undefined>;
  readonly get: (task: TaskId) => Promise<Task | undefined>;
}

/** Whether `task`, at work, is one of the four and nobody but its own ferret will have looked at it. */
export const unseenRead =
  (ports: UnseenPorts) =>
  async (task: Task): Promise<boolean> => {
    if (task.work.stage !== 'work' || !oneOfTheFour(task, fourAtTheEnd) || onHisWord(task)) return false;
    const kept = await ports.kept(task.id);
    const decision = kept === 'unreadable' ? undefined : kept;
    if (decision?.loop === 'no') {
      if (decision.by === 'owner') return false;
    } else if (ports.loopsOn()) return false;
    // A helper's part of such a task is looked at with the whole: the owner is asked once, at the end of the task it belongs to.
    return (await wholeOfTheFour(task, ports.get, fourAtTheEnd)) === undefined;
  };
