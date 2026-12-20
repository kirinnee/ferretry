/**
 * The units read (Work wiring W2): the open board, handed through the pure rule, as the route answers it.
 * A read: it writes nothing, so looking at the units never changes them. The board is read the way every whole-board derivation reads
 * it (`openWorking`: the open tasks and what they name), so a wait on a task that closed a moment ago still resolves.
 */
import type { Task } from '../../../contract/index.ts';
import type { WorkUnitsReport } from '../../../contract/work-units.ts';
import { deriveUnits, unitTasksOf } from './units.ts';

export interface WorkUnitsPorts {
  /** Every task the open board shows, with the tasks they name. */
  readonly tasks: () => Promise<readonly Task[]>;
  /** The injected clock's instant. */
  readonly now: () => string;
}

export class WorkUnitsRead {
  constructor(private readonly ports: WorkUnitsPorts) {}

  async read(): Promise<WorkUnitsReport> {
    const tasks = await this.ports.tasks();
    return { at: this.ports.now(), units: [...deriveUnits(unitTasksOf(tasks))] };
  }
}
