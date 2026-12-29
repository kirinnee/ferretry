import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { modeOfKey, STRONG_MODELS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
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
          ...(ferrets.harnessRuntime?.(key)?.ownSignIn === true ? { ownSignIn: true as const } : {}),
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

/** How long a sign-in look may take before it counts as "cannot say". */
const LOOK_MS = 1500;

/**
 * Adds the one optional fact `signedIn` to each tool whose own CLI holds its sign-in and whose harness offers a look. Names no tool; a
 * slow or failing look is `unknown`. Nothing here carries an account, a path or an address.
 */
export async function withSignedIn(
  views: readonly HarnessView[],
  ferrets: Pick<FerretsApi, 'harnessRuntime'> | undefined,
  clock: Pick<Clock, 'after'>,
  lookMs: number = LOOK_MS,
): Promise<readonly HarnessView[]> {
  if (ferrets === undefined) return views;
  return Promise.all(
    views.map(async view => {
      const look = view.signIn === 'machine' ? ferrets.harnessRuntime?.(view.key)?.signedIn : undefined;
      if (look === undefined) return view;
      // The wait runs on the kernel's clock and is cancelled when the look answers first, so a quick look leaves no timer behind.
      const seen = await new Promise<NonNullable<HarnessView['signedIn']>>(resolve => {
        const cancel = clock.after(milliseconds(lookMs), () => resolve('unknown'));
        void look()
          .catch(() => 'unknown' as const)
          .then(answer => {
            cancel();
            resolve(answer);
          });
      });
      return { ...view, signedIn: seen };
    }),
  );
}

/** What a ferret is told: the same view without the sign-in look (`GET /v1/onboarding` is open to any caller; the look is for a person's page). */
export const withoutSignedIn = (views: readonly HarnessView[]): readonly HarnessView[] =>
  views.map(({ signedIn: _look, ...rest }) => rest);
