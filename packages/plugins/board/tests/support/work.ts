import { type Task, type WorkBlock } from '../../contract/index.ts';
import { boardTask } from './board.ts';

/** A stored `work` block: a make task at `work`, no extras. */
export const workBlock = (overrides: Partial<WorkBlock> = {}): WorkBlock => ({
  kind: 'make',
  stage: 'work',
  ...overrides,
});

/** A task carrying a `work` block. */
export const workTask = (work: Partial<WorkBlock> = {}, overrides: Partial<Task> = {}): Task =>
  boardTask({ work: workBlock(work), ...overrides });

export const TOPIC = { ferret: 'lead', id: 'A7' } as const;
