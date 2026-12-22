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
 * A page a text names that the held status lacks is text until a read that started after it was named comes back without it (a
 * status read before the page opened does not know it, and an event nobody heard is not proof); a failed read leaves it text, the
 * feed coming back live reads again, and every text of one moment shares ONE read (`createListedProof`).
 *
 * A click is asked again first and brings the page's tab on screen through the workspace's own reveal (`announcePanelReveal`),
 * with the page in view. A page that has gone since the paint opens nothing.
 */

import {
  type AppHookContext,
  type AppHookProviders,
  announcePanelReveal,
  createListedProof,
  createSurfaceReferenceResolver,
  type ReferenceProof,
  whenFeedReturns,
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
  const listed = createListedProof<BrowserStatus>({
    read: async (ferret, quiet) =>
      await api.status({ params: { ferretId: ferret }, ...(quiet ? { quiet: true } : {}) }),
    judge: (status, ferret, key) => {
      const answer = createSurfaceReferenceResolver(
        { daemonId: daemon, sessionId: ferret },
        null,
        status,
      )({
        kind: 'surface',
        surface: 'browser',
        key,
      });
      return answer === undefined || answer === null ? 'unknown' : answer.state === 'closed' ? 'absent' : 'open';
    },
    changes: onChange =>
      client.subscribe(PageChanged, change => {
        if (change.change !== 'updated' && change.change !== 'driving') onChange(change.ferret);
      }),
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
      void listed.reread(scope).then(status => {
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
