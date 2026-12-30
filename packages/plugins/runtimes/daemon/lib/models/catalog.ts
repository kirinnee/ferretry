/**
 * Which model catalog a login reads, and what a runtime knows about catalogs when it decides its models
 * (docs/model-catalog.md). The catalogs themselves (the built-in files, the published one, `config/models/`) are
 * Logins'; a runtime is handed them as {@link ModelCatalogSources}.
 *
 * GAP(logins): this is Logins' too (today's `models/catalog.ts`, less its built-in YAML); delete when Logins'
 * contract exports the derivation.
 *
 * Pure.
 */
import type { LocalModels } from '@ferretry/plugin-logins/contract';
import { credentialVariables } from '../account/halves.ts';
import type { Credential } from '../account/schema.ts';
import type { HarnessKind } from '../manifest.ts';
import { signInCatalogOf, supportedKinds } from '../harness-kind.ts';
import { CLAUDE_FAMILIES, familyOf, type ModelCatalog } from './schema.ts';

/** What is read of a login to find its catalog: where it is kept, its preset, and its variables for the region it goes to. */
export type CatalogLogin = Pick<Credential, 'store' | 'preset'> & Partial<Parameters<typeof credentialVariables>[0]>;

/**
 * Which catalog a login reads: a sign-in login its CLI's maker's (`signInCatalogOf`), an environment login its preset's.
 * `undefined` for an environment login made by hand or from a preset that names none — its runtimes
 * offer what their profile's model set says, as before catalogs.
 */
function loginModelCatalogId(
  credential: CatalogLogin,
  harness: HarnessKind,
  presets: readonly Pick<ModelSourcePreset, 'id' | 'catalog'>[],
): string | undefined {
  if (credential.store !== 'environment') return signInCatalogOf(harness);
  if (credential.preset === undefined) return undefined;
  return presets.find(preset => preset.id === credential.preset)?.catalog;
}

/**
 * The slice of a preset a runtime reads to decide its models: the catalog a login made from it reads, and the variables
 * each half takes (the person's own, which a catalog pin never replaces). A full `ProviderPreset` is one.
 */
export interface ModelSourcePreset {
  readonly id: string;
  readonly catalog?: string;
  readonly halves: Readonly<Partial<Record<HarnessKind, { readonly env: Readonly<Record<string, unknown>> }>>>;
}

/** What a machine knows about catalogs when it decides a runtime's models. */
export interface ModelCatalogSources {
  readonly catalogs: Readonly<Record<string, ModelCatalog>>;
  readonly presets: readonly ModelSourcePreset[];
  /** What the last read of each local server found, by the `detect` kind a catalog names. */
  readonly local?: { readonly ollama?: LocalModels };
}

/**
 * Whether a list's names can be used where this login goes. Amazon Bedrock's names carry the geography they run in (`us.anthropic.…`), and
 * one of another geography is refused there. The list Ferretry ships holds the American names, so it is for a login that says an American
 * region. One that says another region, or none (the AWS profile's own region counts then, which nobody reads here), gets the family names
 * instead ({@link byFamily}): Claude Code knows the names of its own region (https://code.claude.com/docs/en/amazon-bedrock). A list the
 * owner wrote with other names stands.
 *
 * Vercel's list names models as its `/claude-code` address does (`claude-code/anthropic/…`). Its plain address is not said to know that
 * prefix (https://vercel.com/docs/ai-gateway/coding-agents/claude-code), so a login that goes there keeps the names its own setup uses, by family too.
 */
function servesWhereItGoes(catalog: ModelCatalog, credential: CatalogLogin, harness: HarnessKind): boolean {
  const holds = (prefix: string): boolean =>
    [...(catalog.claude?.models ?? []), ...(catalog.codex?.models ?? [])].some(model => model.id.startsWith(prefix));
  const { AWS_REGION, ANTHROPIC_BASE_URL } = credentialVariables({
    ...credential,
    harness: credential.harness ?? harness,
  });
  if (holds('us.')) return /^us-(?!gov-)/u.test(AWS_REGION ?? '');
  // No address is the one its preset gives it.
  return ANTHROPIC_BASE_URL === undefined || !holds('claude-code/') || /\/claude-code\/?$/u.test(ANTHROPIC_BASE_URL);
}

/**
 * The list of a login whose own list cannot be used where it goes: `opus`, `sonnet` and `haiku`, which Claude Code itself turns into the
 * model that is there, or into the one the person's `ANTHROPIC_DEFAULT_OPUS_MODEL` names. It pins no variable. The runtime so has a model
 * to start on, never "no list". How long a window is depends on the model that comes out, so none is said. A tool without families of its
 * own (no `claude` half) gets no list.
 */
function byFamily(catalog: ModelCatalog): ModelCatalog | undefined {
  const { claude, codex: _codex, ...about } = catalog;
  if (claude === undefined) return undefined;
  const first = familyOf(claude.models.find(model => model.default)?.id ?? '') ?? 'opus';
  const models = Object.entries(CLAUDE_FAMILIES).map(([id, { label, tier }]) => {
    const known = claude.models.find(model => familyOf(model.id) === id);
    return {
      id,
      label,
      tier,
      efforts: [...(known?.efforts ?? [])],
      ...(known?.defaultEffort === undefined ? {} : { defaultEffort: known.defaultEffort }),
      default: id === first,
    };
  });
  return {
    ...about,
    customIds: true,
    byFamily: true,
    claude: { ...(claude.docs === undefined ? {} : { docs: claude.docs }), models },
  };
}

/**
 * The catalog a login's runtime of `harness` reads, and the variables its preset declares as the
 * person's to fill in (`./runtime.ts`: a catalog pin never replaces those). No catalog when the login
 * names none, or names one this machine does not have.
 */
export function loginModelCatalog(
  credential: CatalogLogin,
  harness: HarnessKind,
  sources: ModelCatalogSources,
): {
  readonly catalog?: ModelCatalog;
  readonly personOwned: ReadonlySet<string>;
  readonly local?: LocalModels;
} {
  const id = loginModelCatalogId(credential, harness, sources.presets);
  const named = id === undefined ? undefined : sources.catalogs[id];
  const catalog = named === undefined || servesWhereItGoes(named, credential, harness) ? named : byFamily(named);
  const preset =
    credential.store === 'environment' ? sources.presets.find(entry => entry.id === credential.preset) : undefined;
  const personOwned = new Set(Object.keys(preset?.halves[harness]?.env ?? {}));
  const local = catalog?.detect === undefined ? undefined : sources.local?.[catalog.detect];
  return { ...(catalog === undefined ? {} : { catalog }), personOwned, ...(local === undefined ? {} : { local }) };
}

/**
 * The model each harness STARTS with when nothing names another: the default model of the catalog its sign-in reads
 * (docs/model-catalog.md), never a model id written here. A harness whose catalog this machine does not hold (Logins could
 * not be read) has no entry: the starter is then absent, and the built-in profile of that harness holds no model set.
 */
export type StarterModels = Readonly<Partial<Record<HarnessKind, string>>>;

/** No starter for any harness: what a reader that only needs profile NAMES passes. */
export const NO_STARTERS: StarterModels = {};

export function starterModelsOf(sources: Pick<ModelCatalogSources, 'catalogs'> | undefined): StarterModels {
  if (sources === undefined) return NO_STARTERS;
  const starters: Partial<Record<HarnessKind, string>> = {};
  for (const harness of supportedKinds()) {
    const catalogId = signInCatalogOf(harness);
    const half = sources.catalogs[catalogId]?.[harness];
    const model = half?.models.find(candidate => candidate.default);
    if (model !== undefined) starters[harness] = model.id;
  }
  return starters;
}
