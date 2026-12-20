/** The retarget rule beside depend(): explicit edits still swap; converging conditions keep the later Work milestone. */
import { CARD_BLOCK_EVENTS, type BoardDependency } from '../../../contract/index.ts';
import { freedEventOf } from '../work/open.ts';
import { BoardError } from './errors.ts';

/** A retarget keeps one row per target without letting row order weaken either effective condition. */
export function convergeWaits(a: BoardDependency, b: BoardDependency): BoardDependency {
  if (a.task.id !== b.task.id || a.task.machineId !== b.task.machineId)
    throw new BoardError('invalid', 'only waits on the same task can converge');
  const freeA = a.override !== undefined || a.freedAt !== undefined;
  const freeB = b.override !== undefined || b.freedAt !== undefined;
  if (freeA !== freeB) return freeA ? b : a;
  const eventA = freedEventOf(a.until, a.freedBy);
  const eventB = freedEventOf(b.until, b.freedBy);
  if (!freeA && eventA !== eventB) {
    const first = (CARD_BLOCK_EVENTS as readonly string[]).indexOf(eventA);
    const second = (CARD_BLOCK_EVENTS as readonly string[]).indexOf(eventB);
    if (first < 0 || second < 0)
      throw new BoardError(
        'invalid',
        `cannot order converging conditions ${eventA} and ${eventB}; resolve their manual holds first`,
      );
    return first > second ? a : b;
  }
  // Equivalent conditions keep a deterministic original row, including its human evidence and note.
  return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
}
