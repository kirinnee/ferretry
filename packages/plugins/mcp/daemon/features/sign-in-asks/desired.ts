import { hasLocalFolder, LaunchPartsRefusal, type FerretsApi } from '@ferretry/core-ferrets/contract';
import type { Log } from '@ferretry/kernel/contract';
import type { McpItem } from '../../../contract/index.ts';
import type { McpCatalog } from '../../lib/catalog/service.ts';
import { componentsOf, type RuntimesView } from '../../lib/inventory/runtime-wiring.ts';
import type { McpOAuthService } from '../../lib/oauth/service.ts';
import type { SignInNeed } from '../../lib/sign-in-asks/service.ts';

/** Late-bound ports: the catalog and OAuth service are wired after the request reconciler. */
interface SignInAskNeedsDeps {
  readonly items: () => ReadonlyMap<string, McpItem>;
  readonly runtimes: () => RuntimesView | undefined;
  readonly ferrets: Pick<FerretsApi, 'list'>;
  readonly catalog: () => Pick<McpCatalog, 'live'>;
  readonly oauth: () => Pick<McpOAuthService, 'signInNeeds'>;
  /** Where an unreadable ferret is said once; a caller with no log still gets the partial pass. */
  readonly log?: Pick<Log, 'warn'>;
}

/**
 * Requests follow current profile bindings and sign-in generations; launches and renewals only trigger a fresh read.
 *
 * One ferret that cannot be read (its folder is gone, its Codex configuration is unreadable) never ends the pass: the pass is
 * PARTIAL and the project servers that only it could bind are not proven unbound, so their open requests are left alone
 * (the service withdraws one only on a held sign-in or a changed generation or kind). A failure to read the ferret list or
 * the profile bindings still ends the pass without changes.
 */
export function signInAskNeeds(deps: SignInAskNeedsDeps): () => Promise<readonly SignInNeed[]> {
  const told = new Set<string>();
  return async () => {
    if (deps.runtimes() === undefined) throw new Error('The profile bindings cannot be read yet.');
    const bound = new Set(
      (await componentsOf(deps.items(), deps.runtimes()))
        .filter(component => component.runtimes.length > 0)
        .map(component => component.name),
    );
    let partial = false;
    const failing = new Set<string>();
    for (const ferret of await deps.ferrets.list()) {
      if (!hasLocalFolder(ferret) || ferret.state === 'stopped') continue;
      try {
        const live = await deps.catalog().live({
          id: ferret.id,
          harness: ferret.harness,
          folder: ferret.folder,
          ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
        });
        for (const entry of live.repo) if (entry.subject !== undefined) bound.add(entry.subject);
      } catch (error) {
        partial = true;
        const note = `${ferret.id}:${error instanceof LaunchPartsRefusal ? 'refused' : 'unreadable'}`;
        failing.add(note);
        if (!told.has(note)) {
          told.add(note);
          deps.log?.warn(
            `The MCP sign-in requests could not read ferret ${ferret.id} (${note.split(':')[1]}); project-server requests stay as they are until it can be read.`,
          );
        }
      }
    }
    for (const note of told) if (!failing.has(note)) told.delete(note);
    const machine = deps.items();
    return await deps.oauth().signInNeeds(bound, partial ? component => !machine.has(component) : undefined);
  };
}
