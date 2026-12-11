import type { AskKind, AskRef } from '@ferretry/core-asks/contract/v2';
import { type StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';

/** Raises one ask as a ferret would (a v2 raise by the ferret's own caller id, so its authority is its own). */
export async function raiseAsk(
  store: StubAsksV2Store,
  ferret: string,
  key: string,
  options: { readonly kind?: AskKind; readonly title?: string } = {},
): Promise<AskRef> {
  return await store.view(ferret).raise(
    {
      kind: options.kind ?? 'task',
      title: options.title ?? `Do ${key}`,
      why: 'because',
      about: { kind: 'ferret', ref: ferret },
      from: ferret,
      raisedBy: 'agent',
    },
    { requestId: `raise:${key}` as never, raiseKey: `test:${key}` },
  );
}
