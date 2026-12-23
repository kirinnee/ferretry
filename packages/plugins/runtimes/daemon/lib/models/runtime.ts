/**
 * What a runtime offers and launches with, once its login's model catalog is known
 * (docs/model-catalog.md): the ONE derivation the published manifest, the wrappers and the runtime list
 * all read, so a picker, `--model` and Claude Code's tier slots can never disagree.
 *
 * - A login WITH a catalog offers exactly that catalog's models for the runtime's CLI. The profile's
 *   model set no longer chooses the list — a profile is shared by logins on different providers, and a
 *   Claude model id means nothing to GLM — but its default still wins when it names one of the catalog's
 *   models, by id or by a tier alias (`opus`).
 * - A login WITHOUT one (an environment login made by hand) offers its profile's model set, as before.
 *
 * WHO OWNS A TIER VARIABLE. A catalog pins Claude Code's tier slots (`ANTHROPIC_DEFAULT_OPUS_MODEL`…),
 * and the pin replaces whatever the login's file holds for that variable — that is how a login made
 * before a model changed picks the change up without anybody editing it. The one exception is a
 * variable the login's PRESET declares as the person's to fill in (Microsoft Foundry's deployment
 * names): the person's value stands. To pin a model on a machine, override the catalog in
 * `config/models/<id>.yaml`.
 *
 * Pure.
 */
import type { LocalModels } from '@ferretry/plugin-logins/contract';
import { displayNameOf, signInCatalogOf } from '../harness-kind.ts';
import { credentialVariables } from '../account/halves.ts';
import { builtinProfileName } from '../account/builtin-autonomous.ts';
import type { ResolvedModelSet, ResolvedProfile } from '../account/layering.ts';
import type { Credential } from '../account/schema.ts';
import { CLAUDE_MODEL } from '../launch-model.ts';
import type { HarnessKind } from '../manifest.ts';
import { loginModelCatalog, type ModelCatalogSources } from './catalog.ts';
import {
  type CatalogHalf,
  catalogDefault,
  catalogHalf,
  catalogModelFor,
  catalogModelValue,
  catalogTierEnvironment,
  type ModelCatalog,
  type ModelTier,
} from './schema.ts';

/** A `[1m]`-style selector at the end of a model name. */
const WINDOW_SELECTOR = /\[[^\]]*\]$/u;
/** What `[1m]` asks for, in tokens. */
const LONG_WINDOW = 1_000_000;
/** One word a CLI takes after `--model`: the catalog's own grammar, with an optional selector. Anything else is no model name. */
const CLI_MODEL = /^[A-Za-z0-9~][A-Za-z0-9._:~/@+-]{0,159}(?:\[[a-z0-9]{1,8}\])?$/u;

/** One model a runtime offers. `id` is the value the CLI is handed (with a context suffix). */
interface RuntimeModelEntry {
  readonly id: string;
  readonly label: string;
  readonly tier?: ModelTier;
  readonly context?: number;
  /** `context` is the owner's own number (`ownContext`), which beats a harness's report; absent it is the list's. */
  readonly contextOwn?: true;
  readonly reasoning?: boolean;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly note?: string;
  readonly available: boolean;
  /** Installed on this machine, as the local server reported it. */
  readonly local?: true;
}

/** The catalog a runtime's models came from, as a picker names it. */
interface RuntimeModelCatalogSource {
  readonly id: string;
  readonly label: string;
  readonly origin: ModelCatalog['origin'];
  readonly customIds: boolean;
  readonly docs: string;
  readonly detect?: 'ollama';
}

export interface RuntimeModels {
  readonly catalog?: RuntimeModelCatalogSource;
  readonly models: readonly RuntimeModelEntry[];
  /** What the runtime launches with; `undefined` when it can use none of them. */
  readonly default: string | undefined;
  /** The variables the catalog pins for this runtime, to be laid over the login's. */
  readonly env: Readonly<Record<string, string>>;
  /** What the last read of the local server found, when this catalog detects one and it was read. */
  readonly local?: LocalModels;
}

export interface RuntimeModelsInput {
  readonly harness: HarnessKind;
  readonly modelSet: ResolvedModelSet | undefined;
  /** The `ANTHROPIC_MODEL` the login or the profile fixes, when it does: Claude Code obeys it over every setting. */
  readonly environmentModel?: string;
  /** The `model` of the harness settings the profile gives the runtime, when they name one. */
  readonly settingsModel?: string;
  readonly catalog?: ModelCatalog;
  /** Variables the login's preset declares as the person's: a catalog pin never replaces them. */
  readonly personOwned?: ReadonlySet<string>;
  /** The model ids the login can use (E23); absent when nobody knows. */
  readonly availableModels?: readonly string[];
  /** What the local server the catalog detects reported (docs/model-catalog.md § Local models). */
  readonly local?: LocalModels;
}

const fromModelSet = (modelSet: ResolvedModelSet | undefined): RuntimeModels => {
  if (modelSet === undefined || modelSet.source === 'harness-default')
    return { models: [], default: undefined, env: {} };
  return {
    models: modelSet.models.map(model => ({ id: model.id, label: model.id, efforts: [], available: model.available })),
    default: modelSet.default,
    env: {},
  };
};

const entry = (model: CatalogHalf['models'][number], usable: ReadonlySet<string> | undefined): RuntimeModelEntry => {
  const value = catalogModelValue(model);
  return {
    id: value,
    label: model.label,
    tier: model.tier,
    ...(model.ownContext !== undefined
      ? { context: model.ownContext, contextOwn: true as const }
      : model.context === undefined
        ? {}
        : { context: model.context }),
    ...(model.reasoning === undefined && model.efforts.length === 0
      ? {}
      : { reasoning: model.reasoning ?? model.efforts.length > 0 }),
    efforts: [...model.efforts],
    ...(model.defaultEffort === undefined ? {} : { defaultEffort: model.defaultEffort }),
    ...(model.note === undefined ? {} : { note: model.note }),
    available: usable === undefined || usable.has(value) || usable.has(model.id),
  };
};

/**
 * A local server's installed models, in place of the catalog's list. The catalog still describes a model
 * it knows (tier, context, efforts) — a model the server has that the catalog does not is listed as it
 * is, by id — and a catalog model the server does not have is left out, because it could not launch.
 * Only a server that answered with models changes the list: every other state keeps the catalog's
 * suggestions, so a person can still pick one and read the sentence that says how to install it.
 */
function withLocalModels(
  half: CatalogHalf,
  models: readonly RuntimeModelEntry[],
  local: LocalModels | undefined,
): readonly RuntimeModelEntry[] {
  if (local === undefined || local.state !== 'found') return models;
  const installed = new Set(local.models.map(model => model.id));
  const known = new Set(half.models.map(model => catalogModelValue(model)));
  const fromCatalog = models
    .filter(model => installed.has(model.id))
    .map(model => ({ ...model, local: true as const }));
  const extra = local.models
    .filter(model => !known.has(model.id))
    .map(model => ({ id: model.id, label: model.label, efforts: [], available: true, local: true as const }));
  return [...fromCatalog, ...extra];
}

/**
 * The list with the model the person asked for in it, by the exact name a start uses. A `[1m]` they wrote is dropped where the
 * catalog says the model holds a million tokens by itself: the window is the same (measured), and the mark alone makes Claude Code
 * send a beta switch. It is kept, on that model's row, where the window is smaller or not stated. A model the catalog does not know
 * is a row of its own, as a local model is, so that it is shown and never swapped for another without a word.
 */
function withAsked(
  half: CatalogHalf,
  models: readonly RuntimeModelEntry[],
  asked: string,
): { readonly models: readonly RuntimeModelEntry[]; readonly value: string } {
  const known = catalogModelFor(half, asked);
  if (known === undefined)
    return { models: [...models, { id: asked, label: asked, efforts: [], available: true }], value: asked };
  const listed = catalogModelValue(known);
  const mark = (known.context ?? 0) >= LONG_WINDOW ? undefined : WINDOW_SELECTOR.exec(asked)?.[0];
  const value = mark === undefined ? listed : `${known.id}${mark}`;
  return { models: models.map(model => (model.id === listed ? { ...model, id: value } : model)), value };
}

/**
 * Why a runtime that holds no model cannot launch, or `undefined` when it has one. It asks `runtimeModels` the way the launch
 * inventory does (`materialise.ts`), so the picker and a launch give ONE answer: a runtime with no model list is shown
 * refused with this sentence, never offered as launchable.
 */
export function noModelReason(
  modelSet: ResolvedModelSet | undefined,
  harness: HarnessKind,
  credential: Pick<Credential, 'store' | 'preset'>,
  sources: ModelCatalogSources | undefined,
): string | undefined {
  const catalog = sources === undefined ? {} : loginModelCatalog(credential, harness, sources);
  return runtimeModels({ harness, modelSet, ...catalog }).default === undefined
    ? `No model list for ${displayNameOf(harness)} yet`
    : undefined;
}

/** The models the person's own configuration names, as `runtimeModels` takes them. A secret reference is no name to show. */
export const ownModelsOf = (
  resolved: Pick<ResolvedProfile, 'settings' | 'env'> | undefined,
  credential: Parameters<typeof credentialVariables>[0],
): Pick<RuntimeModelsInput, 'environmentModel' | 'settingsModel'> => {
  const named = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== 'default' && CLI_MODEL.test(value) ? value : undefined;
  const environmentModel = named(resolved?.env[CLAUDE_MODEL]?.value ?? credentialVariables(credential)[CLAUDE_MODEL]);
  const settingsModel = named(resolved?.settings.value.model);
  return {
    ...(environmentModel === undefined ? {} : { environmentModel }),
    ...(settingsModel === undefined ? {} : { settingsModel }),
  };
};

/** The runtime's models, default and pinned variables (module doc). */
export function runtimeModels(input: RuntimeModelsInput): RuntimeModels {
  const half = input.catalog === undefined ? undefined : catalogHalf(input.catalog, input.harness);
  if (input.catalog === undefined || half === undefined) return fromModelSet(input.modelSet);
  const usable = input.availableModels === undefined ? undefined : new Set(input.availableModels);
  const listed = withLocalModels(
    half,
    half.models.map(model => entry(model, usable)),
    input.local,
  );
  // WHICH DEFAULT WINS: a model the login or the profile fixes as a variable, then the model set the person chose for this
  // runtime, then the `model` in their own harness settings, then the model set Ferretry ships. The winner is THE default: the
  // picker shows it and a start with no model runs on it, so the two cannot differ.
  const set = input.modelSet?.source === 'model-set' ? input.modelSet : undefined;
  // Only on the harness maker's own models, and only Claude Code (the one half with tiers): a Claude name in the person's
  // settings means nothing to another company, whose own default stands as before.
  const own = half.tiers !== undefined && input.catalog.id === signInCatalogOf(input.harness);
  const shipped = set === undefined || set.layer?.name === builtinProfileName(input.harness);
  const asked = own
    ? (input.environmentModel ?? (shipped ? undefined : set.declaredDefault) ?? input.settingsModel)
    : undefined;
  const { models, value } = asked === undefined ? { models: listed, value: undefined } : withAsked(half, listed, asked);
  const isAvailable = (id: string) => models.some(model => model.id === id && model.available);
  const declared = set === undefined ? undefined : catalogModelFor(half, set.declaredDefault);
  const preferred = [
    ...(value === undefined ? [] : [value]),
    ...[declared, catalogDefault(half)].flatMap(model => (model === undefined ? [] : [catalogModelValue(model)])),
  ];
  const chosen = preferred.find(isAvailable) ?? models.find(model => model.available)?.id;
  const personOwned = input.personOwned ?? new Set<string>();
  const { catalog } = input;
  return {
    catalog: {
      id: catalog.id,
      label: catalog.label,
      origin: catalog.origin,
      customIds: catalog.customIds,
      docs: half.docs ?? catalog.docs,
      ...(catalog.detect === undefined ? {} : { detect: catalog.detect }),
    },
    models,
    default: chosen,
    env: Object.fromEntries(
      Object.entries(catalogTierEnvironment(half)).filter(([variable]) => !personOwned.has(variable)),
    ),
    ...(input.local === undefined ? {} : { local: input.local }),
  };
}

/** The model a login launches a harness with, and the models its catalog offers (when it reads one). */
export interface LaunchModels {
  /** What the runtime launches with when nothing is pinned: `undefined` when nothing names one. */
  readonly model: string | undefined;
  /** The models this login can use now, or `undefined` when it reads no catalog (a pinned model is then never judged gone). */
  readonly offered: readonly string[] | undefined;
}

/**
 * What a derived runtime of `harness` on a login launches with NOW, resolved through THAT login's catalog (a provider login
 * answers its provider's default, never the harness maker's starter). It is `runtimeModels` over the built-in profile's
 * starter model set, the same call a launch makes, so the pin records exactly what the first launch would have used.
 */
export function launchModelsOf(
  credential: Pick<Credential, 'store' | 'preset'>,
  harness: HarnessKind,
  sources: ModelCatalogSources | undefined,
  starter: string | undefined,
): LaunchModels {
  const catalog = sources === undefined ? {} : loginModelCatalog(credential, harness, sources);
  // Only `source` and `declaredDefault` of a model set are read where a catalog is present, so the starter stands in for the
  // profile's model set without a layer of its own.
  const modelSet =
    starter === undefined
      ? undefined
      : ({
          source: 'model-set',
          models: [{ id: starter, available: true }],
          declaredDefault: starter,
          default: starter,
          fellBack: false,
          noneAvailable: false,
        } as unknown as ResolvedModelSet);
  const derived = runtimeModels({ harness, modelSet, ...catalog });
  return {
    model: derived.default,
    offered: derived.catalog === undefined ? undefined : derived.models.filter(m => m.available).map(m => m.id),
  };
}
