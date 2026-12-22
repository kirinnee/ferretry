/**
 * WHAT TERMINALS PROVIDES TO A CHAT'S `%terminal:<key>` (`conversation.reference-proof.terminal`, docs/reference-standard.md §6): the
 * answer to "is that shell still held?" for THIS ferret, from the daemon's own listing of its terminals.
 *
 * The listing is a COMPLETE enumeration (bounded by `limits.perSession`), but a list read BEFORE a shell opened does not know it, so a
 * key the held list lacks is text until a read that started after a text named it comes back without it: only then is it a
 * tombstone (`createListedProof`, one owner for that rule; `createSurfaceReferenceResolver`, one owner for the three answers). A
 * failed read leaves it text. The listing is read while a text holding a terminal token is on screen (quietly), again when
 * Terminals says a terminal opened, closed or changed hands (`terminals.changed`; the daemon sends `opened` from the one place a
 * terminal is created), and again when the feed comes back live, because the bus has no memory.
 *
 * A click is asked again first (a shell closes without telling a transcript), and brings that shell's tab on screen through the
 * workspace's own reveal (`announcePanelReveal`): the Terminals panel opens, then that exact instance is selected. A shell that has
 * gone since the paint opens nothing.
 */

import {
  type AppHookContext,
  type AppHookProviders,
  announcePanelReveal,
  createListedProof,
  createSurfaceReferenceResolver,
  type ReferenceProof,
  terminalIdForSurfaceKey,
  whenFeedReturns,
} from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { TerminalChanged, type TerminalListView, TerminalsEndpoints } from '../contract/index.ts';

/** The key of the Terminals panel in a ferret's workspace (`<plugin>.<panel>`). */
const TERMINALS_PANEL = 'terminals.terminals';

export const terminalProof = (
  client: PluginClient,
  daemon: string,
  reveal: typeof announcePanelReveal = announcePanelReveal,
): ReferenceProof => {
  const api = endpointsClient(TerminalsEndpoints, client);
  const listed = createListedProof<TerminalListView>({
    read: async (ferret, quiet) => await api.list({ params: { ferretId: ferret }, ...(quiet ? { quiet: true } : {}) }),
    judge: (list, ferret, key) => {
      const answer = createSurfaceReferenceResolver(
        { daemonId: daemon, sessionId: ferret },
        list,
      )({
        kind: 'surface',
        surface: 'terminal',
        key,
      });
      return answer === undefined || answer === null ? 'unknown' : answer.state === 'closed' ? 'absent' : 'open';
    },
    changes: onChange => client.subscribe(TerminalChanged, change => onChange(change.ferret)),
    live: whenFeedReturns(client.feed),
  });
  return {
    scope: 'ferret',
    subscribe: listed.subscribe,
    watch: listed.watch,
    want: listed.want,
    prove: (key, scope) => {
      const state = listed.state(key, scope);
      return state === undefined ? undefined : { key, state };
    },
    open: (key, scope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return;
      void listed.reread(scope).then(list => {
        const id = terminalIdForSurfaceKey(list, key);
        if (id !== undefined) reveal({ daemon, ferret, panel: TERMINALS_PANEL, page: id });
      });
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.terminal': ({ client, daemon }: AppHookContext) => terminalProof(client, daemon),
};
