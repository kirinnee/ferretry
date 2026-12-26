import { z } from 'zod';
import { type AcpConfig, type AcpModels, MAX_AGENT_MODELS, MAX_AGENT_WORD } from '../../contract/index.ts';

/**
 * What an ACP agent says about its models, and what it says is current after a `session/set_config_option`. The agent is
 * untrusted: every word is cleaned (no control characters, one line, bounded) and the list is bounded in count, so a
 * hostile agent cannot grow memory or put a line break into a sentence a person reads.
 */

const CONTROL = /\p{Cc}|\p{Cf}/gu;

/** One line, no control or format characters, trimmed, at most {@link MAX_AGENT_WORD} characters; empty becomes `undefined`. */
export function cleanWord(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(CONTROL, ' ').replace(/\s+/gu, ' ').trim().slice(0, MAX_AGENT_WORD).trim();
  return cleaned === '' ? undefined : cleaned;
}

const ModelsSchema = z.looseObject({
  currentModelId: z.unknown().optional(),
  availableModels: z.array(z.unknown()).optional(),
});

/** The `models` an agent answered `session/new` or `session/load` with, or nothing when it said none. */
export function agentModelsOf(result: unknown): AcpModels | undefined {
  if (typeof result !== 'object' || result === null || !('models' in result)) return undefined;
  const parsed = ModelsSchema.safeParse(result.models);
  if (!parsed.success) return undefined;
  const available: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const entry of (parsed.data.availableModels ?? []).slice(0, MAX_AGENT_MODELS)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const id = cleanWord('modelId' in entry ? entry.modelId : undefined);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    available.push({ id, name: cleanWord('name' in entry ? entry.name : undefined) ?? id });
  }
  const current = cleanWord(parsed.data.currentModelId);
  if (current === undefined && available.length === 0) return undefined;
  return { ...(current === undefined ? {} : { current }), available };
}

/**
 * What the agent reports as current for `names` after one `session/set_config_option`: its `configOptions` list, each with an
 * `id` and a `currentValue`. An option the answer does not carry is NOT in the result, so a caller can tell "confirmed" from
 * "answered OK and said nothing".
 */
export function confirmedOf(result: unknown, names: readonly (keyof AcpConfig)[]): AcpConfig {
  if (typeof result !== 'object' || result === null || !('configOptions' in result)) return {};
  const options: unknown = result.configOptions;
  if (!Array.isArray(options)) return {};
  const confirmed: Record<string, string> = {};
  for (const option of options.slice(0, 64)) {
    if (typeof option !== 'object' || option === null) continue;
    const id = 'id' in option ? option.id : undefined;
    if (typeof id !== 'string' || !(names as readonly string[]).includes(id)) continue;
    const value = cleanWord('currentValue' in option ? option.currentValue : undefined);
    if (value !== undefined) confirmed[id] = value;
  }
  return confirmed as AcpConfig;
}

/**
 * The model list after the agent answered a model change: its own report where it gave one. A change it took but did not report
 * leaves NO current model (nothing is known any more, so the record counts), never the one it ran before.
 */
export function withCurrent(models: AgentModels, reported: string | undefined): AgentModels {
  if (reported !== undefined) return { ...models, current: reported };
  const { current: _dropped, ...rest } = models;
  return rest;
}
