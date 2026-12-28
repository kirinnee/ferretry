/**
 * WHAT A TASK'S FERRET DOES AFTER THE OWNER'S YES when it starts the rounds itself: it types this command, and it builds nothing. Loops refuses the start from
 * anyone but the ferret that holds the task, so nobody else is told to.
 */
import { formatTaskRef, type Task } from '../../../contract/index.ts';
import { needsRounds } from './needs-rounds.ts';

/** The command, letter for letter as Loops shows it (a test compares the two). */
export const roundStartCommand = (task: string): string =>
  `fy round start ${task} --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`;

/** Whether the ferret told is the one that starts this task's rounds: the task needs them, and that ferret holds it. */
export const startsItsRounds = (task: Task): boolean =>
  needsRounds(task) && (task.assignee ?? task.owner) === task.owner;

export const roundsByHand = (task: Pick<Task, 'id'>): string =>
  `start the rounds of ${formatTaskRef(task)} and build nothing yourself: ${roundStartCommand(task.id)} (your own folder or one inside it; the reviewer on another runtime than the builder).`;
