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
import { displayNameOf, modelOwnerOf, signInCatalogOf } from '../harness-kind.ts';
import { credentialVariables } from '../account/halves.ts';
import { builtinProfileName } from '../account/builtin-autonomous.ts';
import type { ResolvedModelSet, ResolvedProfile } from '../account/layering.ts';
import { CLAUDE_MODEL } from '../launch-model.ts';
import type { HarnessKind } from '../manifest.ts';
import { type CatalogLogin, loginModelCatalog, type ModelCatalogSources } from './catalog.ts';
import {
  type CatalogHalf,
  catalogDefault,
  catalogHalf,
  catalogModelFor,
  catalogModelValue,
  catalogTierEnvironment,
  CLAUDE_OWN_CATALOGS,
  CLAUDE_TIER_VARIABLES,
  FABLE_VARIABLE,
  familyOf,
  type ModelCatalog,
  type ModelTier,
  ownFableOf,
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
  /**
   * The model a `--model` flag or an `ANTHROPIC_MODEL` of the login or the profile fixes: Claude Code obeys it over every setting.
   * `null` when something fixes it that cannot be read here (a secret): then nothing of the person's is weighed.
   */
  readonly fixedModel?: string | null;
  /** The `model` of the harness settings the profile gives the runtime, when they name one. */
  readonly settingsModel?: string;
  readonly catalog?: ModelCatalog;
  /**
   * The default of the login's own list, as the release or the published list gives it: the model the shipped set holds. A catalog laid
   * over by the last published row (the first moment after a start) has the model the runtime last RAN on as its default, which says
   * nothing of what Ferretry ships, so the shipped set is judged by this one. Absent: the default of `catalog`.
   */
  readonly starter?: string;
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
 * send a beta switch. Where the window is smaller or not stated, the marked name is a row BESIDE the plain one, which others still
 * ask for. A model the catalog does not know is a row of its own, as a local model is, so it is shown and never swapped for another.
 */
function withAsked(
  half: CatalogHalf,
  models: readonly RuntimeModelEntry[],
  asked: string,
): { readonly models: readonly RuntimeModelEntry[]; readonly value: string } {
  const known = catalogModelFor(half, asked);
  if (known === undefined) return asWritten(models, asked);
  const plain = catalogModelValue(known);
  const mark = (known.context ?? 0) >= LONG_WINDOW ? undefined : WINDOW_SELECTOR.exec(asked)?.[0];
  if (mark === undefined) return { models, value: plain };
  const value = `${known.id}${mark}`;
  const row = models.find(model => model.id === plain);
  return row === undefined || models.some(model => model.id === value)
    ? asWritten(models, value)
    : { models: [...models, { ...row, id: value, label: `${row.label} ${mark}` }], value };
}

/**
 * The list with a model exactly as somebody wrote it. A FIXED model is always taken so: Claude Code reads the flag or the variable
 * itself, and what a nickname (`opus`) stands for there is its own version's to say.
 */
const asWritten = (
  models: readonly RuntimeModelEntry[],
  value: string,
): { readonly models: readonly RuntimeModelEntry[]; readonly value: string } => ({
  models: models.some(model => model.id === value)
    ? models
    : [...models, { id: value, label: value, efforts: [], available: true }],
  value,
});

/**
 * Why a runtime that holds no model cannot launch, or `undefined` when it has one. It asks `runtimeModels` the way the launch
 * inventory does (`materialise.ts`), so the picker and a launch give ONE answer: a runtime with no model list is shown
 * refused with this sentence, never offered as launchable.
 */
export function noModelReason(
  modelSet: ResolvedModelSet | undefined,
  harness: HarnessKind,
  credential: CatalogLogin,
  sources: ModelCatalogSources | undefined,
): string | undefined {
  const catalog = sources === undefined ? {} : loginModelCatalog(credential, harness, sources);
  return runtimeModels({ harness, modelSet, ...catalog }).default === undefined
    ? `No model list for ${displayNameOf(harness)} yet`
    : undefined;
}

/** A value as the name of a model, or `undefined`: a secret reference, "default" and what no CLI takes are none. */
const modelName = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== 'default' && CLI_MODEL.test(value) ? value : undefined;

type OwnProfile = Pick<ResolvedProfile, 'applied' | 'env' | 'flags'>;
/** What each settings component says, by name. */
type SettingsBodies = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/**
 * What the settings say at `path` once the harness has merged them: it merges the items in NAME order, whatever order the profile
 * layers them in, so the last one in the alphabet that says something counts.
 */
function settingAt(resolved: OwnProfile, bodies: SettingsBodies | undefined, path: readonly string[]): unknown {
  const names = resolved.applied.filter(layer => layer.componentKind === 'settings').map(layer => layer.name);
  return names.toSorted().reduce<unknown>((found, name) => {
    const said = path.reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], bodies?.[name]);
    return said ?? found;
  }, undefined);
}

/** What the items' launch flags give `name`: every flag is its own word, items in name order, and Claude Code takes the last one. */
function flagValue(flags: OwnProfile['flags'], name: string): string | undefined {
  const words = flags.toSorted((a, b) => (a.layer.name < b.layer.name ? -1 : Number(a.layer.name > b.layer.name)));
  return words.reduce<string | undefined>((given, { flag }, at) => {
    if (flag.startsWith(`${name}=`)) return flag.slice(name.length + 1);
    const next = words[at + 1]?.flag;
    return flag === name && next !== undefined && !next.startsWith('-') ? next : given;
  }, undefined);
}

/** Whether a flag makes Claude Code read no settings of the person's own home, where the default of a start is written. */
const leavesOutTheirs = (flags: OwnProfile['flags']): boolean =>
  flagValue(flags, '--setting-sources')?.split(',').includes('user') === false;

/**
 * The models the person's own configuration names, as `runtimeModels` takes them. The fixed one is what the launch really obeys: a
 * `--model` flag, then the `env` of the settings document, then the profile's variables, then the login's (measured). Where it is
 * fixed by something that cannot be read here, the answer stays the one without the person's own (`null`).
 */
export const ownModelsOf = (
  resolved: OwnProfile | undefined,
  bodies: SettingsBodies | undefined,
  credential?: Parameters<typeof credentialVariables>[0],
): Pick<RuntimeModelsInput, 'fixedModel' | 'settingsModel'> => {
  const unread = resolved !== undefined && leavesOutTheirs(resolved.flags);
  const fixed =
    (resolved === undefined
      ? undefined
      : (flagValue(resolved.flags, '--model') ??
        (unread ? undefined : settingAt(resolved, bodies, ['env', CLAUDE_MODEL])) ??
        resolved.env[CLAUDE_MODEL]?.value)) ??
    (credential === undefined ? undefined : credentialVariables(credential)[CLAUDE_MODEL]);
  const fixedModel = fixed === undefined || fixed === '' ? (unread ? null : undefined) : (modelName(fixed) ?? null);
  const settingsModel = resolved === undefined ? undefined : modelName(settingAt(resolved, bodies, ['model']));
  return {
    ...(fixedModel === undefined ? {} : { fixedModel }),
    ...(settingsModel === undefined ? {} : { settingsModel }),
  };
};

/**
 * Whether a model set is the one Ferretry ships for the harness: its name AND its one model, the `starter`. It is nobody's choice, so
 * the person's own settings come before it. It is never written as a file, so a file of that name with another model is theirs.
 */
export const isShippedSet = (set: ResolvedModelSet, harness: HarnessKind, starter: string | undefined): boolean =>
  set.source === 'model-set' &&
  set.layer?.name === builtinProfileName(harness) &&
  set.models.length === 1 &&
  set.declaredDefault === starter;

/** Whether a catalog is the own list of the harness that Claude's names belong to: only there does a Claude name mean something. */
export const isOwnClaudeCatalog = (catalog: ModelCatalog, harness: HarnessKind): boolean =>
  modelOwnerOf('opus') === harness && catalog.id === signInCatalogOf(harness);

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
  // WHICH DEFAULT WINS: a model a flag or a variable fixes, then the model set the person chose for this runtime, then the `model`
  // in their own harness settings, then the model set Ferretry ships. The winner is THE default: the picker shows it and a start
  // with no model runs on it, so the two cannot differ. On another company's list the person's Claude names mean nothing, and its
  // own default stands as before.
  const set = input.modelSet?.source === 'model-set' ? input.modelSet : undefined;
  // Family names are Claude Code's own wherever the login goes, so there too the person's names count.
  const { byFamily } = input.catalog;
  const own = (byFamily === true || isOwnClaudeCatalog(input.catalog, input.harness)) && input.fixedModel !== null;
  const starter = byFamily === true ? set?.declaredDefault : (input.starter ?? catalogDefault(half).id);
  const setModel =
    set === undefined || isShippedSet(set, input.harness, starter) ? undefined : modelName(set.declaredDefault);
  // A set that names a model as Claude's own maker does (`claude-opus-5-6`) means its family where that name is not known.
  const chosenSet =
    byFamily === true && setModel?.startsWith('claude-') === true ? (familyOf(setModel) ?? setModel) : setModel;
  const asked = own ? (chosenSet ?? input.settingsModel) : undefined;
  const { models, value } =
    own && input.fixedModel !== undefined
      ? asWritten(listed, input.fixedModel)
      : asked === undefined
        ? { models: listed, value: undefined }
        : withAsked(half, listed, asked);
  const isAvailable = (id: string) => models.some(model => model.id === id && model.available);
  const declared = set === undefined ? undefined : catalogModelFor(half, set.declaredDefault, input.catalog.id);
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
      Object.entries(catalogTierEnvironment(half)).filter(
        ([variable]) =>
          !personOwned.has(variable) &&
          // `fable` follows `opus`: a person's own deployments there (a cloud) are theirs, so the slot stays as it is today.
          // A list's own Fable is no copy of `opus`: it stays whoever owns `opus`.
          !(
            variable === FABLE_VARIABLE &&
            ((personOwned.has(CLAUDE_TIER_VARIABLES.opus) && ownFableOf(half) === undefined) ||
              CLAUDE_OWN_CATALOGS.has(catalog.id))
          ),
      ),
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
  credential: CatalogLogin,
  harness: HarnessKind,
  sources: ModelCatalogSources | undefined,
  starter: string | undefined,
): LaunchModels {
  const catalog: Partial<ReturnType<typeof loginModelCatalog>> =
    sources === undefined ? {} : loginModelCatalog(credential, harness, sources);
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
    // Family names are not all a login can use: a model pinned by its full name is never judged gone by them.
    offered:
      derived.catalog === undefined || catalog.catalog?.byFamily === true
        ? undefined
        : derived.models.filter(m => m.available).map(m => m.id),
  };
}
