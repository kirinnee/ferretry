/** The lines that wait for a lead (`lib/lead-news/`), over the board's ports: who hears one, and where they are kept. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import type { LeadNewsFile, Task, TaskId } from '../contract/index.ts';
import { LeadNewsStore } from './adapters/store/lead-news.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import type { BoardDiagnostics, BoardStore, FerretParents } from './lib/board/index.ts';
import { ancestorsOf } from './lib/board/lineage.ts';
import { LeadNews } from './lib/lead-news/service.ts';
import type { SerialRun } from './lib/projects/serial.ts';

export interface LeadNewsNeeds {
  readonly kernel: Pick<KernelPorts, 'state'>;
  readonly file: StateFileDef<string, LeadNewsFile>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly parents: FerretParents;
  readonly store: Pick<BoardStore, 'many' | 'get'>;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  /** Writes the note once per `requestId`; `false`: it was written before. */
  readonly noteOnce: (task: TaskId, text: string, requestId: string) => Promise<boolean>;
}

/** `unheld`: it is news only while nobody is on the task. */
export interface NewsOnce {
  readonly note: string;
  readonly line: string;
  readonly unheld?: true;
}

export interface LeadNewsWiring {
  readonly take: LeadNews['take'];
  /** Never rejects: what happened stands in the task's story, whatever becomes of its line. */
  readonly tell: (task: Task, key: string, line: string) => Promise<void>;
  /** The same for something that is seen again and again: once per `occasion`, and `note` goes into the story with it. */
  readonly once: (task: Task, key: string, occasion: number, said: NewsOnce) => Promise<void>;
}

export const leadNewsWiring = (needs: LeadNewsNeeds): LeadNewsWiring => {
  /** It said done, or there is no record of it: no message goes to it by itself any more. */
  const isOver = async (ferret: string): Promise<boolean> => {
    const read = await stoppedLead(needs.ferrets, ferret);
    return read !== 'running' && (read.ended === 'completed' || read.ended === 'gone');
  };
  const kept = new LeadNewsStore(needs.kernel.state, needs.file, needs.diagnostics);
  const news = new LeadNews({
    serial: needs.serial,
    lines: async () => await kept.lines(),
    keep: async lines => await kept.keep(lines),
    tasks: async ids => await needs.store.many(ids),
    hears: async owner => {
      try {
        for (const ferret of [owner, ...(await ancestorsOf(owner, needs.parents))])
          if (!(await isOver(ferret))) return ferret;
      } catch {
        // Nobody can tell now: the line waits.
      }
      return undefined;
    },
  });
  const guarded = async (task: Pick<Task, 'id'>, work: () => Promise<void>): Promise<void> =>
    await work().catch((error: unknown) =>
      needs.diagnostics.warn(`a line about ${task.id} was not kept for its lead: ${String(error)}`),
    );
  return {
    take: async ferret => await news.take(ferret),
    tell: async (task, key, line) => await guarded(task, async () => await news.add(task, key, line)),
    once: async (task, key, occasion, { note, line, unheld }) =>
      await guarded(task, async () => {
        if (await needs.noteOnce(task.id, note, `board.news.${key}.${task.id}.${String(occasion)}`))
          await news.add(task, key, line, unheld);
      }),
  };
};
