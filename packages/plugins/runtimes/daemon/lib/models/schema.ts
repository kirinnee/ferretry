/**
 * What a runtime reads of a model catalog (docs/model-catalog.md): the catalog's shape is Logins' (its contract
 * carries the schemas); the helpers that pick a half, a default and a Claude Code tier slot out of one are here,
 * because a runtime's models are derived from them at apply time (`./runtime.ts`).
 *
 * GAP(logins): these helpers are Logins' too (today's `models/schema.ts`); delete this file when Logins' contract
 * exports them.
 *
 * Pure.
 */
import type { ModelCatalogFile, ModelTierSchema } from '@ferretry/plugin-logins/contract';
import type { z } from 'zod';
import type { HarnessKind } from '../manifest.ts';

export type ModelTier = z.infer<typeof ModelTierSchema>;
export type CatalogHalf = NonNullable<ModelCatalogFile[HarnessKind]>;
export type CatalogModel = CatalogHalf['models'][number];
export type { ModelCatalogFile };

/**
 * Claude Code's tier slots and the variable each is set through. `subagent` is the model Claude Code's
 * subagents run on. Pinned by Ferretry so `/model opus` lands on the catalog's model on every backend.
 */
export const CLAUDE_TIER_VARIABLES = {
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  subagent: 'CLAUDE_CODE_SUBAGENT_MODEL',
} as const;
type ClaudeTierSlot = keyof typeof CLAUDE_TIER_VARIABLES;

/**
 * Claude Code's `fable` slot. It is no tier a catalog names: where a catalog pins Claude Code's slots, `fable` takes the
 * list's own Fable when it holds one (a model that is a Claude Fable by its name, the first listed: a gateway that sells
 * Claude's models), else the model of the `opus` slot (else the `sonnet` one), so that `fable` never leaves for a login
 * that is not Claude's under a name its maker does not list. A catalog that pins neither writes nothing.
 */
export const FABLE_VARIABLE = 'ANTHROPIC_DEFAULT_FABLE_MODEL';

/** A model id that is a Claude Fable by its own name (`claude-fable-5-2`, `~anthropic/claude-fable-latest`, `us.anthropic.claude-fable-5`). */
const CLAUDE_FABLE_NAME = /(?:^|[/.])claude-fable(?:-|$)/iu;

/** The Fable a list holds of its own: the first model that is a Claude Fable by its name. Read from the list, no maker named. */
export const ownFableOf = (half: CatalogHalf): CatalogModel | undefined =>
  half.models.find(model => CLAUDE_FABLE_NAME.test(model.id));

/**
 * The catalogs whose models ARE Claude's own names (Claude's own key and the three clouds that serve it): `fable` there is
 * Claude's real Fable, so no slot is written for it and a launch is byte for byte what it was.
 */
export const CLAUDE_OWN_CATALOGS: ReadonlySet<string> = new Set([
  'anthropic',
  'amazon-bedrock',
  'bedrock-mantle',
  'google-vertex',
]);

/** The families of Claude's models that Claude Code takes as a name of their own, wherever it goes. */
export const CLAUDE_FAMILIES = {
  opus: { label: 'Opus', tier: 'best' },
  sonnet: { label: 'Sonnet', tier: 'balanced' },
  haiku: { label: 'Haiku', tier: 'fast' },
} as const satisfies Readonly<Record<string, { readonly label: string; readonly tier: ModelTier }>>;

/** The family a model of Claude's is of, by its name (`us.anthropic.claude-opus-5-6`), or `undefined`. */
export const familyOf = (id: string): keyof typeof CLAUDE_FAMILIES | undefined =>
  /(?:^|[/.])claude-(opus|sonnet|haiku)-/iu.exec(id)?.[1]?.toLowerCase() as keyof typeof CLAUDE_FAMILIES | undefined;

/** A slot's value without its context suffix: the catalog id it names. */
export const slotModelId = (value: string): string => value.replace(/\[[^\]]*\]$/u, '');

/** A catalog, read: its id (the file name) and where it came from. */
export interface ModelCatalog extends ModelCatalogFile {
  readonly id: string;
  readonly origin: 'built-in' | 'published' | 'file';
  /**
   * Its models are Claude Code's own family names (`opus`), which Claude Code turns into a model of wherever the login goes: what stands in
   * for a list whose names cannot be used there (`./catalog.ts`).
   */
  readonly byFamily?: true;
}

/** The half a runtime of `harness` reads, when the catalog has one. */
export const catalogHalf = (catalog: ModelCatalogFile, harness: HarnessKind): CatalogHalf | undefined =>
  catalog[harness];

/** The model a half launches with when nobody names one. Present by construction. */
export const catalogDefault = (half: CatalogHalf): CatalogModel =>
  half.models.find(model => model.default) as CatalogModel;

/** Whether `fable` is pinned for a catalog: only one that is named and is not Claude's own. */
const fableIsPinned = (catalogId: string | undefined): boolean =>
  catalogId !== undefined && !CLAUDE_OWN_CATALOGS.has(catalogId);

/**
 * The model `fable` falls back to where a list holds no Fable of its own: its `opus` slot, else its `sonnet` one. Never a Claude
 * name: a list of Claude's models with no Fable (an older list, a person's own file) writes no line, as before, and never gives
 * Opus in silence. The same rule `fableOfAHandMadeLogin` and the launch apply.
 */
const fableFallback = (half: CatalogHalf): string | undefined => {
  const value = half.tiers?.opus ?? half.tiers?.sonnet;
  return value === undefined || CLAUDES_OWN_NAME.test(value) ? undefined : value;
};

const fableEntry = (half: CatalogHalf): readonly (readonly [string, string])[] => {
  // A list that pins no slot writes no fable line either; one that does pins `fable` to its own Fable, else to `opus`, else `sonnet`.
  if (half.tiers === undefined) return [];
  const own = ownFableOf(half);
  const value = own === undefined ? fableFallback(half) : catalogModelValue(own);
  return value === undefined ? [] : [[FABLE_VARIABLE, value]];
};

/**
 * The variables a Claude Code half pins its tier slots with, each set to the slot's model. Empty for a
 * half that pins none (Claude Code's own aliases then decide).
 */
export function catalogTierEnvironment(half: CatalogHalf): Readonly<Record<string, string>> {
  return Object.fromEntries([
    ...Object.entries(half.tiers ?? {}).flatMap(([slot, value]) =>
      value === undefined ? [] : [[CLAUDE_TIER_VARIABLES[slot as ClaudeTierSlot], value]],
    ),
    ...fableEntry(half),
  ]);
}

/**
 * The catalog model a model id or Claude Code alias names in this half: the id itself, or the model a
 * tier slot (`opus`) is pinned to. `undefined` when it names none of them.
 */
export function catalogModelFor(half: CatalogHalf, id: string, catalogId?: string): CatalogModel | undefined {
  const bare = slotModelId(id);
  const exact = half.models.find(model => model.id === bare);
  if (exact !== undefined) return exact;
  // On a catalog that names itself and is not Claude's own, `fable` is no slot of its own: it names the list's own Fable, else the model `opus` (else `sonnet`) is pinned to.
  if (bare === 'fable' && fableIsPinned(catalogId)) {
    const own = half.tiers === undefined ? undefined : ownFableOf(half);
    if (own !== undefined) return own;
  }
  const pinned =
    half.tiers?.[bare as ClaudeTierSlot] ??
    (bare === 'fable' && fableIsPinned(catalogId) ? fableFallback(half) : undefined);
  return pinned === undefined ? undefined : half.models.find(model => model.id === slotModelId(pinned));
}

/**
 * `derived` (the slots a catalog pins) with its `fable` slot following the `opus` slot as the launch really has it, else the
 * `sonnet` one: the launch is `below` (the login's own variables) under `derived`, under `above` (the profile's and the person's
 * own variables), so a person's own opus value counts and a stale copy in the login does not. A `fable` value a person set, on
 * either side, stays as it is, a catalog that pinned no `fable` (a cloud, Claude's own, no list) gets none, and a list's own
 * Fable (a `fable` that is not its opus model) stays where the list put it, whatever opus the person has.
 */
export function fableFollowsOpus(
  derived: Readonly<Record<string, string>>,
  below: Readonly<Record<string, string>>,
  above: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  if (!(FABLE_VARIABLE in derived)) return derived;
  const { [FABLE_VARIABLE]: _pinned, ...rest } = derived;
  // The person's own value is theirs: the catalog's is not laid over it.
  if (FABLE_VARIABLE in below || FABLE_VARIABLE in above) return rest;
  // A `fable` that is not the catalog's own `opus` (else `sonnet`) model is the list's own Fable: a person's opus does not move it.
  const pinnedOpus = derived[CLAUDE_TIER_VARIABLES.opus] ?? derived[CLAUDE_TIER_VARIABLES.sonnet];
  if (derived[FABLE_VARIABLE] !== pinnedOpus) return derived;
  const launch = { ...below, ...derived, ...above };
  const slot = (name: 'opus' | 'sonnet'): string | undefined => {
    const value = launch[CLAUDE_TIER_VARIABLES[name]];
    return value === undefined || value === '' ? undefined : value;
  };
  const value = slot('opus') ?? slot('sonnet');
  return value === undefined ? rest : { ...rest, [FABLE_VARIABLE]: value };
}

const ADDRESS_VARIABLE = 'ANTHROPIC_BASE_URL';
const CLOUD_SWITCH = /^CLAUDE_CODE_USE_/u;
const SWITCHED_OFF: ReadonlySet<string> = new Set(['', '0', 'false', 'no', 'off']);

/**
 * Whether Claude Code is switched on to run on a cloud (Bedrock, Vertex, Foundry), whose model names are the person's own
 * deployments: a `CLAUDE_CODE_USE_*` variable that is not empty or off, or one kept in the secret store (named by `secretNames`).
 * The one question every place that writes a slot asks.
 */
export const onACloud = (env: Readonly<Record<string, string>>, secretNames: Iterable<string> = []): boolean =>
  Object.entries(env).some(([name, value]) => CLOUD_SWITCH.test(name) && !SWITCHED_OFF.has(value.toLowerCase())) ||
  [...secretNames].some(name => CLOUD_SWITCH.test(name));

/** A model name that is Claude's own: bare, with a maker's prefix (`anthropic/claude-…`) or a cloud's (`us.anthropic.claude-…`). */
export const CLAUDES_OWN_NAME = /(?:^|[/.])claude-/iu;

/**
 * The `fable` slot of a login that sends Claude Code to another company's address and pins the opus slot, but has no catalog that
 * does it for it (made by hand, or a gateway preset with no list): it takes the opus model, so `fable` does not leave under
 * Claude's own name there either. `undefined` when nothing is to be written: no other address (Claude's own, none, one kept in the
 * secret store), a cloud (its names are the person's own deployments), Claude's own catalogs, no opus value, or a `fable` that is
 * already set.
 */
export function fableOfAHandMadeLogin(
  env: Readonly<Record<string, string>>,
  catalogId: string | undefined,
): string | undefined {
  if (FABLE_VARIABLE in env || (catalogId !== undefined && CLAUDE_OWN_CATALOGS.has(catalogId))) return undefined;
  if (onACloud(env)) return undefined;
  const opus = env[CLAUDE_TIER_VARIABLES.opus];
  // A model name kept in the secret store is not copied: its slot stays as the person wrote it.
  if (opus === undefined || opus === '' || /\$\{secret:/u.test(opus)) return undefined;
  // A proxy whose opus value is itself a Claude name serves Claude, and may serve the real Fable: nothing is written, as today.
  if (CLAUDES_OWN_NAME.test(opus)) return undefined;
  const address = env[ADDRESS_VARIABLE];
  if (address === undefined || !URL.canParse(address)) return undefined;
  const host = new URL(address).hostname.toLowerCase();
  return host === 'anthropic.com' || host.endsWith('.anthropic.com') ? undefined : opus;
}

/** The value a CLI is handed this model as: its id with its context suffix, when it has one. */
export const catalogModelValue = (model: Pick<CatalogModel, 'id' | 'suffix'>): string =>
  `${model.id}${model.suffix ?? ''}`;
