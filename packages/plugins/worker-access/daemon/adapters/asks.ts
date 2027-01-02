import { AskIdSchema, type AsksApiV2, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { WorkerAccessPorts } from '../lib/ports.ts';

/** The start of every raise key of this plugin: by it a question is a Request, and its card finds it. */
export const ASK_KEY = 'worker-access.ask:';

/**
 * The questions on the one agenda. The ferret's words stand in them, raised by the daemon. THE ANSWER THERE APPROVES NOTHING: a yes is the
 * owner's signature over the card, sent to this plugin's own door and judged by the worker.
 */
export function asksOf(
  asks: Pick<AsksApiV2, 'raise' | 'close' | 'show' | 'tell' | 'askedAgain'>,
): WorkerAccessPorts['asks'] {
  return {
    raise: async ({ ferret, once, title, why, context, howToResolve }) =>
      await asks.raise(
        {
          kind: 'task',
          raisedBy: 'daemon',
          about: { kind: 'ferret', ref: ferret },
          from: ferret,
          title,
          why,
          context,
          howToResolve,
        },
        { requestId: `worker-access.raise:${once}`, raiseKey: RaiseKeySchema.parse(`${ASK_KEY}${once}`) },
      ),
    close: async (ask, reason, note) => {
      const id = AskIdSchema.safeParse(ask);
      if (!id.success) return;
      // It may be closed there already: then there is nothing left to do.
      await asks
        .close(id.data, { reason, note }, { requestId: `worker-access.close:${id.data}` })
        .catch(() => undefined);
    },
    again: async ask => {
      const id = AskIdSchema.safeParse(ask);
      if (id.success) await asks.askedAgain?.(id.data).catch(() => false);
    },
    open: async ask => {
      const id = AskIdSchema.safeParse(ask);
      if (!id.success) return false;
      const found = await asks.show(id.data).catch(() => null);
      return found === null || found?.state === 'open';
    },
    tell: async (ferret, text, once) => void (await asks.tell?.(ferret, text, `worker-access.tell:${once}`)),
  };
}
