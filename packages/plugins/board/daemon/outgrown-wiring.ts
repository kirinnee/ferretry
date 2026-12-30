/**
 * How "is it still tiny?" (`lib/work/outgrown-service.ts`) meets the board's ports. It lives here and not in `wiring.ts`, which a feature does not grow.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { Task, TaskId } from '../contract/index.ts';
import { OutgrownService, type OutgrownPorts } from './lib/work/outgrown-service.ts';
import { workBegan } from './lib/work/tiny-done.ts';
import { changeOf } from './unreviewed-wiring.ts';

/** How much of a task's history is read: the Board's own line about the question is a note among others. */
const HISTORY = 200;

export interface OutgrownNeeds extends Pick<OutgrownPorts, 'note' | 'tell' | 'warn'> {
  readonly kernel: Pick<KernelPorts, 'spawn' | 'roots'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'workFolder'>;
  readonly store: { get(id: TaskId, options?: { readonly tail?: number }): Promise<Task | undefined> };
}

export const outgrownWiring = (needs: OutgrownNeeds): OutgrownService => {
  const count = changeOf(needs.kernel, needs.ferrets, true);
  return new OutgrownService({
    get: async id => await needs.store.get(id, { tail: HISTORY }),
    // Since its work began: what the same ferret changed for a task before it is not this one's.
    count: async task => await count(task, workBegan(task)),
    ...{ note: needs.note, tell: needs.tell, warn: needs.warn },
  });
};
