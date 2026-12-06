import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { HarnessView } from '../../contract/index.ts';

/**
 * The harnesses installed on this machine, as the registry lists them (`FerretsApi.harnesses`), each with the name its own
 * facts give (`harnessFacts`), the login kinds it accepts and whether the tool is on this machine (`harnessInstall`: a
 * cached, memory-only answer, so this never waits for a harness to start anything). Nothing here names a harness: a third
 * plugin appears with no edit. A key whose facts the registry cannot give is left out (it cannot be named to a person), and
 * Ferrets off is none. A registry with no `harnessInstall` adds neither field.
 */
export function installedHarnesses(
  ferrets: Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessInstall'> | undefined,
): readonly HarnessView[] {
  if (ferrets === undefined) return [];
  try {
    return ferrets.harnesses().flatMap(key => {
      const label = ferrets.harnessFacts(key)?.displayName;
      if (label === undefined) return [];
      const facts = ferrets.harnessInstall?.(key);
      return [
        {
          key,
          label,
          ...(facts === undefined ? {} : { accepts: [...facts.accepts] }),
          ...(facts?.install === undefined ? {} : { install: facts.install }),
        },
      ];
    });
  } catch {
    return [];
  }
}
