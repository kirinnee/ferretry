/**
 * What Loops says of a task's course (hook `board.course`, declared by Board): the live ferrets of its rounds, from the roles the runner
 * recorded and not yet seen ended, kept to the board's ONE roster snapshot; the tasks a watch runs on; and the tasks a loop has really taken
 * (its run is active): such a task is the loop's to finish. A task no loop took is held by nothing here.
 */
import type { CourseHold, TaskCourse } from '@ferretry/plugin-board/contract';
import type { RoundRunRow } from '../../contract/index.ts';
import { type RoundStore, UNENDED_ROLES_MAX } from './round-store.ts';

const loopHasIt = (task: string): string =>
  `a loop works on &${task} now and moves it to built when it passes: wait for its word, or end the loop first (fy round stop ${task})`;

export const courseSource = (
  rounds: Pick<RoundStore, 'unendedRoles'>,
  /** The tasks whose watch is active, one that waits for the owner's yes too; it throws when they cannot be read. */
  watched: () => Promise<readonly string[]>,
  runs: { get(task: string): Promise<RoundRunRow | undefined> },
): TaskCourse => ({
  open: watched,
  holds: async tasks => {
    const held = new Map<string, CourseHold>();
    for (const { task } of tasks) {
      const run = await runs.get(task);
      if (run?.state === 'active') held.set(task, { why: loopHasIt(task), key: `run-${String(run.generation)}` });
    }
    return held;
  },
  workers: async roster => {
    const roles = await rounds.unendedRoles();
    // A full page may have left roles out: part of the answer is no answer, so the board treats capacity as unknown.
    if (roles.length >= UNENDED_ROLES_MAX)
      throw new Error(`the round roles list is full (${UNENDED_ROLES_MAX}): some live roles may be missing`);
    return (
      roles
        .filter(role => roster.has(role.ferret))
        // A role of a round that has closed still holds its place; it only stops filling the run's reservation.
        .map(role => ({
          task: role.task,
          ferret: role.ferret,
          project: role.project,
          ...(role.open === 0 ? { open: false } : {}),
        }))
    );
  },
});
