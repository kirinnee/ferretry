import { type FerretsApi, FerretIdSchema, isMine } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId } from '../contract/index.ts';
import type { ConversationLedger } from './adapters/owner-said.ts';
import { sentOf } from './adapters/owner-sent.ts';
import type { BoardStore } from './lib/board/ports.ts';
import { NewTriagedTask, type NewTaskPorts } from './lib/ask-first/new-task.ts';
import type { Sent } from './lib/ask-first/owner-messages.ts';
import { WorkRule } from './lib/ask-first/rule.ts';

/** What {@link askFirstWiring} reads: everything here is a read, but for the one write that makes a task. */
export interface AskFirstNeeds {
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly store: Pick<BoardStore, 'get'>;
  readonly focusOf: (ferret: string) => Promise<{ readonly id: TaskId } | null>;
  readonly heldBy: (ferret: string) => Promise<readonly Task[]>;
  readonly boardOn: (ferret: string) => Promise<boolean>;
  readonly ledger: Pick<ConversationLedger, 'all' | 'written'>;
  readonly create: NewTaskPorts['create'];
  readonly near: NewTaskPorts['near'];
  readonly note: NewTaskPorts['note'];
}

/** The task of a wish before the work on it (docs/board.md "Every wish gets its task"): the rule its ferret hears, and the one command. */
export function askFirstWiring(needs: AskFirstNeeds) {
  const sent = async (ferret: string): Promise<readonly Sent[]> => (await needs.ledger.all(ferret)).map(sentOf);
  const rule = new WorkRule({
    ownersOwn: async ferret => {
      const id = FerretIdSchema.safeParse(ferret);
      const found = id.success ? await needs.ferrets.get(id.data) : undefined;
      return found !== undefined && found.parent === undefined && isMine(found);
    },
    boardOn: needs.boardOn,
    open: needs.heldBy,
    focus: async ferret => {
      const ref = await needs.focusOf(ferret);
      return ref === null ? undefined : await needs.store.get(ref.id);
    },
    sent,
    binary: 'fy',
  });
  return {
    rule,
    /** `fy task triage --new`, once the triage of a task can be asked for. */
    newTask: (triage: NewTaskPorts['triage']): NewTriagedTask =>
      new NewTriagedTask({
        create: needs.create,
        near: needs.near,
        note: needs.note,
        triage,
        open: needs.heldBy,
        sent,
        written: async ferret => await needs.ledger.written(ferret),
      }),
  };
}
export type AskFirst = ReturnType<typeof askFirstWiring>;
