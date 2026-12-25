import type { AgendaBoardContext } from '@ferretry/core-asks/contract/v2';
import type { Task, TaskId } from '../../contract/index.ts';
import type { TaskRef } from '../../contract/refs.ts';
import type { BoardStore } from '../lib/board/ports.ts';

/** What Board's half of the agenda context reads, from the world Board already built. */
export interface BoardAgendaContextSources {
  /** The task a ferret works on (`config.focusTask`); `null` for none. */
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly task: (id: string) => Promise<Pick<Task, 'owner' | 'assignee'> | undefined>;
  /** The cards a ferret holds or works on, a page at a time by id, from the store's own index of them. */
  readonly cardsOf: BoardStore['ferretPage'];
}

/** Board's half of `agenda.context:board`: the agenda's focus task (docs/agenda.md), and whose chats a question about a task shows in. */
export function boardAgendaContext(sources: BoardAgendaContextSources): AgendaBoardContext {
  return {
    focusOf: async ferret => await sources.focusOf(ferret),
    ferretsOf: async id => {
      const task = await sources.task(id);
      return task === undefined ? [] : [task.owner, ...(task.assignee === null ? [] : [task.assignee])];
    },
    tasksOf: async ferret => {
      const ids: TaskId[] = [];
      for (let after: TaskId | null | undefined; after !== null; ) {
        const page = await sources.cardsOf([ferret], { limit: 50, tail: 0, ...(after === undefined ? {} : { after }) });
        ids.push(...page.cards.map(task => task.id));
        after = page.next;
      }
      return ids;
    },
  };
}
