/**
 * A DISCOVERY AND THE TASKS THAT COME FROM IT, read from what each task itself holds: a next task names its Discovery (`work.origin`), and the
 * Discovery names its next tasks (`work.discovery.next`). No answer is copied: the page of a next task reads the Discovery's own. Pure.
 */
import type { TaskView } from '../../contract/index.ts';

type Worked = Pick<TaskView, 'work'>;

/** The Discovery a task comes from; `null` for a task that comes from none (a mitigation or a scoping has another origin). */
export const discoveryOfTask = ({ work }: Worked): string | null =>
  work.origin?.kind === 'discovery' ? work.origin.of : null;

const NONE: readonly string[] = [];

/** The tasks a Discovery ended with, in the order it named them. */
export const nextTasksOf = ({ work }: Worked): readonly string[] => work.discovery?.next ?? NONE;
