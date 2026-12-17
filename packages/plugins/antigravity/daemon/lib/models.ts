import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';

/**
 * The model rows `agy acp` offers in its `session/new` answer (`configOptions`, measured on agy 1.5.24 with a Google AI Pro
 * account, 2026-12-17), plus the Gemini 3.x rows antigravity.google/docs/cli/headless documents. A model's `variants` are the
 * values of agy's separate `thought_level` option (`low`, `medium`, `high`, `xhigh`) that row takes. The list a session really
 * offers depends on the account, so a name outside this table is still passed through as typed (README: Known gaps).
 */
const DOCUMENTED = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', variants: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', variants: ['low', 'medium', 'high'] },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', variants: ['medium', 'high'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', variants: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', variants: ['medium', 'high'] },
  { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', variants: ['medium', 'high'] },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', variants: ['medium', 'high'] },
  { id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', variants: ['high'] },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', variants: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', variants: ['low', 'medium', 'high'] },
] as const satisfies HarnessRuntimeModels['choices'];

/** The model a session starts on when an account has chosen none (measured: `currentValue` of agy's `model` option). */
const DEFAULT_MODEL = 'gemini-4-neon';

/** The models a machine sign-in runtime offers: the same list whatever the (absent) login. */
export function antigravityModels(): HarnessRuntimeModels {
  return { choices: DOCUMENTED.map(model => ({ ...model })), default: DEFAULT_MODEL };
}

/** What a launch sets on the agy session: its `model` option and, when the row has efforts, its `thought_level` option. */
export interface AntigravityChoice {
  readonly model: string;
  readonly thought_level?: string;
}

/**
 * The options of a choice at an effort. A model with efforts takes the asked one when it offers it, else `medium` (else its
 * first); a model with none takes no `thought_level`. A full slug the person typed (`gemini-4-neon-high`) is split into its
 * model and its effort; a name the table does not know passes through unchanged as the model.
 */
export function modelChoice(model: string, effort: string | undefined): AntigravityChoice {
  const exact = DOCUMENTED.find(entry => entry.id === model);
  const typed =
    exact !== undefined
      ? undefined
      : DOCUMENTED.find(
          entry =>
            'variants' in entry &&
            (entry.variants as readonly string[]).some(variant => `${entry.id}-${variant}` === model),
        );
  const row = exact ?? typed;
  if (row === undefined || !('variants' in row)) return { model };
  const variants: readonly string[] = row.variants;
  const fromSlug = typed === undefined ? undefined : model.slice(typed.id.length + 1);
  const asked = effort ?? fromSlug;
  const chosen =
    asked !== undefined && variants.includes(asked)
      ? asked
      : variants.includes('medium')
        ? 'medium'
        : (variants[0] as string);
  return { model: row.id, thought_level: chosen };
}
