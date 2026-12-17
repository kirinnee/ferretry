/**
 * OPENCODE ON THE OWNER'S OWN PROVIDER (docs/provider-presets.md § OpenCode on your own provider).
 *
 * OpenCode reads a provider's key from the environment variable models.dev lists for that provider (`ZHIPU_API_KEY` for Z.ai's
 * providers) and enables the provider by itself when it is set, so no OpenCode configuration file names the key. A login keeps
 * those variables in its `opencode:` half, beside `claude:` / `codex:` / `copilot:`: the key ONLY as a `${secret:NAME}`
 * reference, so the value is put in that one child's environment at launch and nowhere else (use, never read).
 *
 * This file holds the rules a login's half and a preset's half share, so the two say them once and in the same words. Pure.
 */

/** The tool key the half drives: the registered harness. */
export const OPENCODE_TOOL = 'opencode';

/** What a person reads for the tool. */
export const OPENCODE_NAME = 'OpenCode';

/**
 * Whether `name` is one of OpenCode's own selectors (its config, server, database or home). Ferretry sets or clears those for every
 * launch, so a login that set one could redirect where OpenCode reads its configuration or which server it attaches to.
 */
export const isOpencodeSelector = (name: string): boolean => name.startsWith('OPENCODE_');

/** The sentences a half breaks, for the variables it sets. */
export function opencodeHalfIssues(names: readonly string[]): readonly string[] {
  if (names.length === 0) return ['the "opencode:" half must set at least one provider variable'];
  return names
    .filter(isOpencodeSelector)
    .map(
      name =>
        `the "opencode:" half sets provider variables only; ${name} selects ${OPENCODE_NAME}’s own configuration and is set by Ferretry`,
    );
}
