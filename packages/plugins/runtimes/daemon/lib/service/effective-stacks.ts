/**
 * What a launch selects its layers by: which profile a runtime runs on and what that profile names, read from the runtimes
 * and profiles IN EFFECT. That is the account model `runtime show` reads (a runtime derived from a login, its pinned model's
 * generated profile, the built-in profiles), taken from the last load: no login is listed and no credential status is read.
 */
import type { AccountModel } from '../account/schema.ts';
import type { ProfileFile, RuntimeFile } from '../../../contract/index.ts';
import { supportedKindOfKey } from '../harness-kind.ts';

/** The runtimes and profiles in effect, as far as a stack is read from them. */
export interface EffectiveStacks {
  /** The profile a runtime runs on, or `undefined` for a runtime this machine does not have. */
  profileOf(runtime: string): string | undefined;
  /** The layers a profile names as written, or `undefined` for a profile it does not have. */
  layersOf(profile: string): readonly string[] | undefined;
}

export function effectiveStacksOf(model: AccountModel): EffectiveStacks {
  return {
    profileOf: runtime => model.runtimes[runtime]?.profile,
    layersOf: profile => model.profiles[profile]?.layers,
  };
}

/**
 * The reader a launch asks. A runtime the account model cannot hold (its file names a harness Runtimes has no behaviour
 * for, a native runtime) is read from its file and the profile files; so is every runtime on a daemon with no account
 * model. Any other runtime is read from the model, and a model that cannot be read refuses (never an empty answer).
 */
export function effectiveStacksSource(deps: {
  readonly runtimes: () => ReadonlyMap<string, RuntimeFile>;
  readonly profiles: () => ReadonlyMap<string, ProfileFile>;
  /** The model in effect, or `undefined` on a daemon that holds none. */
  readonly model: (fresh: boolean) => Promise<EffectiveStacks | undefined>;
}): (runtime: string, fresh: boolean) => Promise<EffectiveStacks> {
  return async (runtime, fresh) => {
    const harness = deps.runtimes().get(runtime)?.harness;
    const held =
      harness === undefined || supportedKindOfKey(harness) !== undefined ? await deps.model(fresh) : undefined;
    return (
      held ?? {
        profileOf: name => deps.runtimes().get(name)?.profile,
        layersOf: profile => deps.profiles().get(profile)?.contents,
      }
    );
  };
}
