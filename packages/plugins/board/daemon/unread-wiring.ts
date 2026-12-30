/** What the owner has not read, over the board's ports: put on a task, found again, and ended (`contract/work-blocks.ts`). */
import { createHash } from 'node:crypto';
import {
  MAX_TASK_NOTE_LENGTH,
  TO_READ_PREFIX,
  type Task,
  type TaskActionRequest,
  type TaskId,
  UNREAD_KIND,
  unreadOf,
} from '../contract/index.ts';
import type { UnreadTasks } from './adapters/store/unread-tasks.ts';
import type { UnreadMarks } from './job-result-wiring.ts';

export interface UnreadNeeds {
  readonly found: Pick<UnreadTasks, 'all'>;
  readonly get: (task: TaskId) => Promise<Pick<Task, 'worldBlocks'> | undefined>;
  /** A write on a task as the daemon; with a request id it is done once. */
  readonly act: (task: TaskId, action: TaskActionRequest, requestId?: string) => Promise<unknown>;
}

/** A line of the story has a limit, and what he reads there is whole: it goes on in the next line, cut between two words where there are any. */
export const inLines = (text: string, most: number): readonly string[] => {
  const lines: string[] = [];
  let rest = text.trim();
  while (rest.length > most) {
    const cut = Math.max(rest.lastIndexOf('\n', most), rest.lastIndexOf(' ', most));
    // No break in the first half: a cut there would make lines of nearly nothing.
    const at = cut > most / 2 ? cut : most;
    lines.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  return rest === '' ? lines : [...lines, rest];
};

export const unreadWiring = ({ found, get, act }: UnreadNeeds): UnreadMarks => {
  const end: UnreadMarks['end'] = async (task, why) => {
    await act(task, { action: 'unblock', kind: UNREAD_KIND, reason: why });
  };
  return {
    tasks: async () => await found.all(),
    put: async (task, line, toRead, key) => {
      // The entry first: what he reads there is every line written since it was put.
      await act(task, { action: 'block', kind: UNREAD_KIND, reason: line });
      for (const [at, text] of inLines(toRead, MAX_TASK_NOTE_LENGTH - TO_READ_PREFIX.length).entries()) {
        const digest = createHash('sha256').update(text).digest('hex').slice(0, 24);
        await act(
          task,
          { action: 'note', text: `${TO_READ_PREFIX}${text}` },
          `board.unread.${key}.${String(at)}.${digest}`,
        );
      }
    },
    end,
    over: async (mine, still, why) => {
      const failed: unknown[] = [];
      for (const task of await found.all())
        try {
          const line = still.has(task) ? undefined : unreadOf((await get(task)) ?? {})?.note;
          if (line !== undefined && mine(line, task)) await end(task, why);
        } catch (error) {
          failed.push(error);
        }
      // One that takes no writes holds back none behind it.
      if (failed.length > 0) throw failed[0];
    },
  };
};
