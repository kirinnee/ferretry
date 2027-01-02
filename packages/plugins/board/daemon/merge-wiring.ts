/** Joining tasks (`lib/board/merge/`), put together over the board's own ports: kept out of `wiring.ts`, which is long enough. */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Task, TaskId } from '../contract/index.ts';
import { endedForGood } from './adapters/ended-for-good.ts';
import { HandOverSender } from './adapters/hand-over-send.ts';
import { SqliteMergeRecords } from './adapters/store/merge-records.ts';
import type { BoardDb } from './adapters/store/lazy-db.ts';
import { type BoardService, type HelperDirectory, hearerOf } from './lib/board/index.ts';
import { TaskMerges, type TaskMergePorts } from './lib/board/merge/service.ts';

export interface MergeWiringNeeds
  extends Omit<
    TaskMergePorts,
    'records' | 'together' | 'afterWrite' | 'standing' | 'ended' | 'tell' | 'projectOf' | 'asks' | 'askAgain' | 'hears'
  > {
  readonly db: Pick<BoardDb, 'read'>;
  readonly helpers: HelperDirectory;
  readonly service: Pick<BoardService, 'together' | 'afterWrite' | 'standing'>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly conversation: () => ConversationApi | undefined;
  readonly nowMs: () => number;
  readonly projectOf: TaskMergePorts['projectOf'];
  readonly specs: {
    plansCome(task: Task, beside: Task): Promise<boolean>;
    arrived(id: TaskId): Promise<string | undefined>;
  };
  readonly designs: { back(id: TaskId): Promise<string | undefined> };
}

export const mergeWiring = (needs: MergeWiringNeeds): TaskMerges => {
  const { db, service, ferrets, conversation, nowMs, specs, designs, ...ports } = needs;
  const sender = new HandOverSender(conversation, { warn: ports.warn });
  return new TaskMerges({
    ...ports,
    records: new SqliteMergeRecords(db),
    together: async write => await service.together(write),
    afterWrite: async (caller, task, projects) => await service.afterWrite(caller, task, projects),
    standing: async (caller, task) => await service.standing(caller, task),
    ended: async ferret => await endedForGood(ferrets, ferret, nowMs()),
    hears: async ferret => await hearerOf(needs.helpers, ferret),
    tell: async (ferret, text, key) => {
      const live = await ferrets.list({ live: true });
      // One that does not run reads it on the task when it is started again.
      if (live.some(each => (each.id as string) === ferret)) await sender.send(ferret, text, key);
    },
    asks: async (old, into) => await specs.plansCome(old, into),
    askAgain: async task => {
      const failed = await designs.back(task.id);
      const asked = await specs.arrived(task.id);
      return [failed, asked].filter(Boolean).join(' ') || undefined;
    },
  });
};
