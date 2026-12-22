/**
 * WHAT BROWSERS PROVIDES TO A CHAT'S `%browser:<key>` (`conversation.reference-proof.browser`, docs/reference-standard.md §6): the
 * answer to "is that page still open?" for THIS ferret, from the browser's own status.
 *
 * The status lists every page of the session, by id and by name when it has one, and is a COMPLETE list only in a settled state
 * (`running`, `stopping`, `stopped`); while `starting` or in `error` it proves nothing either way. The rule is the app's own
 * (`createSurfaceReferenceResolver`: one owner for the three answers), so a page missing from a settled list is a struck-through
 * tombstone, and with no status read the token stays text. The status is read while a text holding a page token is on screen
 * and again when Browsers says a page opened or closed (`browsers.page-changed`).
 *
 * A click is asked again first and brings the page's tab on screen through the workspace's own reveal (`announcePanelReveal`),
 * with the page in view. A page that has gone since the paint opens nothing.
 */

import {
  announcePanelReveal,
  createSurfaceReferenceResolver,
  type AppHookContext,
  type AppHookProviders,
  type ReferenceProof,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { PageChanged, type BrowserStatus } from '../contract/index.ts';
import { browsersApi } from './lib/clients.ts';

/** The key of the Browser panel in a ferret's workspace (`<plugin>.<panel>`). */
const BROWSER_PANEL = 'browsers.browser';

/** The page a key names: its id, or its name. */
const pageIdFor = (status: BrowserStatus | undefined, key: string): string | undefined =>
  status?.pages.find(page => page.id === key || ('name' in page && page.name === key))?.id;

export const browserProof = (
  client: PluginClient,
  daemon: string,
  reveal: typeof announcePanelReveal = announcePanelReveal,
): ReferenceProof => {
  const api = browsersApi(client);
  const statuses = new Map<string, BrowserStatus>();
  const watching = new Map<string, number>();
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const read = async (ferret: string): Promise<BrowserStatus | undefined> => {
    try {
      const status = await api.status({ params: { ferretId: ferret }, quiet: true });
      statuses.set(ferret, status);
      notify();
      return status;
    } catch {
      // A refused or failed read proves nothing: what was known stays, and nothing is proved closed from it.
      return undefined;
    }
  };
  const answerFor = (ferret: string, status: BrowserStatus | undefined, key: string) =>
    createSurfaceReferenceResolver(
      { daemonId: daemon, sessionId: ferret },
      null,
      status ?? null,
    )({
      kind: 'surface',
      surface: 'browser',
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
        off = client.subscribe(PageChanged, change => {
          if (watching.has(change.ferret) && change.change !== 'updated' && change.change !== 'driving')
            void read(change.ferret);
        });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (watching.get(ferret) ?? 1) - 1;
        if (left > 0) return void watching.set(ferret, left);
        watching.delete(ferret);
        statuses.delete(ferret);
        if (watching.size === 0) {
          off?.();
          off = undefined;
        }
      };
    },
    prove: (key, scope) => {
      if (scope.ferret === undefined) return undefined;
      const proved = answerFor(scope.ferret, statuses.get(scope.ferret), key);
      if (proved === undefined || proved === null) return undefined;
      return { key, state: proved.state === 'closed' ? 'closed' : 'open' };
    },
    open: (key, scope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return;
      void read(ferret).then(status => {
        const page = pageIdFor(status, key);
        if (page !== undefined) reveal({ daemon, ferret, panel: BROWSER_PANEL, page });
      });
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.browser': ({ client, daemon }: AppHookContext) => browserProof(client, daemon),
};
