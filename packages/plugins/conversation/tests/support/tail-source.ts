import type { SyncSource } from '@ferretry/kernel/contract';
import feature from '../../daemon/features/tail.feature.ts';
import type { ConversationContext } from '../../daemon/features/types.ts';

/** What the `tail` feature contributes to `sync.objects`, built the way the composition builds it: id and source. */
export function contributions(
  tailView: unknown,
  tailHost?: unknown,
): readonly { readonly id: string; readonly item: SyncSource }[] {
  const contribution = feature.register({
    ferrets: { tailView, tailHost },
    kernel: {
      redaction: {
        read: async (fn: (scope: { text: (s: string) => string }) => unknown) => await fn({ text: s => s }),
      },
    },
  } as unknown as ConversationContext);
  const hooks = contribution?.hooks;
  if (hooks === undefined) throw new Error('the tail feature contributes no hooks');
  const make = hooks()['sync.objects'] as unknown as () => { id: string; item: SyncSource }[];
  return make();
}
