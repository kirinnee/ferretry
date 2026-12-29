import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { AcpOptionNames } from '@ferretry/plugin-acp/contract';

/**
 * The Gemini rows of `agy models` as antigravity.google/docs/cli/headless documents them (read 2026-11-28). Each slug there
 * ends in its effort (`gemini-3.8-flash-high`), so a model here is the slug without it and `variants` are the efforts the
 * docs list for it. The Claude and GPT groups the CLI also offers are NOT listed: the docs name no slug for them. A live
 * `agy models` read needs the owner's sign-in, so it is a follow-up (README: Known gaps).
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
] as const satisfies HarnessRuntimeModels['choices'];

/** The models a machine sign-in runtime offers: the same list whatever the (absent) login. */
export function antigravityModels(): HarnessRuntimeModels {
  // Google names no recommended or default model for the CLI (the headless docs only show an example), so nothing is pinned: a start
  // with no model starts on the tool's own default, and the page says so.
  return { choices: DOCUMENTED.map(model => ({ ...model })), ownDefault: true };
}

/**
 * The `--model` slug of a choice at an effort. A model with efforts takes the asked one when it offers it, else `medium`
 * (else its first); a full slug the person typed, or a model the table does not know, passes through unchanged.
 */
export function modelSlug(model: string, effort: string | undefined): string {
  const row = DOCUMENTED.find(entry => entry.id === model);
  if (row === undefined || !('variants' in row)) return model;
  const variants: readonly string[] = row.variants;
  const chosen =
    effort !== undefined && variants.includes(effort) ? effort : variants.includes('medium') ? 'medium' : variants[0];
  return `${model}-${chosen}`;
}

/** What an ACP launch sets on the agy session: its `model` option and, when the row has efforts, its `thought_level` option. */
export interface AntigravityChoice {
  readonly model: string;
  readonly thought_level?: string;
}

/**
 * The options of a choice at an effort, for the ACP route (agy's `session/set_config_option` takes the model and its effort
 * separately). It is {@link modelSlug} taken apart: the effort is the slug's last part when the row has efforts. A name the table
 * does not know passes through unchanged as the model.
 */
export function modelChoice(model: string, effort: string | undefined): AntigravityChoice {
  const slug = modelSlug(model, effort);
  const row = DOCUMENTED.find(entry => 'variants' in entry && slug.startsWith(`${entry.id}-`));
  if (row === undefined) return { model };
  return { model: row.id, thought_level: slug.slice(row.id.length + 1) };
}

/**
 * How agy's own options read as a request and as an answer. A model it REPORTS is read in its family words: agy may name the
 * model with its effort on the end (`gemini-3.1-pro-high` for `gemini-3.1-pro`), and that is the same model, so a change is never
 * called "kept" or "taken" for a difference of suffix alone.
 */
export const antigravityOptionNames: AcpOptionNames = {
  to: ({ model, effort }) =>
    model === undefined ? (effort === undefined ? undefined : { thought_level: effort }) : modelChoice(model, effort),
  from: confirmed => ({
    ...(confirmed.model === undefined ? {} : { model: modelChoice(confirmed.model, undefined).model }),
    ...(confirmed.thought_level === undefined ? {} : { effort: confirmed.thought_level }),
  }),
};
