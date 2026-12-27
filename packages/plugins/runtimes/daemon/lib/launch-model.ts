/**
 * WHICH MODELS CLAUDE CODE ASKS FOR ON ANOTHER COMPANY'S KEY. Told nothing, it asks DeepSeek, GLM, MiniMax or OpenRouter for a
 * Claude model. So every launch on such a key carries the names the runtime was published with (its manifest row): its own
 * model, and the ones Claude Code uses by itself for small jobs and helpers (`/model opus|sonnet|haiku`, subagents).
 *
 * They are VARIABLES of the launch, never part of the ferret's record, so a start, a helper, a copy, a resume and a restart
 * all get them, a ferret made before this too, and nobody seems to have picked a model. What names a model more closely still
 * wins: the ferret's own (`--model`), and a profile's or a project's settings variables.
 *
 * RESUMING keeps the model the conversation is on: a person may have switched it (`/model`), and Claude Code goes back to it by
 * itself, but not past a variable. So the variable names the switched model then ({@link resumedModel}); a model the company does
 * not list (the Claude name an older ferret asked for) never comes back.
 *
 * A sign-in, a key of Claude's own maker, and Claude on a cloud (Bedrock, Vertex, Foundry) is left alone: only a login that sends
 * Claude Code to another address (`ANTHROPIC_BASE_URL`) needs this.
 *
 * Pure.
 */
import { type HarnessKind, signInCatalogOf } from './harness-kind.ts';
import { loginModelCatalog, type ModelCatalogSources } from './models/catalog.ts';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { FleetManifestAccount } from './manifest.ts';
import { CLAUDE_OWN_CATALOGS, CLAUDE_TIER_VARIABLES, FABLE_VARIABLE } from './models/schema.ts';

/** The variable that names Claude Code's model when no flag does. */
export const CLAUDE_MODEL = 'ANTHROPIC_MODEL';
const ADDRESS = 'ANTHROPIC_BASE_URL';
/** A `[1m]`-style selector, which a company leaves out of the model it reports. */
const SELECTOR = /\[[^\]]*\]$/u;
const bare = (id: string): string => id.replace(SELECTOR, '');
const TIERS: readonly string[] = [...Object.values(CLAUDE_TIER_VARIABLES), FABLE_VARIABLE];

/**
 * The preset of a key that sends Claude Code to another address, from what Logins says of it (names only, and also while its file
 * is held or damaged). `undefined` for a sign-in, a one-year token, a cloud, Claude's own key where it always goes, and a login made
 * without a preset, which has no catalog to take a model from.
 */
export const presetElsewhere = (login: Pick<LoginView, 'store' | 'environment'>): string | undefined =>
  login.store === 'environment' && login.environment?.variables.some(variable => variable.name === ADDRESS)
    ? login.environment.preset?.id
    : undefined;

/** Whether a preset reads another company's catalog: then its runtime's row holds the names {@link launchModelEnvironment} hands on. */
export function readsAnotherCatalog(preset: string, kind: HarnessKind, sources: ModelCatalogSources): boolean {
  const { catalog } = loginModelCatalog({ store: 'environment', preset }, kind, sources);
  return catalog !== undefined && catalog.id !== signInCatalogOf(kind);
}

/** The model variables a Claude launch of this runtime carries; `undefined` when it needs none. */
export function launchModelEnvironment(
  account: Pick<FleetManifestAccount, 'kind' | 'defaultModel' | 'launchEnv' | 'secretEnv' | 'modelCatalog' | 'models'>,
): Readonly<Record<string, string>> | undefined {
  const { kind, defaultModel, modelCatalog, models, launchEnv = {}, secretEnv } = account;
  // The address variable is Claude Code's alone, so another tool's runtime never gets here past it.
  // A value kept in the secret store counts by its name alone; it is never read or passed on here.
  if (
    !(launchEnv[ADDRESS] || ADDRESS in secretEnv) ||
    modelCatalog === undefined ||
    modelCatalog.id === signInCatalogOf(kind)
  )
    return undefined;
  // A model the owner wrote on the login or in the profile wins over the runtime's default.
  const model = CLAUDE_MODEL in secretEnv ? null : launchEnv[CLAUDE_MODEL] || defaultModel;
  const serves = (id: string): boolean =>
    modelCatalog.customIds ||
    models.length === 0 ||
    models.some(listed => listed.available && bare(listed.id) === bare(id));
  // A runtime may serve fewer models than its company has: a slot that names another one names the runtime's default instead
  // (never the owner's main model: that one need not be on the list).
  // A row an older version published has the `opus` slot and no `fable` one: it gets the model of `opus` at once, never a person's own.
  const opus = launchEnv[CLAUDE_TIER_VARIABLES.opus];
  const fabled =
    FABLE_VARIABLE in launchEnv || FABLE_VARIABLE in secretEnv || !opus || CLAUDE_OWN_CATALOGS.has(modelCatalog.id)
      ? launchEnv
      : { ...launchEnv, [FABLE_VARIABLE]: opus };
  const slots = Object.entries(fabled).flatMap(([name, value]) => {
    if (!TIERS.includes(name) || value === '') return [];
    // A `fable` that is not the opus model was written by a person or a list: it is kept to the letter, whatever the runtime serves.
    if (name === FABLE_VARIABLE && value !== opus) return [[name, value] as const];
    const named = serves(value) ? value : defaultModel;
    return named === null ? [] : [[name, named] as const];
  });
  return { ...(model === null ? {} : { [CLAUDE_MODEL]: model }), ...Object.fromEntries(slots) };
}

/** What says that Claude Code runs on a cloud, whose model names may be the owner's own deployments; empty or off says nothing. */
const ON_A_CLOUD = /^CLAUDE_CODE_USE_/u;
const OFF: ReadonlySet<string> = new Set(['', '0', 'false', 'no', 'off']);

/**
 * The model a NEW ferret on a sign-in, or on a key of Claude's own maker, starts on when nobody names one: the runtime's default,
 * exactly as the picker shows it, so what is shown is what runs (left alone, Claude Code reads `opus` as the version IT knows).
 * `undefined` where {@link launchModelEnvironment} names the models already, on a cloud, and with no list.
 */
export function launchStartModel(
  account: Pick<FleetManifestAccount, 'kind' | 'defaultModel' | 'launchEnv' | 'secretEnv' | 'modelCatalog'>,
): string | undefined {
  const { kind, defaultModel, modelCatalog, launchEnv = {}, secretEnv } = account;
  if (modelCatalog === undefined || modelCatalog.id !== signInCatalogOf(kind) || CLAUDE_MODEL in secretEnv)
    return undefined;
  const on = Object.keys(launchEnv).filter(name => !OFF.has((launchEnv[name] ?? '').toLowerCase()));
  if ([...on, ...Object.keys(secretEnv)].some(name => ON_A_CLOUD.test(name))) return undefined;
  return defaultModel ?? undefined;
}

/** OpenRouter's "newest of a family" (`~anthropic/claude-opus-latest`), which reports the model it stands for. */
const NEWEST = /^~(.+-)latest$/u;

/**
 * The model of `listed` a conversation that last reported `reported` was on, spelled as the list has it, or `undefined` when the
 * list has none like it.
 */
export function resumedModel(reported: string, listed: readonly string[]): string | undefined {
  return (
    listed.find(id => id === reported) ??
    listed.find(id => bare(id) === bare(reported)) ??
    listed.find(id => {
      const family = NEWEST.exec(bare(id))?.[1];
      return family !== undefined && reported.startsWith(family);
    })
  );
}
