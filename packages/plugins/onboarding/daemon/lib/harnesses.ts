import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { modeOfKey, STRONG_MODELS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import type { HarnessView } from '../../contract/index.ts';

/** The built-in agent's mode for a key and the contract's strong-model list as sources (the page tests a model; it never holds a list of its own). */
const builtinOf = (key: string): NonNullable<HarnessView['builtin']> => ({
  mode: modeOfKey(key) ?? 'strict',
  strongModels: STRONG_MODELS.map(pattern => ({ source: pattern.source, flags: pattern.flags })),
});

/**
 * The harnesses installed on this machine, as the registry lists them (`FerretsApi.harnesses`), each with the name its own
 * facts give (`harnessFacts`), the login kinds it accepts and whether the tool is on this machine (`harnessInstall`: a
 * cached, memory-only answer, so this never waits for a harness to start anything). Nothing here names a harness: a third
 * plugin appears with no edit. A tool whose own CLI holds the machine's sign-in says so (`signIn: 'machine'`). A key whose facts the registry cannot give is left out (it cannot be named to a person), and
 * Ferrets off is none. A registry with no `harnessInstall` adds neither field.
 */
export function installedHarnesses(
  ferrets: Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessInstall' | 'harnessRuntime'> | undefined,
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
          ...(ferrets.harnessRuntime?.(key)?.signIn === 'machine' ? { signIn: 'machine' as const } : {}),
          ...(facts === undefined ? {} : { accepts: [...facts.accepts] }),
          ...(modeOfKey(key) === undefined
            ? {}
            : { subscriptionRefusal: SUBSCRIPTION_REFUSAL, builtin: builtinOf(key) }),
          ...(facts?.install === undefined ? {} : { install: facts.install }),
        },
      ];
    });
  } catch {
    return [];
  }
}
