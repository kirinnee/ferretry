/**
 * WHAT SKILLS PROVIDES TO A CHAT'S `/name` AND `$name` (`conversation.reference-proof.skill`, docs/reference-standard.md §6): the
 * proof that a written name is in THIS ferret's own skills catalog (`GET /v1/ferrets/:ferretId/skills`, the one the composer
 * reads), and a way to open the Skills tab.
 *
 * Per ferret, never per machine: another ferret's catalog says nothing about this one. The catalog is read while a text holding
 * a skill token is on screen (`watch`, quietly: no passkey prompt for a read nobody asked for) and given back, a while after the
 * last such text (`createReferenceAnswers` lingers). It has no change event, so a skill named that the held catalog lacks starts ONE
 * new read (`want`, shared by every text of that moment), and a name that read did not find is not asked for again until the
 * connection comes back. A skill is never "closed": a name no catalog holds is simply text. A click asks again first and opens
 * the tab only if the skill is still listed there. A refused or failed read proves nothing.
 */

import {
  type AppHookContext,
  type AppHookProviders,
  createListedProof,
  type ReferenceProof,
  requestSidePanel,
  whenFeedReturns,
} from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { SkillsEndpoints } from '../contract/index.ts';

/** The id Skills' manifest gives its `ferret.side` panel. */
const SKILLS_PANEL = 'skills';

/** One daemon's skill proof. `showPanel` is how a tab is brought on screen (the shell's request; a test hands its own). */
export const skillProof = (
  client: PluginClient,
  daemon: string,
  showPanel: typeof requestSidePanel = requestSidePanel,
): ReferenceProof => {
  const api = endpointsClient(SkillsEndpoints, client);
  const listed = createListedProof<ReadonlySet<string>>({
    read: async (ferret, quiet) =>
      new Set(
        (await api.forComposer({ params: { ferretId: ferret }, ...(quiet ? { quiet: true } : {}) })).skills.map(
          skill => skill.name,
        ),
      ),
    judge: (names, _ferret, key) => (names.has(key) ? 'open' : 'unknown'),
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
      // The catalog moves without telling anyone: ask again, and open nothing for a skill that is gone.
      void listed.reread(scope).then(names => {
        if (names?.has(key) === true) showPanel({ daemon, ferret, panelId: SKILLS_PANEL });
      });
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.skill': ({ client, daemon }: AppHookContext) => skillProof(client, daemon),
};
