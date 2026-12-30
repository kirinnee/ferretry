/**
 * "Start it on this model" when a runtime is added: a model set holding the one model and a profile named after the runtime
 * that layers it over the profile the person chose, written in the SAME change as the runtime. A model the chosen profile
 * already starts on needs neither, and a model the login's catalog does not list is refused by a sentence.
 *
 * Pure.
 */
import { modelHarness, resolveProfile } from '../account/layering.ts';
import { freeName } from '../account/import.ts';
import { builtinProfileName } from '../account/builtin-autonomous.ts';
import { slugName } from '../account/document.ts';
import { displayNameOf } from '../harness-kind.ts';
import type { HarnessKind } from '../manifest.ts';
import { type CatalogLogin, type ModelCatalogSources, loginModelCatalog, starterModelsOf } from '../models/catalog.ts';
import { isOwnClaudeCatalog, isShippedSet, ownModelsOf, runtimeModels } from '../models/runtime.ts';
import { slotModelId } from '../models/schema.ts';
import type { AccountModel } from '../account/schema.ts';

/** What each settings component says, by name. */
type SettingsBodies = NonNullable<Parameters<typeof resolveProfile>[0]['settingsBodies']>;

/** How many of the models a login offers a refusal lists. */
const LISTED = 8;

/** The sentence a model this login does not offer is refused with; `undefined` when it is offered or nobody can say. */
export function unknownModelSentence(
  model: string,
  login: string,
  harness: HarnessKind,
  credential: CatalogLogin,
  sources: ModelCatalogSources | undefined,
): string | undefined {
  const tool = displayNameOf(harness);
  const own = modelHarness(model);
  if (own !== undefined && own !== harness)
    return `${model} is a ${displayNameOf(own)} model, and this runtime runs ${tool}.`;
  if (sources === undefined) return undefined;
  const read = loginModelCatalog(credential, harness, sources);
  // Family names stand in for a list nobody here can read: any other name is the person's to know.
  if (read.catalog?.byFamily === true) return undefined;
  const found = runtimeModels({ harness, modelSet: undefined, ...read });
  const offers = (id: string): boolean => found.models.some(entry => entry.id === id);
  // On Claude's own list a name may carry a `[1m]` its row does not; every other company's names are matched exactly.
  const marked = read.catalog !== undefined && isOwnClaudeCatalog(read.catalog, harness) && model.endsWith('[1m]');
  if (found.catalog === undefined || offers(model) || (marked && offers(slotModelId(model)))) return undefined;
  const ids = found.models.map(entry => entry.id);
  return `${model} is not a model ${login} offers for ${tool}. It offers: ${ids.slice(0, LISTED).join(', ')}${ids.length > LISTED ? ', and more' : ''}.`;
}

/** What says whether the person's own settings come before the shipped set: what they say, and the login's model list. */
export interface OwnSettings {
  readonly bodies: SettingsBodies | undefined;
  readonly credential: CatalogLogin;
  readonly sources: ModelCatalogSources | undefined;
}

/**
 * The model a profile starts a runtime on (the model set's default), or `undefined` when it names none. On Claude's own list the set
 * Ferretry ships says so only while the person's settings are known to name no model: they come before it (`runtimeModels`), so a
 * choice has to be written down. Settings nobody could read count as naming one.
 */
function profileStartsOn(
  model: AccountModel,
  profile: string,
  harness: HarnessKind,
  own: OwnSettings | undefined,
): string | undefined {
  const resolved = resolveProfile({
    model,
    profile,
    harness,
    ...(own?.bodies === undefined ? {} : { settingsBodies: own.bodies }),
  });
  if (!resolved.ok || resolved.resolved.modelSet.source !== 'model-set') return undefined;
  const { modelSet, settings } = resolved.resolved;
  if (own?.sources === undefined) return modelSet.default;
  const { catalog } = loginModelCatalog(own.credential, harness, own.sources);
  const theirs =
    catalog !== undefined &&
    isOwnClaudeCatalog(catalog, harness) &&
    isShippedSet(modelSet, harness, starterModelsOf(own.sources)[harness]) &&
    (settings.unread.length > 0 || ownModelsOf(resolved.resolved, own.bodies).settingsModel !== undefined);
  return theirs ? undefined : modelSet.default;
}

/**
 * The model set and the profile a runtime started on `chosen` is given, or `undefined` when the profile already starts on it.
 * The name is the runtime's, made free among profiles and model sets.
 */
export function modelProfileFor(
  model: AccountModel,
  runtime: string,
  profile: string,
  chosen: string,
  harness: HarnessKind,
  generated?: ReadonlySet<string>,
  own?: OwnSettings,
):
  | { readonly name: string; readonly modelSet: { models: string[]; default: string }; readonly layers: string[] }
  | undefined {
  if (profileStartsOn(model, profile, harness, own) === chosen) return undefined;
  const name = freeName(
    slugName(runtime, 'runtime'),
    candidate => model.profiles[candidate] !== undefined || model.components.modelSets[candidate] !== undefined,
  );
  return {
    name,
    modelSet: { models: [chosen], default: chosen },
    layers: [`profile/${baseOf(model, profile, harness, generated)}`, `modelSets/${name}`],
  };
}

/**
 * The profile a new one is built on. Not one Ferretry generated for a derived runtime (it vanishes with it, and would take every read of
 * the runtimes down): the built-in one, which is always there and holds the same but for its model. And not one that was itself made for
 * another runtime's model: what that one is built on, so two runtimes never hang on each other.
 */
function baseOf(
  model: AccountModel,
  profile: string,
  harness: HarnessKind,
  generated: ReadonlySet<string> | undefined,
): string {
  if (generated?.has(profile) === true) return builtinProfileName(harness);
  const [under, own, ...more] = model.profiles[profile]?.layers ?? [];
  return more.length === 0 && own === `modelSets/${profile}` && under?.startsWith('profile/') === true
    ? under.slice('profile/'.length)
    : profile;
}
