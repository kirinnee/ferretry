/**
 * WHAT TERMINALS PROVIDES TO A CHAT'S `%terminal:<key>` (`conversation.reference-proof.terminal`, docs/reference-standard.md §6): the
 * answer to "is that shell still held?" for THIS ferret, from the daemon's own listing of its terminals.
 *
 * The listing is a COMPLETE enumeration (bounded by `limits.perSession`), so a key missing from it is proved gone and the
 * token is drawn as an inert tombstone, never a link; with no listing read (not yet, or refused) the answer is "cannot say" and the
 * token stays text. The rule is the app's own (`createSurfaceReferenceResolver`: one owner for the three answers), this file only
 * reads the listing and keeps it fresh. The listing is read while a text holding a terminal token is on screen, and again when
 * Terminals says a terminal opened, closed or changed hands (`terminals.changed`).
 *
 * A click is asked again first (a shell closes without telling a transcript), and brings that shell's tab on screen through the
 * workspace's own reveal (`announcePanelReveal`): the Terminals panel opens, then that exact instance is selected. A shell that has
 * gone since the paint opens nothing.
 */

import {
  announcePanelReveal,
  createSurfaceReferenceResolver,
  terminalIdForSurfaceKey,
  type AppHookContext,
  type AppHookProviders,
  type ReferenceProof,
} from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type TerminalListView, TerminalChanged, TerminalsEndpoints } from '../contract/index.ts';

/** The key of the Terminals panel in a ferret's workspace (`<plugin>.<panel>`). */
const TERMINALS_PANEL = 'terminals.terminals';

export const terminalProof = (
  client: PluginClient,
  daemon: string,
  reveal: typeof announcePanelReveal = announcePanelReveal,
): ReferenceProof => {
  const api = endpointsClient(TerminalsEndpoints, client);
  const lists = new Map<string, TerminalListView>();
  const watching = new Map<string, number>();
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const read = async (ferret: string): Promise<TerminalListView | undefined> => {
    try {
      const list = await api.list({ params: { ferretId: ferret } });
      lists.set(ferret, list);
      notify();
      return list;
    } catch {
      // A refused or failed read proves nothing: what was known stays, and nothing is proved closed from it.
      return undefined;
    }
  };
  const answerFor = (ferret: string, list: TerminalListView | undefined, key: string) =>
    createSurfaceReferenceResolver(
      { daemonId: daemon, sessionId: ferret },
      list ?? null,
    )({
      kind: 'surface',
      surface: 'terminal',
      key,
    });
  return {
    scope: 'ferret',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: scope => {
      const ferret = scope.ferret;
      if (ferret === undefined) return () => undefined;
      const count = watching.get(ferret) ?? 0;
      watching.set(ferret, count + 1);
      if (count === 0) void read(ferret);
      if (off === undefined)
        off = client.subscribe(TerminalChanged, change => {
          if (watching.has(change.ferret)) void read(change.ferret);
        });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (watching.get(ferret) ?? 1) - 1;
        if (left > 0) return void watching.set(ferret, left);
        watching.delete(ferret);
        lists.delete(ferret);
        if (watching.size === 0) {
          off?.();
          off = undefined;
        }
      };
    },
    prove: (key, scope) => {
      if (scope.ferret === undefined) return undefined;
      const proved = answerFor(scope.ferret, lists.get(scope.ferret), key);
      if (proved === undefined || proved === null) return undefined;
      return { key, state: proved.state === 'closed' ? 'closed' : 'open' };
    },
    open: (key, scope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return;
      void read(ferret).then(list => {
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
