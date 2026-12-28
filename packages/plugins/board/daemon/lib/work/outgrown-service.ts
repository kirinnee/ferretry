/**
 * THE ONE QUESTION TO A TINY TASK THAT GREW (`outgrown.ts` is the rule). Asked from what git counts, before the task counts as done: at its ferret's done, at its move
 * to built or done, and when a turn of it ended. The line in the task's story is written BEFORE the question is given out, so it is asked once, also after a restart.
 * Whatever cannot be read asks nothing: the done goes through, and the story says that nobody counted.
 */
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import {
  askedNote,
  isOutgrown,
  isTinyAtWork,
  sizedByOwner,
  sizeOf,
  stillTinyWords,
  uncountedNote,
  wasLookedAt,
} from './outgrown.ts';
import type { RealChange } from './real-change.ts';

export interface OutgrownPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** What git says was changed for the task, with the lines of what is not committed. */
  readonly count: (task: Task) => Promise<RealChange>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** Whether loop or no loop is asked at a triage here. */
  readonly loops: () => boolean;
  readonly warn: (message: string) => void;
}

/** The question for a task: who answers it, and its words. */
export interface StillTiny {
  readonly task: Task;
  readonly words: string;
}

export class OutgrownService {
  constructor(private readonly ports: OutgrownPorts) {}

  /** The question, when `id` has to be asked now; `undefined`: it goes on. `atDone`: it is about to end, so a change nobody can count is said in its story. Never rejects. */
  async question(id: TaskId, atDone: boolean): Promise<StillTiny | undefined> {
    try {
      const task = await this.ports.get(id);
      if (task === undefined || !isTinyAtWork(task) || sizedByOwner(task) || wasLookedAt(task)) return undefined;
      const change = await this.ports.count(task);
      const size = sizeOf(change);
      if (size === undefined) {
        const why = change.kind === 'read' ? 'nobody knows why' : change.why;
        if (atDone) await this.ports.note(id, uncountedNote(why), `board.outgrown-uncounted.${id}`);
        return undefined;
      }
      if (!isOutgrown(size)) return undefined;
      await this.ports.note(id, askedNote(size), `board.outgrown.${id}`);
      return { task, words: stillTinyWords(task, size, this.ports.loops()) };
    } catch (error) {
      this.ports.warn(`whether ${formatTaskRef({ id })} is still tiny was not looked at: ${String(error)}`);
      return undefined;
    }
  }
}
