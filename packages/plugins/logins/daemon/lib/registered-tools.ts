import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProviderPresetCatalog } from '../../contract/index.ts';

/**
 * The tools the daemon's registry has, each with the name its own facts give (`harnessFacts`), whether its CLI holds the
 * machine's one sign-in (`harnessRuntime().signIn`) and the login kinds it says it can spend (`harnessInstall().accepts`,
 * memory-only and safe on a request path). Nothing here names a tool: a harness plugin that arrives later is listed
 * with no edit, and Ferrets off is none.
 */
export function registeredTools(
  ferrets: Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessRuntime' | 'harnessInstall'> | undefined,
): NonNullable<ProviderPresetCatalog['tools']> {
  if (ferrets === undefined) return [];
  try {
    return ferrets.harnesses().flatMap(key => {
      const label = ferrets.harnessFacts(key)?.displayName;
      if (label === undefined) return [];
      const accepts = ferrets.harnessInstall?.(key)?.accepts;
      return [
        {
          key,
          label,
          ...(ferrets.harnessRuntime?.(key)?.signIn === 'machine' ? { machine: true as const } : {}),
          ...(ferrets.harnessRuntime?.(key)?.ownSignIn === true ? { ownSignIn: true as const } : {}),
          ...(accepts === undefined ? {} : { accepts }),
        },
      ];
    });
  } catch {
    return [];
  }
}
