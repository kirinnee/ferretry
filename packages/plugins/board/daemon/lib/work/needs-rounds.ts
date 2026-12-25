import type { Task } from '../../../contract/index.ts';
import { isQuick } from './quick-path.ts';

/** Whether a task is built by rounds: every make task but a quick one. A tiny task without the quick mark may still carry a high risk. */
export const needsRounds = (task: Pick<Task, 'work'>): boolean => task.work?.kind === 'make' && !isQuick(task);
