import { secretReference } from '@ferretry/core-vault/contract';
import {
  COPILOT_HALF_NAMES,
  COPILOT_PROVIDER_ENV,
  copilotEnvIssues,
  copilotVariableIssue,
} from '../../../contract/copilot-provider.ts';

/**
 * GITHUB COPILOT ON THE OWNER'S OWN PROVIDER (docs/provider-presets.md § GitHub Copilot on your own provider).
 *
 * Copilot CLI's bring-your-own-provider reads `COPILOT_PROVIDER_TYPE` (`openai`, `azure` or `anthropic`),
 * `COPILOT_PROVIDER_BASE_URL`, `COPILOT_PROVIDER_API_KEY` and `COPILOT_MODEL` from its environment (GitHub's "Using your own LLM
 * models in GitHub Copilot CLI"). A login keeps them in its `copilot:` half, beside `claude:` and `codex:`: the type, address and
 * model as plain values and the key ONLY as a `${secret:NAME}` reference, so the value is put in that one child's environment at
 * launch and nowhere else (use, never read).
 *
 * This file holds the rules a login's half and a preset's half share, so the two say them once and in the same words. Pure.
 */

/** The tool key the half drives: the registered harness. */
export const COPILOT_TOOL = 'copilot';

/** What a person reads for the tool. */
export const COPILOT_NAME = 'GitHub Copilot';

/** The variable that names the provider's address: a half that sets none cannot run. */
const COPILOT_BASE_URL = COPILOT_PROVIDER_ENV.baseUrl;

/** Whether `name` is one a `copilot:` half may set: one of the four on the allowlist. */
export const isCopilotName = (name: string): boolean => COPILOT_HALF_NAMES.includes(name);

/** The sentences a login's half breaks: the shared rules (`contract/copilot-provider.ts`), and an address it must set. */
export function copilotHalfIssues(env: Readonly<Record<string, string>>): readonly string[] {
  return [
    ...copilotEnvIssues(env),
    ...(COPILOT_BASE_URL in env ? [] : [`the "copilot:" half must set ${COPILOT_BASE_URL}`]),
  ];
}

/** The same rules for a preset's half: a plain `value` is judged as a login's would be, a `secretName` as the reference it becomes. */
export function copilotPresetIssues(
  env: Readonly<Record<string, { readonly value?: string | undefined; readonly secretName?: string | undefined }>>,
): readonly string[] {
  const issues = Object.entries(env).flatMap(([name, variable]) => {
    const written =
      variable.secretName === undefined
        ? variable.value === ''
          ? undefined
          : variable.value
        : secretReference(variable.secretName);
    return copilotVariableIssue(name, written) ?? [];
  });
  return [...issues, ...(COPILOT_BASE_URL in env ? [] : [`the "copilot:" half must set ${COPILOT_BASE_URL}`])];
}
