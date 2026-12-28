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
  wasAsked,
  wasLookedAt,
} from './outgrown.ts';
import { type LooseDone, looseDoneWords } from './loose-done.ts';
import type { RealChange } from './real-change.ts';
import { backAtWork } from './slot-wait.ts';
import { endsByItself } from './tiny-done.ts';

export interface OutgrownPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  /** What git says was changed for the task, with the lines of what is not committed. */
  readonly count: (task: Task) => Promise<RealChange>;
  /** What still holds a finished task of which the change is loose (`loose-done.ts`); `undefined`: nothing does. */
  readonly loose: (task: Task, change: RealChange) => Promise<LooseDone | undefined>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** Whether loop or no loop is asked at a triage here. */
  readonly loops: () => boolean;
  readonly warn: (message: string) => void;
}

/** The question for a task: who answers it, and its words. */
export interface StillTiny {
  readonly task: Task;
  readonly words: string;
  /** Nobody has to do anything, so it is only the answer to a command. */
  readonly quiet?: true;
}

export class OutgrownService {
  constructor(private readonly ports: OutgrownPorts) {}

  /** The question, when `id` has to be asked now; `undefined`: it goes on. `atDone`: it is about to end, so a change nobody can count is said in its story. Never rejects. */
  async question(id: TaskId, atDone: boolean): Promise<StillTiny | undefined> {
    try {
      const read = await this.ports.get(id);
      const task = atDone && read !== undefined ? backAtWork(read) : read;
      if (task === undefined || !isTinyAtWork(task) || sizedByOwner(task) || wasLookedAt(task)) return undefined;
      const change = await this.ports.count(task);
      const size = sizeOf(change);
      if (size === undefined) {
        const why = change.kind === 'read' ? 'nobody knows why' : change.why;
        if (atDone) await this.ports.note(id, uncountedNote(why), `board.outgrown-uncounted.${id}`);
        return undefined;
      }
      if (!isOutgrown(size)) return undefined;
      const ends = atDone && (await this.ports.loose(task, change)) === undefined;
      await this.ports.note(id, askedNote(size), `board.outgrown.${id}`);
      return { task, words: stillTinyWords(task, size, { loops: this.ports.loops(), ends }) };
    } catch (error) {
      this.ports.warn(`whether ${formatTaskRef({ id })} is still tiny was not looked at: ${String(error)}`);
      return undefined;
    }
  }

  /** A ferret says done of a task it was asked about before: what it reads when that is only its answer and ends nothing yet. `undefined`: the done goes through. Never rejects. */
  async heard(id: TaskId): Promise<StillTiny | undefined> {
    try {
      const read = await this.ports.get(id);
      const task = read === undefined ? undefined : backAtWork(read);
      if (task === undefined || !endsByItself(task) || !wasAsked(task)) return undefined;
      const held = await this.ports.loose(task, await this.ports.count(task));
      if (held === undefined) return undefined;
      return { task, words: looseDoneWords(task, held), ...(held.why === 'waits' ? { quiet: true as const } : {}) };
    } catch (error) {
      this.ports.warn(`whether ${formatTaskRef({ id })} still waits for the owner was not looked at: ${String(error)}`);
      return undefined;
    }
  }
}
