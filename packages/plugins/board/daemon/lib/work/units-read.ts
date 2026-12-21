/**
 * The units read (Work wiring W2): the tasks that can be in a unit, handed through the pure rule, as the route answers it.
 * A read: it writes nothing, so looking at the units never changes them.
 *
 * It asks the store for the ELIGIBLE set by stage ({@link UNIT_READ_STAGES}), the same way for every task: a `proven` task (stored
 * in the closed lane) is found like a `work` one, and a task a wait names that is not at those stages is simply not there.
 */
import type { TaskId } from '../../../contract/index.ts';
import type { WorkUnitsReport } from '../../../contract/work-units.ts';
import type { BoardStore } from '../board/ports.ts';
import { deriveUnits, UNIT_READ_STAGES, unitTasksOf } from './units.ts';

export interface WorkUnitsPorts {
  readonly store: Pick<BoardStore, 'workAt'>;
  /** The injected clock's instant. */
  readonly now: () => string;
}

export class WorkUnitsRead {
  constructor(private readonly ports: WorkUnitsPorts) {}

  async read(): Promise<WorkUnitsReport> {
    const unreadable: TaskId[] = [];
    const tasks = await this.ports.store.workAt(UNIT_READ_STAGES, { onQuarantined: ids => unreadable.push(...ids) });
    return {
      at: this.ports.now(),
      units: [...deriveUnits(unitTasksOf(tasks))],
      ...(unreadable.length === 0 ? {} : { unreadable: [...new Set(unreadable)] }),
    };
  }
}
