/**
 * THE ADMISSION OF A MOVE (Work wiring): the one way a write that may land a task at a stage needing every wait cleared is let in.
 * A move into such a stage reads the STORED clash waits, so it takes the same section the GitHub watcher's batch holds from its
 * first cache write to its settle, and settles first when a write there left the queue owed: it can never be admitted on waits the
 * queue has not stored yet. The stage move (`WorkService.move`) and the round outcome (`RoundOutcomeService.passed`) both come through
 * here, so a judged pass has no second path to `built`.
 */
import { heldThenFollowed } from '../board/section-followups.ts';
import { DEPENDENCY_SECTION } from '../board/service.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';

/**
 * Runs `write` inside the dependency section (told so: `inSection`), after settling a queue a write there left owed, when
 * `inside` is set; otherwise just runs it outside.
 */
export const admitted = async <T>(
  ports: Pick<WorkPorts, 'serial'>,
  host: Pick<WorkHost, 'settlePending'>,
  inside: boolean,
  write: (inSection: boolean) => Promise<T>,
): Promise<T> =>
  inside
    ? await heldThenFollowed(ports.serial, DEPENDENCY_SECTION, async follow => {
        await host.settlePending(follow);
        return await write(true);
      })
    : await write(false);
