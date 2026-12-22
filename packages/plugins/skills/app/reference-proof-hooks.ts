/**
 * WHAT SKILLS PROVIDES TO A CHAT'S `/name` AND `$name` (`conversation.reference-proof.skill`, docs/reference-standard.md §6): the
 * proof that a written name is in THIS ferret's own skills catalog (`GET /v1/ferrets/:ferretId/skills`, the one the composer
 * reads), and a way to open the Skills tab.
 *
 * Per ferret, never per machine: another ferret's catalog says nothing about this one. The catalog is read while a text holding
 * a skill token is on screen (`watch`) and given back with the last such text. It has no change event, so a skill added or
 * removed after the read is not seen until the next read, which `open` makes first: a click asks the machine again and opens the
 * tab only if the skill is still listed there. A refused read proves nothing, and the token stays text.
 */

import { requestSidePanel } from '@ferretry/app';
import type { AppHookContext, AppHookProviders, ReferenceProof, ReferenceProofScope } from '@ferretry/app';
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
  const catalogs = new Map<string, ReadonlySet<string>>();
  const watching = new Map<string, number>();
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /** Reads one ferret's catalog; a refusal leaves what was known (nothing, the first time) untouched. */
  const read = async (ferret: string): Promise<ReadonlySet<string> | undefined> => {
    try {
      const names = new Set((await api.forComposer({ params: { ferretId: ferret } })).skills.map(skill => skill.name));
      catalogs.set(ferret, names);
      notify();
      return names;
    } catch {
      return undefined;
    }
  };
  return {
    scope: 'ferret',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: (scope: ReferenceProofScope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return () => undefined;
      const count = watching.get(ferret) ?? 0;
      watching.set(ferret, count + 1);
      if (count === 0) void read(ferret);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (watching.get(ferret) ?? 1) - 1;
        if (left > 0) return void watching.set(ferret, left);
        watching.delete(ferret);
        catalogs.delete(ferret);
      };
    },
    prove: (key, scope) =>
      scope.ferret !== undefined && catalogs.get(scope.ferret)?.has(key) === true
        ? { key, state: 'open' as const }
        : undefined,
    open: (key, scope) => {
      const ferret = scope.ferret;
      if (ferret === undefined) return;
      // The catalog moves without telling anyone: ask again, and open nothing for a skill that is gone.
      void read(ferret).then(names => {
        if (names?.has(key) === true) showPanel({ daemon, ferret, panelId: SKILLS_PANEL });
      });
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.skill': ({ client, daemon }: AppHookContext) => skillProof(client, daemon),
};
