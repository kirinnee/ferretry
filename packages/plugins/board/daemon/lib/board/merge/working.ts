import type { Task, TaskId } from '../../../../contract/index.ts';
import { BoardIndex } from '../graph.ts';

/** The tasks of one act while it is decided: what one step changed is what the next one reads. Only what really changed comes out. */
export class Working {
  private readonly tasks: Map<TaskId, Task>;
  private readonly changed = new Set<TaskId>();
  private kept: BoardIndex | undefined;

  constructor(
    cards: readonly Task[],
    private readonly machineId: string,
  ) {
    this.tasks = new Map(cards.map(task => [task.id, task]));
  }

  get index(): BoardIndex {
    this.kept ??= new BoardIndex([...this.tasks.values()], this.machineId);
    return this.kept;
  }

  get(id: TaskId): Task | undefined {
    return this.tasks.get(id);
  }

  put(task: Task): void {
    this.tasks.set(task.id, task);
    this.changed.add(task.id);
    this.kept = undefined;
  }

  written(): readonly Task[] {
    return [...this.changed].flatMap(id => this.tasks.get(id) ?? []);
  }
}
