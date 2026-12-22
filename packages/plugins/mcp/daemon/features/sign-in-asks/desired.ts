import { hasLocalFolder, type FerretsApi } from '@ferretry/core-ferrets/contract';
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
}

/** Requests follow current profile bindings and sign-in generations; launches and renewals only trigger a fresh read. */
export function signInAskNeeds(deps: SignInAskNeedsDeps): () => Promise<readonly SignInNeed[]> {
  return async () => {
    if (deps.runtimes() === undefined) throw new Error('The profile bindings cannot be read yet.');
    const bound = new Set(
      (await componentsOf(deps.items(), deps.runtimes()))
        .filter(component => component.runtimes.length > 0)
        .map(component => component.name),
    );
    for (const ferret of await deps.ferrets.list()) {
      if (!hasLocalFolder(ferret) || ferret.state === 'stopped') continue;
      const live = await deps.catalog().live({
        id: ferret.id,
        harness: ferret.harness,
        folder: ferret.folder,
        ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
      });
      for (const entry of live.repo) if (entry.subject !== undefined) bound.add(entry.subject);
    }
    return await deps.oauth().signInNeeds(bound);
  };
}
