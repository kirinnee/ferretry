/**
 * WHAT AGENDA PROVIDES TO A CHAT'S `^A3` (`conversation.reference-proof.attention`, docs/reference-standard.md §6).
 *
 * An ask's id is unique on its MACHINE (core-asks `ids.ts`), so a token proves by ONE read of that ask by id
 * (`GET /v1/agenda/asks/:ask`), whichever ferret raised it: a lead's `^A702` is a link in a sub-ferret's chat. The read is made only
 * for an id a visible text holds (`want`), once per id, and again when the machine says its asks changed; a 404 or a refusal
 * proves nothing and the token stays text, so a caller that may not read the ask learns nothing.
 *
 * The address is the item's own page, `/d/<daemon>/agenda/<ferret>/<ask>`. The page is by ask id: its ferret segment only names
 * the conversation drawn under it, so it is the ferret that raised the ask, else the chat the token was clicked in. A click is an
 * in-app navigation (a running call goes on, and Back returns to the chat). A TOPIC is no item: its token is `#T12`, proved by the Topics
 * plugin, and `^A12` where `A12` is a topic stays text.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import {
  type AppHookContext,
  type AppHookProviders,
  type AskedProofOptions,
  createAskedProof,
  type ReferenceProof,
  type ReferenceProofScope,
} from '@ferretry/app';
import type { AgendaCall } from './lib/agenda-call.ts';
import { askTargetPath } from './lib/agenda-link.ts';
import { ferretOf } from './lib/ask-answer.ts';
import { readAsk } from './lib/ask-find.ts';
import type { DaemonId } from './lib/machine.ts';

interface ProofClient extends AgendaCall {
  readonly subscribe?: (
    event: typeof AsksChangedV2,
    listener: (change: { readonly ask?: string } | undefined) => void,
  ) => () => void;
  readonly feed?: AskedProofOptions<unknown>['feed'];
}

/** One daemon's proof of its asks. */
const attentionProof = (client: ProofClient, daemon: string): ReferenceProof => {
  const { found, ...asked } = createAskedProof({
    read: async id => {
      const ask = await readAsk(client, id);
      return ask.type === 'topic' ? undefined : { from: ferretOf(ask) };
    },
    changes: onChange => client.subscribe?.(AsksChangedV2, change => onChange(change?.ask)) ?? (() => undefined),
    feed: client.feed,
  });
  return {
    scope: 'machine',
    ...asked,
    prove: (key, scope: ReferenceProofScope) => {
      const answer = found(key);
      // A page needs a ferret to name its conversation: without one there is nowhere to go.
      return answer === undefined || (answer.from === undefined && scope.ferret === undefined)
        ? undefined
        : { key, state: 'open' };
    },
    href: (key, scope) => {
      const answer = found(key);
      if (answer === undefined) return undefined;
      const ferret = answer.from ?? scope.ferret;
      return ferret === undefined ? undefined : askTargetPath(daemon as DaemonId, ferret, key);
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.attention': ({ client, daemon }: AppHookContext) =>
    attentionProof(client as unknown as ProofClient, daemon),
};
