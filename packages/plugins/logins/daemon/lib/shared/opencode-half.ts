import { OPENCODE_HALF_KEY, opencodeEnvIssues, opencodeVariableIssue } from '../../../contract/opencode-provider.ts';
import { presetEnvIssues } from './copilot-half.ts';

/**
 * OPENCODE ON THE OWNER'S OWN PROVIDER (docs/provider-presets.md § OpenCode on your own provider).
 *
 * OpenCode reads a provider's key from the environment variable models.dev lists for that provider (`ZHIPU_API_KEY` for Z.ai's
 * providers) and enables the provider by itself when it is set, so no OpenCode configuration file names the key. A login keeps
 * those variables in its `opencode:` half, beside `claude:` / `codex:` / `copilot:`: the key ONLY as a `${secret:NAME}`
 * reference, so the value is put in that one child's environment at launch and nowhere else (use, never read).
 *
 * The rule itself is `contract/opencode-provider.ts`, which reuses the key rule the `copilot:` half keeps; this file only adds
 * what a login or a preset needs on top of it. Pure.
 */

/** The tool key the half drives: the registered harness. */
export const OPENCODE_TOOL = OPENCODE_HALF_KEY;

/** What a person reads for the tool. */
export const OPENCODE_NAME = 'OpenCode';

/** The sentences a login's half breaks: the shared rule, and a half that sets nothing. */
export function opencodeHalfIssues(env: Readonly<Record<string, string>>): readonly string[] {
  if (Object.keys(env).length === 0) return ['the "opencode:" half must set at least one provider variable'];
  return opencodeEnvIssues(env);
}

/** The same rules for a preset's half: a plain `value` is judged as a login's would be, a `secretName` as the reference it becomes. */
export function opencodePresetIssues(
  env: Readonly<Record<string, { readonly value?: string | undefined; readonly secretName?: string | undefined }>>,
): readonly string[] {
  if (Object.keys(env).length === 0) return ['the "opencode:" half must set at least one provider variable'];
  return presetEnvIssues(env, opencodeVariableIssue);
}
