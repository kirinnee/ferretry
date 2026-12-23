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
import { type ModelCatalogSources, loginModelCatalog } from '../models/catalog.ts';
import { isOwnClaudeCatalog, isShippedSet, ownModelsOf, runtimeModels } from '../models/runtime.ts';
import { slotModelId } from '../models/schema.ts';
import type { AccountModel, Credential } from '../account/schema.ts';

/** What each settings component says, by name. */
type SettingsBodies = NonNullable<Parameters<typeof resolveProfile>[0]['settingsBodies']>;

/** How many of the models a login offers a refusal lists. */
const LISTED = 8;

/** The sentence a model this login does not offer is refused with; `undefined` when it is offered or nobody can say. */
export function unknownModelSentence(
  model: string,
  login: string,
  harness: HarnessKind,
  credential: Pick<Credential, 'store' | 'preset'>,
  sources: ModelCatalogSources | undefined,
): string | undefined {
  const tool = displayNameOf(harness);
  const own = modelHarness(model);
  if (own !== undefined && own !== harness)
    return `${model} is a ${displayNameOf(own)} model, and this runtime runs ${tool}.`;
  if (sources === undefined) return undefined;
  const read = loginModelCatalog(credential, harness, sources);
  const found = runtimeModels({ harness, modelSet: undefined, ...read });
  // On Claude's own list a name may carry the `[1m]` its picker row carries; every other company's names are matched exactly.
  const marked = read.catalog !== undefined && isOwnClaudeCatalog(read.catalog, harness) && model.endsWith('[1m]');
  const asked = marked ? slotModelId(model) : model;
  if (found.catalog === undefined || found.models.some(entry => entry.id === asked)) return undefined;
  const ids = found.models.map(entry => entry.id);
  return `${model} is not a model ${login} offers for ${tool}. It offers: ${ids.slice(0, LISTED).join(', ')}${ids.length > LISTED ? ', and more' : ''}.`;
}

/**
 * The model a profile starts a runtime on (the model set's default), or `undefined` when it names none. The set Ferretry ships says
 * so only while the person's own settings are known to name no model: they come before it (`runtimeModels`), so a choice has to be
 * written down. Settings nobody could read count as naming one.
 */
function profileStartsOn(
  model: AccountModel,
  profile: string,
  harness: HarnessKind,
  settingsBodies: SettingsBodies | undefined,
): string | undefined {
  const resolved = resolveProfile({
    model,
    profile,
    harness,
    ...(settingsBodies === undefined ? {} : { settingsBodies }),
  });
  if (!resolved.ok || resolved.resolved.modelSet.source !== 'model-set') return undefined;
  const { modelSet, settings } = resolved.resolved;
  const theirs = settings.unread.length > 0 || ownModelsOf(resolved.resolved).settingsModel !== undefined;
  return isShippedSet(modelSet, harness) && theirs ? undefined : modelSet.default;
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
  settingsBodies?: SettingsBodies,
):
  | { readonly name: string; readonly modelSet: { models: string[]; default: string }; readonly layers: string[] }
  | undefined {
  if (profileStartsOn(model, profile, harness, settingsBodies) === chosen) return undefined;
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
