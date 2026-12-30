import type { AgendaBoardContext } from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../contract/index.ts';
import type { TaskRef } from '../../contract/refs.ts';

/** What Board's half of the agenda context reads, from the world Board already built. */
export interface BoardAgendaContextSources {
  /** The task a ferret works on (`config.focusTask`); `null` for none. */
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly task: (id: string) => Promise<Pick<Task, 'owner' | 'assignee'> | undefined>;
  /** The ids of the tasks a ferret holds or works on, closed ones included. */
  readonly tasksOf: (ferret: string) => Promise<readonly string[]>;
  /** The project a ferret works in, by the Board's one rule (`FerretProjects`). Its folder is the one in its record, never one it names itself. */
  readonly projectOf: (ferret: string) => Promise<string>;
}

/** Board's half of `agenda.context:board`: the agenda's focus task (docs/agenda.md), whose chats a question about a task shows in, and which project a ferret works in. */
export function boardAgendaContext(sources: BoardAgendaContextSources): AgendaBoardContext {
  return {
    focusOf: async ferret => await sources.focusOf(ferret),
    ferretsOf: async id => {
      const task = await sources.task(id);
      return task === undefined ? [] : [task.owner, ...(task.assignee === null ? [] : [task.assignee])];
    },
    tasksOf: async ferret => await sources.tasksOf(ferret),
    projectOf: async ferret => await sources.projectOf(ferret),
  };
}
