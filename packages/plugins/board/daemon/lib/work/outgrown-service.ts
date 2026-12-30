/**
 * THE ONE QUESTION TO A TINY TASK THAT GREW (`outgrown.ts` is the rule), from what git counts after a turn of its ferret. It is a line for its lead beside its next
 * message, and it holds nothing back. The line in the task's story is written BEFORE the question is given out, so it is asked once, also after a restart.
 * Whatever cannot be read asks nothing.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { askedNote, isOutgrown, isTinyAtWork, sizedByOwner, sizeOf, stillTinyWords, wasAsked } from './outgrown.ts';
import type { RealChange } from './real-change.ts';

export interface OutgrownPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** What git says was changed for the task, with the lines of what is not committed. */
  readonly count: (task: Task) => Promise<RealChange>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  readonly tell: (task: Task, words: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

export class OutgrownService {
  constructor(private readonly ports: OutgrownPorts) {}

  /** Whether the question about `id` was given out just now. Never rejects. */
  async asks(id: TaskId): Promise<boolean> {
    try {
      const task = await this.ports.get(id);
      if (task === undefined || !isTinyAtWork(task) || sizedByOwner(task) || wasAsked(task)) return false;
      const size = sizeOf(await this.ports.count(task));
      if (size === undefined || !isOutgrown(size)) return false;
      await this.ports.note(id, askedNote(size), `board.outgrown.${id}`);
      await this.ports.tell(task, stillTinyWords(task, size));
      return true;
    } catch (error) {
      this.ports.warn(`whether ${formatTaskRef({ id })} is still tiny was not looked at: ${String(error)}`);
      return false;
    }
  }
}
