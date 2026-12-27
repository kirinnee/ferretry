/**
 * The model catalogs a machine reads (docs/model-catalog.md), and which one a login gets.
 *
 * THREE SOURCES, ONE SHAPE, THE NEWEST-OWNED WINS, BY ID:
 *
 * 1. `config/models/<id>.yaml` — the machine's own copy, hand-edited. Always wins: it is how the owner
 *    pins a model, or adds a catalog for a preset of their own.
 * 2. The PUBLISHED catalog — `packages/fleet/models/*.yaml` as Ferretry last published it, signed, fetched
 *    by the daemon (`./published.ts`). This is what lets a model list change without a release.
 * 3. The BUILT-IN catalog — the same files compiled into this build: what a machine that has never
 *    fetched one, or is offline, falls back to.
 *
 * The files are imported as TEXT, exactly as presets are, so the binary carries the bytes the
 * repository has and CI publishes the same bytes.
 *
 * Pure.
 */
import amazonBedrock from '../../data/models/amazon-bedrock.yaml' with { type: 'text' };
import anthropic from '../../data/models/anthropic.yaml' with { type: 'text' };
import azureOpenai from '../../data/models/azure-openai.yaml' with { type: 'text' };
import bedrockMantle from '../../data/models/bedrock-mantle.yaml' with { type: 'text' };
import deepseek from '../../data/models/deepseek.yaml' with { type: 'text' };
import gateway from '../../data/models/gateway.yaml' with { type: 'text' };
import githubCopilot from '../../data/models/github-copilot.yaml' with { type: 'text' };
import kiro from '../../data/models/kiro.yaml' with { type: 'text' };
import googleGemini from '../../data/models/google-gemini.yaml' with { type: 'text' };
import googleVertex from '../../data/models/google-vertex.yaml' with { type: 'text' };
import kimi from '../../data/models/kimi.yaml' with { type: 'text' };
import microsoftFoundry from '../../data/models/microsoft-foundry.yaml' with { type: 'text' };
import minimax from '../../data/models/minimax.yaml' with { type: 'text' };
import mistral from '../../data/models/mistral.yaml' with { type: 'text' };
import mistralCodex from '../../data/models/mistral-codex.yaml' with { type: 'text' };
import ollama from '../../data/models/ollama.yaml' with { type: 'text' };
import openai from '../../data/models/openai.yaml' with { type: 'text' };
import openrouter from '../../data/models/openrouter.yaml' with { type: 'text' };
import qwen from '../../data/models/qwen.yaml' with { type: 'text' };
import vercelAiGateway from '../../data/models/vercel-ai-gateway.yaml' with { type: 'text' };
import xai from '../../data/models/xai.yaml' with { type: 'text' };
import zai from '../../data/models/zai.yaml' with { type: 'text' };
import baseten from '../../data/models/baseten.yaml' with { type: 'text' };
import deepinfra from '../../data/models/deepinfra.yaml' with { type: 'text' };
import fireworks from '../../data/models/fireworks.yaml' with { type: 'text' };
import friendli from '../../data/models/friendli.yaml' with { type: 'text' };
import novita from '../../data/models/novita.yaml' with { type: 'text' };
import synthetic from '../../data/models/synthetic.yaml' with { type: 'text' };
import together from '../../data/models/together.yaml' with { type: 'text' };
import type { LocalModels } from '../../../contract/index.ts';
import type { ModelDiscovery } from '../../../contract/index.ts';
import type { Credential } from '../shared/credential.ts';
import { readConfigText } from '@ferretry/std/yaml';
import { type HarnessKind, supportedKinds } from '../shared/harness.ts';
import type { ProviderPreset } from '../presets/schema.ts';
import { type CatalogHalf, type ModelCatalog, type ModelCatalogFile, ModelCatalogFileSchema } from './schema.ts';

/** Every built-in catalog's text, by id. */
export const BUILT_IN_MODEL_CATALOG_TEXTS: Readonly<Record<string, string>> = Object.freeze({
  anthropic,
  openai,
  'amazon-bedrock': amazonBedrock,
  'bedrock-mantle': bedrockMantle,
  'google-vertex': googleVertex,
  'microsoft-foundry': microsoftFoundry,
  zai,
  kimi,
  minimax,
  deepseek,
  qwen,
  openrouter,
  'vercel-ai-gateway': vercelAiGateway,
  gateway,
  'azure-openai': azureOpenai,
  ollama,
  'mistral-codex': mistralCodex,
  'google-gemini': googleGemini,
  'github-copilot': githubCopilot,
  kiro,
  xai,
  mistral,
  baseten,
  deepinfra,
  fireworks,
  friendli,
  novita,
  synthetic,
  together,
});

/** The catalog a SIGN-IN login reads: its CLI's maker. */
export const SIGN_IN_MODEL_CATALOGS: Readonly<Record<HarnessKind, string>> = { claude: 'anthropic', codex: 'openai' };

/** A built-in catalog that does not check: a defect in this repository, never a person's mistake. */
export class BuiltInModelCatalogError extends Error {
  constructor(id: string, problem: string) {
    super(`built-in model catalog ${id} does not check: ${problem}`);
    this.name = 'BuiltInModelCatalogError';
  }
}

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

const issuesSentence = (issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[]) =>
  issues.map(issue => `${issue.path.map(String).join('.') || 'file'}: ${issue.message}`).join('; ');

/** One catalog's plain value, checked. */
export function parseModelCatalog(id: string, value: unknown, origin: ModelCatalog['origin']): Parsed<ModelCatalog> {
  const parsed = ModelCatalogFileSchema.safeParse(value);
  if (!parsed.success) return { ok: false, problem: issuesSentence(parsed.error.issues) };
  return { ok: true, value: { ...parsed.data, id, origin } };
}

/** One catalog file's text, checked. */
export function parseModelCatalogText(id: string, text: string, origin: ModelCatalog['origin']): Parsed<ModelCatalog> {
  const read = readConfigText(text);
  if (!read.ok) return { ok: false, problem: read.errors.map(error => error.message).join('; ') };
  return parseModelCatalog(id, read.read.value, origin);
}

/** The built-in catalogs, checked, by id. Throws {@link BuiltInModelCatalogError} when a shipped file is broken. */
export function builtInModelCatalogs(): Readonly<Record<string, ModelCatalog>> {
  return Object.fromEntries(
    Object.entries(BUILT_IN_MODEL_CATALOG_TEXTS).map(([id, text]) => {
      const parsed = parseModelCatalogText(id, text, 'built-in');
      if (!parsed.ok) throw new BuiltInModelCatalogError(id, parsed.problem);
      return [id, parsed.value];
    }),
  );
}

/**
 * A published catalog with each model it leaves unpriced given the built-in catalog's price for the
 * same model, when this build has one. A daemon holding a catalog published before prices existed — or
 * a rollback to one — would otherwise price nothing that this build already knows the price of. A
 * published price still wins; a machine's own file is never filled in (docs/model-catalog.md § Prices).
 */
function withBuiltInPrices(published: ModelCatalog, builtIn: ModelCatalog | undefined): ModelCatalog {
  if (builtIn === undefined) return published;
  const fill = (half: HarnessKind): Partial<Record<HarnessKind, CatalogHalf>> => {
    const listed = published[half];
    if (listed === undefined) return {};
    const models = listed.models.map(model => {
      if (model.price !== undefined) return model;
      const price = builtIn[half]?.models.find(candidate => candidate.id === model.id)?.price;
      return price === undefined ? model : { ...model, price };
    });
    return { [half]: { ...listed, models } };
  };
  return Object.assign({ ...published }, ...supportedKinds().map(fill));
}

/** The catalogs a machine reads: each id from the most owned source that has it (module doc). */
export function modelCatalogs(sources: {
  readonly builtIn: Readonly<Record<string, ModelCatalog>>;
  readonly published?: Readonly<Record<string, ModelCatalog>>;
  readonly files?: Readonly<Record<string, ModelCatalog>>;
}): Readonly<Record<string, ModelCatalog>> {
  const published = Object.fromEntries(
    Object.entries(sources.published ?? {}).map(([id, catalog]) => [
      id,
      withBuiltInPrices(catalog, sources.builtIn[id]),
    ]),
  );
  return { ...sources.builtIn, ...published, ...sources.files };
}

/** The plain value a catalog is written as: what `config/models/<id>.yaml` starts from. */
export function modelCatalogFileValue(catalog: ModelCatalog): ModelCatalogFile {
  const { id: _id, origin: _origin, ...file } = catalog;
  return file;
}

/**
 * Which catalog a login reads: a sign-in login its CLI's maker's, an environment login its preset's.
 * `undefined` for an environment login made by hand or from a preset that names none — its runtimes
 * offer what their profile's model set says, as before catalogs.
 */
export function loginModelCatalogId(
  credential: Pick<Credential, 'store' | 'preset'>,
  harness: HarnessKind,
  presets: readonly Pick<ProviderPreset, 'id' | 'catalog'>[],
): string | undefined {
  if (credential.store !== 'environment') return SIGN_IN_MODEL_CATALOGS[harness];
  if (credential.preset === undefined) return undefined;
  return presets.find(preset => preset.id === credential.preset)?.catalog;
}

/** What a machine knows about catalogs when it decides a runtime's models. */
export interface ModelCatalogSources {
  readonly discovery?: ModelDiscovery;
  readonly catalogs: Readonly<Record<string, ModelCatalog>>;
  readonly presets: readonly ProviderPreset[];
  /** What the last read of each local server found, by the `detect` kind a catalog names. */
  readonly local?: { readonly ollama?: LocalModels };
}

/**
 * The catalog a login's runtime of `harness` reads, and the variables its preset declares as the
 * person's to fill in (`./runtime.ts`: a catalog pin never replaces those). No catalog when the login
 * names none, or names one this machine does not have.
 */
export function loginModelCatalog(
  credential: Pick<Credential, 'store' | 'preset'>,
  harness: HarnessKind,
  sources: ModelCatalogSources,
): {
  readonly catalog?: ModelCatalog;
  readonly personOwned: ReadonlySet<string>;
  readonly local?: LocalModels;
} {
  const id = loginModelCatalogId(credential, harness, sources.presets);
  const catalog = id === undefined ? undefined : sources.catalogs[id];
  const preset =
    credential.store === 'environment' ? sources.presets.find(entry => entry.id === credential.preset) : undefined;
  const personOwned = new Set(Object.keys(preset?.halves[harness]?.env ?? {}));
  const local = catalog?.detect === undefined ? undefined : sources.local?.[catalog.detect];
  return { ...(catalog === undefined ? {} : { catalog }), personOwned, ...(local === undefined ? {} : { local }) };
}
