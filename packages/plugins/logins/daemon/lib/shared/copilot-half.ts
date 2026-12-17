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

/** The provider types Copilot CLI accepts for `COPILOT_PROVIDER_TYPE`. */
const COPILOT_PROVIDER_TYPES = ['openai', 'azure', 'anthropic'] as const;

/** The variable that names the provider's address: a half that sets none cannot run. */
const COPILOT_BASE_URL = 'COPILOT_PROVIDER_BASE_URL';

/** The variable that names the provider type. */
export const COPILOT_TYPE = 'COPILOT_PROVIDER_TYPE';

/** Whether `name` is one a `copilot:` half may set: every variable of the half is GitHub Copilot's own. */
export const isCopilotName = (name: string): boolean => name.startsWith('COPILOT_');

/** The sentences a half breaks, for the variables it sets (`type` is the plain value of the type variable, when it has one). */
export function copilotHalfIssues(names: readonly string[], type: string | undefined): readonly string[] {
  const issues: string[] = [];
  for (const name of names) {
    if (!isCopilotName(name)) {
      issues.push(
        `the "copilot:" half sets GitHub Copilot variables only (COPILOT_…); ${name} belongs in another half`,
      );
    }
  }
  if (!names.includes(COPILOT_BASE_URL)) issues.push(`the "copilot:" half must set ${COPILOT_BASE_URL}`);
  if (type !== undefined && !(COPILOT_PROVIDER_TYPES as readonly string[]).includes(type)) {
    issues.push(
      `${COPILOT_TYPE} in "copilot:" is "${type}"; ${COPILOT_NAME} takes ${COPILOT_PROVIDER_TYPES.slice(0, -1).join(', ')} or ${COPILOT_PROVIDER_TYPES.at(-1)}`,
    );
  }
  return issues;
}
