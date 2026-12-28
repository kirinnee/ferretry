/**
 * WHAT A FERRETRY-HARNESS LAUNCH NEEDS TO KNOW ABOUT A LOGIN (the built-in agent, `ferretry-free` / `ferretry-strict`).
 *
 * The built-in agent speaks to a model provider on one of three wires and never reads a login file: it is handed a
 * {@link ProviderPlan} — which wire, which variable holds the key, which variable (or literal address) holds the base URL —
 * and the VALUES reach its process through the Vault's child environment, as for every other tool. A plan therefore names
 * variables and carries no secret: the key variable's NAME, never what it holds.
 *
 * A login that cannot be planned is refused in ONE sentence that says what to do instead. Claude Pro/Max sign-ins are refused
 * by name (Anthropic's terms allow them in Claude Code only), and so is a ChatGPT plan (it is Codex's).
 *
 * Pure: the login file in, a plan or a sentence out.
 */
import { byRecordedHarness } from '@ferretry/core-ferrets/contract';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { ProviderPlan } from '../../../contract/provider-plan.ts';
import { withoutRestingHalves } from '../../../contract/resting-halves.ts';
import { templatePlaceholders } from '../shared/environment.ts';
import {
  type CredentialHalf,
  FERRETRY_HARNESS_KEYS,
  type HalvedCredential,
  credentialHalf,
  loginOwner,
} from '../shared/halves.ts';
import { supportedKindOfKey } from '../shared/harness.ts';

/** The two harness keys the built-in agent registers (PLAN §1.1). */
export const FERRETRY_KEYS: readonly string[] = FERRETRY_HARNESS_KEYS;

/** Whether `harness` is one of the built-in agent's keys. */
export const isFerretryKey = (harness: string): boolean => FERRETRY_KEYS.includes(harness);

/** The one sentence a Claude Pro/Max sign-in is refused with. */
export const ANTHROPIC_SUBSCRIPTION_SENTENCE =
  "Claude Pro and Max sign-ins only work in Claude Code (Anthropic's terms); pick an API key or another login.";

/** The one sentence a ChatGPT-plan sign-in is refused with. */
export const OPENAI_SUBSCRIPTION_SENTENCE =
  'ChatGPT plan sign-ins only work in Codex; pick an API key or another login.';

/** The fields of a login this module reads. */
export interface PlannableLogin extends HalvedCredential {
  readonly cloudCredential?: string | undefined;
}

/** Codex's own provider ids that carry a bearer key to a fixed address (the others need no key, or are a cloud's). */
const BUILT_IN_ADDRESS: Readonly<Record<string, string>> = { openai: 'https://api.openai.com/v1' };

/** What a `{VARIABLE}` placeholder may be filled with: a plain host name, as Codex's own launch requires. */
const HOST_LIKE = /^[A-Za-z0-9.-]+$/u;

const REFERENCE_ONLY = /^\$\{secret:[A-Za-z0-9_.-]+\}$/u;

/** Whether `value` is one `${secret:NAME}` reference and nothing else. */
const isReference = (value: string | undefined): value is string =>
  value !== undefined && REFERENCE_ONLY.test(value) && secretReferencesIn(value).length === 1;

const refuse = (login: string, why: string): Result<ProviderPlan, string> => err(`the login ${login} ${why}`);

/** A plain (not secret) value of a variable, or nothing: a reference is never copied into a plan. */
const plain = (half: CredentialHalf, name: string): string | undefined => {
  const value = half.env[name];
  return value === undefined || value.length === 0 || value.includes('${') ? undefined : value;
};

function claudePlan(login: string, half: CredentialHalf): Result<ProviderPlan, string> {
  const keyVar = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'].find(name => isReference(half.env[name]));
  if (keyVar === undefined)
    return refuse(login, 'holds no Anthropic-compatible API key variable, so the built-in agent cannot spend it');
  const model = plain(half, 'ANTHROPIC_MODEL');
  return ok({
    wire: 'anthropic-messages',
    keyVar,
    ...(half.env.ANTHROPIC_BASE_URL === undefined ? {} : { baseUrlVar: 'ANTHROPIC_BASE_URL' }),
    ...(model === undefined ? {} : { defaultModel: model }),
  });
}

function codexPlan(login: string, half: CredentialHalf): Result<ProviderPlan, string> {
  const provider = half.codexProvider;
  if (provider === undefined) return refuse(login, 'names no model provider, so the built-in agent cannot spend it');
  const keyVar = provider.keyVariable;
  if (keyVar === undefined || !isReference(half.env[keyVar]))
    return refuse(login, `sends no API key to its provider (${provider.id}), so the built-in agent cannot spend it`);
  if (Object.keys(provider.queryParams ?? {}).length > 0)
    return refuse(
      login,
      `adds query parameters to its provider address (${provider.id}), which the built-in agent does not send, so it cannot spend it`,
    );
  const template = provider.baseUrl ?? BUILT_IN_ADDRESS[provider.id];
  if (template === undefined)
    return refuse(
      login,
      `uses ${provider.id}, a provider Codex configures itself, with no address the built-in agent can reach`,
    );
  const missing = templatePlaceholders(template).filter(name => !HOST_LIKE.test(plain(half, name) ?? ''));
  if (missing.length > 0)
    return refuse(
      login,
      `needs ${missing.join(', ')} set to a plain host name before the built-in agent can reach its provider`,
    );
  const baseUrl = template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (_, name: string) => plain(half, name) ?? '');
  return ok({
    // Codex accepts only the Responses wire today (`CODEX_WIRE_API`), so a Codex provider is one.
    wire: 'openai-responses',
    keyVar,
    baseUrl,
    ...(provider.model === undefined ? {} : { defaultModel: provider.model }),
  });
}

/**
 * The plan the built-in agent is launched with for login `id`, or the one sentence that says why not.
 * A Claude half wins over a Codex half when a login has both: the Anthropic wire carries caching and thinking.
 */
export function planProvider(id: string, file: PlannableLogin): Result<ProviderPlan, string> {
  if (file.store !== 'environment')
    return err(
      byRecordedHarness(file.harness, {
        claude: () => ANTHROPIC_SUBSCRIPTION_SENTENCE,
        codex: () => OPENAI_SUBSCRIPTION_SENTENCE,
      }),
    );
  const owner = loginOwner(file);
  if (owner.kind === 'tool') return refuse(id, `is made for ${owner.tool} only, so the built-in agent cannot spend it`);
  if (owner.kind === 'ambiguous')
    return refuse(id, 'holds keys for two different tools, so the built-in agent cannot tell which to use');
  if (file.cloudCredential !== undefined)
    return refuse(
      id,
      'reaches its models through a cloud credential, not an API key, so the built-in agent cannot spend it',
    );
  // A half that rests gives the built-in agent nothing either: the one that was typed is planned.
  const started = withoutRestingHalves(file);
  const claude = credentialHalf(started, 'claude');
  if (claude !== undefined) return claudePlan(id, claude);
  const codex = credentialHalf(started, 'codex');
  return codex === undefined ? refuse(id, 'has nothing the built-in agent can spend') : codexPlan(id, codex);
}

/** The login file of a stored word a plugin key names: a file's `harness` is a plugin key (`claude-code`, `codex`). */
export function plannable(
  file: Omit<PlannableLogin, 'harness'> & { readonly harness: string },
): PlannableLogin | undefined {
  const kind = supportedKindOfKey(file.harness);
  return kind === undefined ? undefined : { ...file, harness: kind };
}

/** Why the built-in agent cannot start on this login, in one sentence, or `undefined` when it can. */
export function ferretryLaunchRefusal(
  id: string,
  file: (Omit<PlannableLogin, 'harness'> & { readonly harness: string }) | undefined,
): string | undefined {
  if (file === undefined) return 'Choose an API-key or endpoint login for the built-in agent';
  const login = plannable(file);
  if (login === undefined) return `Login ${id} cannot be spent by the built-in agent`;
  const planned = planProvider(id, login);
  return planned.ok ? undefined : planned.error;
}

/** The built-in agent's harness keys a login is offered to: both when it can be planned, none when it cannot. */
export function ferretryHarnessKeys(file: PlannableLogin): readonly string[] {
  return planProvider('', file).ok ? FERRETRY_KEYS : [];
}
