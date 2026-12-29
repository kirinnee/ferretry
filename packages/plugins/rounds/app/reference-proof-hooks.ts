/**
 * WHAT LOOPS PROVIDES TO A TEXT'S `~L4` (`conversation.reference-proof.loop`, docs/reference-standard.md §6): one read of the loop itself, a
 * press shows the loop as a tab beside the chat on screen; where there is none (a phone, a page that is no chat) it goes to the loop's page. A machine with Loops switched off gives no proof, so the token stays text there.
 */
import {
  type AppHookContext,
  type AppHookProviders,
  type AskedProofOptions,
  createAskedProof,
  daemonHomeHref,
  type ReferenceProof,
  showLoopHere,
} from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { LoopIdSchema } from '@ferretry/plugin-loops/contract';
import { LoopsEndpoints } from '../contract/index.ts';

type ProofClient = Pick<PluginClient, 'call'> & { readonly feed?: AskedProofOptions<unknown>['feed'] };

export const loopProof = (
  client: ProofClient,
  daemon: string,
  show: typeof showLoopHere = showLoopHere,
): ReferenceProof => {
  const api = endpointsClient(LoopsEndpoints, client);
  const { found, ...asked } = createAskedProof({
    read: async id => (await api.showLoop({ params: { loopId: LoopIdSchema.parse(id) } })).title,
    feed: client.feed,
  });
  return {
    scope: 'machine',
    ...asked,
    prove: key => {
      const title = found(key);
      return title === undefined ? undefined : { key, title, state: 'open' };
    },
    here: key => found(key) !== undefined && show({ daemon, loop: key }),
    href: key => (found(key) === undefined ? undefined : `${daemonHomeHref(daemon)}/loop/${encodeURIComponent(key)}`),
  };
};

/** The half's `shell.hooks`, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.loop': ({ client, daemon }: AppHookContext) => loopProof(client, daemon),
};
