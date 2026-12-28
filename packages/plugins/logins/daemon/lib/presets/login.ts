/**
 * A login made from a provider preset (docs/provider-presets.md): what the preset fills in, what the
 * person must still give, and the login file that results.
 *
 * The preset decides what a person cannot get wrong — which variables there are, which are secrets,
 * the Codex model provider — and the person decides the rest: the values, the secret NAMES, the cloud
 * credential reference. A secret is never a value here: a secret variable must be a `${secret:NAME}`
 * reference, and the value went into the store through `POST /v1/secrets` before this ever ran.
 *
 * A preset with a `claude:` and a `codex:` half makes ONE login with both halves (`../account/halves.ts`),
 * so one secret drives either CLI. The person's variables arrive as ONE flat set — a half's variable
 * names never clash with the other's — and are put back into the half the preset declares each in.
 *
 * Pure.
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { parseCloudCredential } from '../shared/environment.ts';
import type { Credential } from '../shared/credential.ts';
import { type HarnessKind, harnessKey, supportedKinds } from '../shared/harness.ts';
import { harnessName } from '../../../contract/harness-words.ts';
import { COPILOT_NAME } from '../shared/copilot-half.ts';
import { OPENCODE_NAME } from '../shared/opencode-half.ts';
import { copilotEnvIssues } from '../../../contract/copilot-provider.ts';
import { opencodeEnvIssues, standsAtPresetAddress } from '../../../contract/opencode-provider.ts';
import { type AddressedHalf, restingHalves } from '../../../contract/resting-halves.ts';
import { type PresetVariable, type ProviderPreset, presetHarnesses } from './schema.ts';

/** What a person sends to add a login from a preset. */
export interface PresetLoginInput {
  /** Every variable, of every half the login gets, by name. */
  readonly env: Readonly<Record<string, string>>;
  readonly cloudCredential?: string;
  readonly label?: string;
  /**
   * The CLI listed first — what a runtime on the login runs when nothing else says. Left out, the
   * preset's first usable half (Claude Code before Codex).
   */
  readonly harness?: HarnessKind;
  /**
   * The halves the login has, for a login that drives fewer CLIs than its preset offers (an existing
   * one-CLI login whose preset grew a half). Left out, every half the preset offers.
   */
  readonly halves?: readonly HarnessKind[];
  /**
   * GitHub Copilot on the owner's own provider, for a preset with a `copilot:` half. Left out: with the other halves when `halves` is
   * left out too, else not at all. `with`: beside the halves asked for. `only`: no CLI half at all, Copilot alone.
   */
  readonly copilot?: 'with' | 'only';
  /**
   * OpenCode on the owner's own provider, for a preset with an `opencode:` half. Left out: with the other halves when `halves` is
   * left out too (and Copilot was not asked for alone), else not at all. `with`: beside the halves asked for. OpenCode is never
   * alone: a login for it keeps a CLI half too.
   */
  readonly opencode?: 'with';
}

/** Whether the login gets the preset's copilot half: it has one, is offered, and the input did not leave it out. */
const wantsCopilot = (preset: ProviderPreset, input: Pick<PresetLoginInput, 'halves' | 'copilot'>): boolean =>
  preset.copilot !== undefined &&
  preset.unavailable === undefined &&
  (input.copilot !== undefined || input.halves === undefined);

/**
 * Whether the addresses the person gave stand at another origin than the preset's own: the ONE question of the contract
 * (`standsAtPresetAddress`), asked of the login's by-name variables. OpenCode's half carries no address (it always talks to the maker's
 * default), so a login gets the preset's opencode half only at the preset's own address.
 */
const atAnotherAddress = (preset: ProviderPreset, input: Pick<PresetLoginInput, 'env'>): boolean =>
  !standsAtPresetAddress({ preset: preset.id, env: input.env });

/** Whether the login gets the preset's opencode half: it has one, is offered, the input did not leave it out, and the address is the preset's own. */
const wantsOpencode = (
  preset: ProviderPreset,
  input: Pick<PresetLoginInput, 'halves' | 'copilot' | 'opencode' | 'env'>,
): boolean =>
  preset.opencode !== undefined &&
  preset.unavailable === undefined &&
  !atAnotherAddress(preset, input) &&
  (input.opencode !== undefined || (input.halves === undefined && input.copilot === undefined));

/**
 * What a tool half (copilot, opencode) sets: each variable as the person gave it, else the preset's plain value, else — for the key — the
 * reference the person gave for the provider's other variable that spends the same secret (one provider, one key). `missing` is the
 * variable the person still has to fill in.
 */
function toolHalfEnv(
  preset: ProviderPreset,
  tool: 'copilot' | 'opencode',
  given: Readonly<Record<string, string>>,
  /** The CLI halves this login is made with: the sibling key is looked for in THESE, never in a half the person left out. */
  selected: readonly HarnessKind[],
): { readonly env: Record<string, string>; readonly missing?: string; readonly raw?: string } {
  const half = preset[tool]?.env ?? {};
  const pool = selected.length > 0 ? selected : (Object.keys(preset.halves) as HarnessKind[]);
  const spenders = pool.flatMap(harness => Object.entries(preset.halves[harness]?.env ?? {}));
  const env: Record<string, string> = {};
  for (const [name, variable] of Object.entries(half)) {
    const own = given[name];
    if (own !== undefined && own.length > 0) {
      if (variable.secretName !== undefined && secretReferencesIn(own).length === 0) return { env, raw: name };
      env[name] = own;
      continue;
    }
    if (variable.secretName === undefined) {
      if (variable.value !== undefined && variable.value.length > 0) env[name] = variable.value;
      else if (variable.required) return { env, missing: name };
      continue;
    }
    // One provider, one key: the reference the person gave for ANY selected half's variable that spends the same secret. A
    // two-CLI preset may name that variable differently in each half; the one the person filled in is the one used.
    const siblings = spenders
      .filter(([, other]) => other.secretName === variable.secretName)
      .map(([sibling]) => sibling);
    const supplied = siblings.find(sibling => (given[sibling]?.length ?? 0) > 0);
    if (supplied !== undefined) env[name] = given[supplied] as string;
    else if (variable.required) return { env, missing: siblings[0] ?? name };
  }
  return { env };
}

/** The usable halves a login gets: the ones asked for, else every one the preset offers. */
const loginHalves = (preset: ProviderPreset, halves?: readonly HarnessKind[]): readonly HarnessKind[] =>
  presetHarnesses(preset).filter(harness => halves === undefined || halves.includes(harness));

/** The variables of the halves a login from the preset gets, the first half winning. */
function loginVariables(
  preset: ProviderPreset,
  halves?: readonly HarnessKind[],
): Readonly<Record<string, PresetVariable>> {
  const variables: Record<string, PresetVariable> = {};
  for (const harness of loginHalves(preset, halves).toReversed()) Object.assign(variables, preset.halves[harness]?.env);
  return variables;
}

/**
 * Why `input` cannot make a login from `preset`, in one sentence, or `undefined` when it can. Every
 * sentence names the variable to fix.
 */
export function presetLoginRefusal(preset: ProviderPreset, input: PresetLoginInput): string | undefined {
  if (preset.unavailable !== undefined) return `${preset.label} is not offered here: ${preset.unavailable}`;
  if (input.copilot !== undefined && !wantsCopilot(preset, input))
    return `${preset.label} does not drive ${COPILOT_NAME}`;
  if (input.opencode !== undefined && preset.opencode !== undefined && atAnotherAddress(preset, input))
    return `${OPENCODE_NAME} uses ${preset.label}'s own address, this login uses another one.`;
  if (input.opencode !== undefined && !wantsOpencode(preset, input))
    return `${preset.label} does not drive ${OPENCODE_NAME}`;
  const halves = loginHalves(preset, input.halves);
  const wanted = input.copilot === 'only' ? undefined : (input.harness ?? input.halves?.[0]);
  if (wanted !== undefined && !halves.includes(wanted)) {
    const reason = preset.halves[wanted]?.unavailable;
    return `${preset.label} does not drive ${harnessName(harnessKey(wanted))}${reason === undefined ? '' : `: ${reason}`}`;
  }
  for (const [name, variable] of Object.entries(loginVariables(preset, input.copilot === 'only' ? [] : input.halves))) {
    const value = input.env[name];
    const given = value !== undefined && (value.length > 0 || variable.allowEmpty);
    if (!given) {
      if (variable.required) return `${name} is needed for ${preset.label} — fill it in`;
      continue;
    }
    if (variable.secretName !== undefined && secretReferencesIn(value).length === 0) {
      return `${name} is a secret: store it in the secret store and write \${secret:NAME} here, never the value`;
    }
  }
  for (const tool of ['copilot', 'opencode'] as const) {
    if (!(tool === 'copilot' ? wantsCopilot(preset, input) : wantsOpencode(preset, input))) continue;
    const found = toolHalfEnv(preset, tool, input.env, input.copilot === 'only' ? [] : halves);
    if (found.raw !== undefined)
      return `${found.raw} is a secret: store it in the secret store and write \${secret:NAME} here, never the value`;
    if (found.missing !== undefined) return `${found.missing} is needed for ${preset.label} — fill it in`;
    // What the person typed is judged by the rule a login file is (the allowlist, plain selectors, an https or loopback address).
    const [broken] = (tool === 'copilot' ? copilotEnvIssues : opencodeEnvIssues)(found.env);
    if (broken !== undefined) return broken;
  }
  const reference = input.cloudCredential;
  if (preset.cloudCredential === undefined) {
    if (reference !== undefined) return `${preset.label} takes no cloud credential reference`;
    return undefined;
  }
  if (reference === undefined) {
    return `${preset.label} needs a cloud credential reference: ${preset.cloudCredential.kinds.join(' or ')}`;
  }
  const parsed = parseCloudCredential(reference);
  if (parsed === undefined || !preset.cloudCredential.kinds.includes(parsed.kind)) {
    return `${preset.label} takes a cloud credential reference of kind ${preset.cloudCredential.kinds.join(' or ')}`;
  }
  return undefined;
}

/** The variables the person gave that one half declares, an optional one left empty left out. */
const halfEnv = (
  declared: Readonly<Record<string, PresetVariable>>,
  given: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(given).filter(
      ([name, value]) => declared[name] !== undefined && (value.length > 0 || declared[name].allowEmpty),
    ),
  );

/**
 * The login a preset and a person's answers make. Call {@link presetLoginRefusal} first: this takes
 * the input as it is. An optional variable left empty is left out, so the login file holds only what
 * the person set; a variable the preset does not know is kept — shared by both halves of a two-CLI
 * login — because a provider grows variables.
 */
export function credentialFromPreset(preset: ProviderPreset, input: PresetLoginInput): Credential {
  const all = everyHalf(preset, input);
  const left = restingHalves(all);
  if (left.length === 0) return all;
  // Another address was typed for one tool: only the half it was typed for is made.
  const stays = (half: AddressedHalf): boolean => all[half] !== undefined && !left.includes(half);
  const halves = supportedKinds().filter(stays);
  const [first] = halves;
  const { harness: _harness, halves: _halves, copilot: _copilot, opencode: _opencode, ...rest } = input;
  return everyHalf(preset, {
    ...rest,
    ...(first === undefined
      ? {}
      : { halves, harness: input.harness !== undefined && halves.includes(input.harness) ? input.harness : first }),
    ...(stays('copilot') ? { copilot: first === undefined ? ('only' as const) : ('with' as const) } : {}),
  });
}

/** The halves of the preset that another typed address leaves out of a new login: see {@link credentialFromPreset}. */
export const halvesLeftOut = (preset: ProviderPreset, input: PresetLoginInput): readonly AddressedHalf[] =>
  restingHalves(everyHalf(preset, input));

/** Every half asked for, wherever it stands. */
function everyHalf(preset: ProviderPreset, input: PresetLoginInput): Credential {
  const harnesses = loginHalves(preset, input.copilot === 'only' ? [] : input.halves);
  // A Copilot-only login keeps none of the CLI halves' variables, so every one the preset declares is the person's to leave out.
  const declared = loginVariables(preset, input.copilot === 'only' ? undefined : input.halves);
  const copilot = wantsCopilot(preset, input)
    ? { env: toolHalfEnv(preset, 'copilot', input.env, harnesses).env }
    : undefined;
  const opencode = wantsOpencode(preset, input)
    ? { env: toolHalfEnv(preset, 'opencode', input.env, harnesses).env }
    : undefined;
  // A variable one of the tool halves declares is that half's, not a shared one.
  const toolNames = new Set([
    ...(copilot === undefined ? [] : Object.keys(preset.copilot?.env ?? {})),
    ...(opencode === undefined ? [] : Object.keys(preset.opencode?.env ?? {})),
  ]);
  const extra = Object.fromEntries(
    Object.entries(input.env).filter(
      ([name, value]) => declared[name] === undefined && value.length > 0 && !toolNames.has(name),
    ),
  );
  const harness = input.harness ?? harnesses[0] ?? preset.harness;
  const common = {
    harness,
    store: 'environment' as const,
    preset: preset.id,
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.cloudCredential === undefined ? {} : { cloudCredential: input.cloudCredential }),
  };
  if (harnesses.length === 0) {
    return {
      ...common,
      ...(Object.keys(extra).length === 0 ? {} : { env: extra }),
      ...(copilot === undefined ? {} : { copilot }),
    };
  }
  if (harnesses.length === 1 && copilot === undefined && opencode === undefined) {
    const env = { ...halfEnv(declared, input.env), ...extra };
    const provider = preset.halves[harness]?.codexProvider;
    return {
      ...common,
      ...(Object.keys(env).length === 0 ? {} : { env }),
      ...(provider === undefined ? {} : { codexProvider: provider }),
    };
  }
  const halves = Object.fromEntries(
    harnesses.map(name => {
      const half = preset.halves[name];
      const env = halfEnv(half?.env ?? {}, input.env);
      return [
        name,
        {
          ...(Object.keys(env).length === 0 ? {} : { env }),
          ...(half?.codexProvider === undefined ? {} : { codexProvider: half.codexProvider }),
        },
      ];
    }),
  );
  return {
    ...common,
    ...(Object.keys(extra).length === 0 ? {} : { env: extra }),
    ...halves,
    ...(copilot === undefined ? {} : { copilot }),
    ...(opencode === undefined ? {} : { opencode }),
  };
}
