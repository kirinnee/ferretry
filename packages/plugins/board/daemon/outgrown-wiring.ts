/**
 * How "is it still tiny?" (`lib/work/outgrown-service.ts`) meets the board's ports. It lives here and not in `wiring.ts`, which a feature does not grow.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { Task, TaskId, TaskRef, WorkStageRequest } from '../contract/index.ts';
import { type AlertAbout, type BoardCaller, BoardError } from './lib/board/index.ts';
import { OutgrownService, type StillTiny } from './lib/work/outgrown-service.ts';
import { workBegan } from './lib/work/tiny-done.ts';
import { changeOf } from './unreviewed-wiring.ts';

/** How much of a task's history is read: the Board's own line about the question is a note among others. */
const HISTORY = 200;

export interface OutgrownNeeds {
  readonly kernel: Pick<KernelPorts, 'spawn' | 'roots'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'workFolder'>;
  readonly store: { get(id: TaskId, options?: { readonly tail?: number }): Promise<Task | undefined> };
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
  readonly loops: () => boolean;
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly warn: (message: string) => void;
}

export type Outgrown = ReturnType<typeof outgrownWiring>;

export const outgrownWiring = (needs: OutgrownNeeds) => {
  const count = changeOf(needs.kernel, needs.ferrets, true);
  const service = new OutgrownService({
    get: async id => await needs.store.get(id, { tail: HISTORY }),
    // Since its work began: what the same ferret changed for a task before it is not this one's.
    count: async task => await count(task, workBegan(task)),
    ...{ note: needs.note, loops: needs.loops, warn: needs.warn },
  });
  /** To the task's lead: a helper triages nothing. It starts a ferret that ended with its done, for the answer is its next step. */
  const say = async ({ task, words }: StillTiny): Promise<void> =>
    await needs
      .tell(task.owner, words, `outgrown-${task.id}`, { task: task.id, start: true })
      .catch((error: unknown) =>
        needs.warn(`${task.owner} was not asked whether its task is still tiny: ${String(error)}`),
      );
  return {
    /** A ferret is about to say done: the question for the task it works on. {@link say} it once the done is noted. */
    atDone: async (ferret: string): Promise<StillTiny | undefined> => {
      const focus = await needs.focusOf(ferret).catch(() => null);
      return focus === null ? undefined : await service.question(focus.id, true);
    },
    say,
    /** The Board looks at a tiny task by itself, after a turn or right before it ends it: whether its ferret was asked just now. */
    asks: async (id: TaskId, atDone: boolean): Promise<boolean> => {
      const question = await service.question(id, atDone);
      if (question !== undefined) await say(question);
      return question !== undefined;
    },
    /** Before a ferret's own move to built or done: the question is the answer to the command, and the same command goes through the next time. */
    beforeMove: async (id: TaskId, request: Pick<WorkStageRequest, 'stage'>, caller: BoardCaller): Promise<void> => {
      if (caller.kind !== 'ferret' || (request.stage !== 'built' && request.stage !== 'done')) return;
      const question = await service.question(id, true);
      if (question !== undefined) throw new BoardError('blocked-by', question.words);
    },
  };
};
