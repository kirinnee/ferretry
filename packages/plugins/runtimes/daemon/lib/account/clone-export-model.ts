/**
 * The model a machine hands to another one. A runtime Ferretry made by itself for a login has no file, and the built-in
 * profile it stands on holds whatever model its harness starts with HERE: the machine that takes the copy would read its own
 * there, and once saved it stands on a profile named after its model (`realisedEdits`), so the next copy would call it changed.
 * It is handed over the way it is saved: on the profile that holds, and is named after, the model it launches with here.
 *
 * Pure: no filesystem, no clock.
 */
import { builtinProfileLayers, starterModelSet } from './builtin-autonomous.ts';
import type { AccountModel } from './schema.ts';
import { nameToSaveOn } from './runtimes-edits.ts';
import { runtimeHarness } from './scope.ts';

export function exportedModel(from: {
  readonly model: AccountModel;
  /** The runtimes and profiles no file holds; absent: none known, and the model is handed over as it is. */
  readonly derivedRuntimes?: ReadonlySet<string>;
  readonly derivedProfiles?: ReadonlySet<string>;
}): AccountModel {
  const { model } = from;
  const runtimes = { ...model.runtimes };
  const profiles = { ...model.profiles };
  const modelSets = { ...model.components.modelSets };
  for (const [name, runtime] of Object.entries(model.runtimes)) {
    if (from.derivedRuntimes?.has(name) !== true || from.derivedProfiles?.has(runtime.profile) !== true) continue;
    const harness = runtimeHarness(model, runtime);
    const starts = model.components.modelSets[runtime.profile]?.default;
    if (harness === undefined || starts === undefined) continue;
    const own = nameToSaveOn(model, runtime, harness, starts);
    if (own === runtime.profile) continue;
    const pinned = { [harness]: starts };
    runtimes[name] = { ...runtime, profile: own };
    profiles[own] ??= { layers: [...builtinProfileLayers(harness, pinned, own)] } as AccountModel['profiles'][string];
    const set = starterModelSet(harness, pinned);
    if (set !== undefined) modelSets[own] ??= set;
  }
  return { ...model, runtimes, profiles, components: { ...model.components, modelSets } };
}
