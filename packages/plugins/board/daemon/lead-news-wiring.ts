/** The lines that wait for a lead (`lib/lead-news/`), over the board's ports: who hears one, and where they are kept. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import type { LeadNewsFile, Task, TaskId } from '../contract/index.ts';
import { LeadNewsStore } from './adapters/store/lead-news.ts';
import type { ConversationMessages } from './adapters/messages.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import type { StoryLines } from './adapters/store/story-lines.ts';
import {
  type BoardDiagnostics,
  type BoardStore,
  type FerretParents,
  type HelperDirectory,
  nudgeTarget,
} from './lib/board/index.ts';
import { ancestorsOf } from './lib/board/lineage.ts';
import { LeadNews, type LeadNewsPorts } from './lib/lead-news/service.ts';
import type { SerialRun } from './lib/projects/serial.ts';

export interface LeadNewsNeeds {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock'>;
  readonly file: StateFileDef<string, LeadNewsFile>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly parents: FerretParents;
  readonly store: Pick<BoardStore, 'many' | 'get'>;
  readonly serial: SerialRun;
  readonly diagnostics: BoardDiagnostics;
  /** Writes the note once per `requestId`; `false`: it was written before. */
  readonly noteOnce: (task: TaskId, text: string, requestId: string) => Promise<boolean>;
  readonly story: Pick<StoryLines, 'at'>;
  readonly helpers: HelperDirectory;
  readonly send: ConversationMessages['send'];
  readonly asksOwner: LeadNewsPorts['asksOwner'];
}

/** The line in a task's story when its lead was told with no message to go beside: once for a task, whatever becomes of it. */
const WENT_ALONE = 'no message went to its lead for ten minutes, so what happened was told by itself';

/** `unheld`: it is news only while nobody is on the task. */
interface NewsOnce {
  readonly note: string;
  readonly line: string;
  readonly unheld?: true;
}

export interface LeadNewsWiring {
  readonly take: LeadNews['take'];
  /** On the Board's clock: what waited too long for a message goes by itself. */
  readonly tidy: LeadNews['tidy'];
  /** Never rejects: what happened stands in the task's story, whatever becomes of its line. `unheld`: it is news only until somebody is on the task. */
  readonly tell: (task: Task, key: string, line: string, unheld?: boolean) => Promise<void>;
  /** The same for something that is seen again and again: once per `occasion`, and `note` goes into the story with it. */
  readonly once: (task: Task, key: string, occasion: number, said: NewsOnce) => Promise<void>;
}

const FROM_THE_START = new Date(0).toISOString();

export const leadNewsWiring = (needs: LeadNewsNeeds): LeadNewsWiring => {
  /** It said done, or there is no record of it: no message goes to it by itself any more. */
  const isOver = async (ferret: string): Promise<boolean> => {
    const read = await stoppedLead(needs.ferrets, ferret);
    return read !== 'running' && (read.ended === 'completed' || read.ended === 'gone');
  };
  const kept = new LeadNewsStore(needs.kernel.state, needs.file);
  const news = new LeadNews({
    serial: needs.serial,
    lines: async () => await kept.lines(),
    keep: async lines => await kept.keep(lines),
    tasks: async ids => await needs.store.many(ids),
    lineage: async ferret => [ferret, ...(await ancestorsOf(ferret, needs.parents))],
    isOver,
    nowMs: () => needs.kernel.clock.nowMs(),
    asksOwner: needs.asksOwner,
    isQuiet: async ferret => {
      const record = (await needs.ferrets.list({ live: true })).find(each => (each.id as string) === ferret);
      return record?.state === 'idle' && (await nudgeTarget(needs.helpers, ferret)) === ferret;
    },
    wentAlone: async task => (await needs.story.at(task, WENT_ALONE, FROM_THE_START)) !== undefined,
    markAlone: async task => void (await needs.noteOnce(task, WENT_ALONE, `board.news.alone.${task}`)),
    send: async (ferret, text, key, task) => await needs.send(ferret, text, key, { task, start: false, exactly: true }),
    warn: needs.diagnostics.warn,
  });
  const guarded = async (task: Pick<Task, 'id'>, work: () => Promise<void>): Promise<void> =>
    await work().catch((error: unknown) =>
      needs.diagnostics.warn(`a line about ${task.id} was not kept for its lead: ${String(error)}`),
    );
  return {
    take: async ferret => await news.take(ferret),
    tidy: async () => await news.tidy(),
    tell: async (task, key, line, unheld) => await guarded(task, async () => await news.add(task, key, line, unheld)),
    once: async (task, key, occasion, { note, line, unheld }) =>
      await guarded(task, async () => {
        if (await needs.noteOnce(task.id, note, `board.news.${key}.${task.id}.${String(occasion)}`))
          await news.add(task, key, line, unheld);
      }),
  };
};
