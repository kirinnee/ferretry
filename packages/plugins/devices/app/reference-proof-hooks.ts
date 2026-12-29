/**
 * WHAT DEVICES PROVIDES TO A TEXT'S `%phone:<key>` (`conversation.reference-proof.phone`, docs/reference-standard.md §6): the phone is one a
 * linked worker lists right now. The phones are the machine's, the tab is the ferret's, so a text of no ferret has nowhere to show one.
 *
 * A phone that is not listed is not "gone": a worker lists it only while it runs, and it may be back in a minute. So its token stays text and is
 * never struck through. The daemon tells nobody when a phone comes or goes; the list is read once for a text that names one, when the feed comes back, and at the press.
 *
 * A press shows the phone's tab beside the chat; the panel opens the phone there when it is not open yet.
 */
import {
  type AppHookContext,
  type AppHookProviders,
  announcePanelReveal,
  createListedProof,
  type ReferenceProof,
  whenFeedReturns,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type PhoneView, phoneOfKey } from '../contract/index.ts';
import { listPhones } from './lib/devices-api.ts';
import { PHONES_PANEL, phoneTab } from './lib/phone-model.ts';

export const phoneProof = (
  client: PluginClient,
  daemon: string,
  reveal: typeof announcePanelReveal = announcePanelReveal,
): ReferenceProof => {
  const listed = createListedProof<readonly PhoneView[]>({
    read: (_ferret, quiet) => listPhones(client, quiet),
    judge: (phones, _ferret, key) => (phoneOfKey(phones, key) === undefined ? 'unknown' : 'open'),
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
      const { ferret } = scope;
      if (ferret === undefined) return;
      void listed.reread(scope).then(phones => {
        const phone = phoneOfKey(phones ?? [], key);
        if (phone !== undefined)
          reveal({ daemon, ferret, panel: PHONES_PANEL, page: phoneTab(phone), action: 'show-phone' });
      });
    },
  };
};

/** The half's `shell.hooks`, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.phone': ({ client, daemon }: AppHookContext) => phoneProof(client, daemon),
};
