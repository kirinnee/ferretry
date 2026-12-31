/**
 * "What agents may control" AS THE FILE THAT HOLDS IT SAYS IT: `agentControl` in `limits.yaml` (docs/config-files.md;
 * Ferrets reads it fresh for every agent action). Runtimes holds no copy of the fact, so a `machine.settings` change that
 * moves it is refused; the Agents tab and `machine set agent-control` read and write that file through the kernel's config
 * routes instead, and Gate's rule for `limits.yaml` decides whether a widening waits for the owner. The file is edited as
 * TEXT so the owner's comments and key order stay. These two functions are the one reading and the one edit of it.
 */

import { DEFAULT_AGENT_CONTROL } from '@ferretry/core-ferrets/contract';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import type { AgentControl } from './wire/catalog.ts';

export const LIMITS_FILE = 'limits.yaml';
/** The plugin that declares `limits.yaml`, as the kernel's config-changed frame names it. */
export const LIMITS_PLUGIN = 'ferrets';

/** What every switch reads as when the file does not state it: Ferrets' own table, so the two can never part. */
const DEFAULTS: AgentControl = DEFAULT_AGENT_CONTROL;
const KINDS = Object.keys(DEFAULTS) as readonly (keyof AgentControl)[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The switches a file STATES; `null` when it does not parse or states something that is not a switch. Pure. */
function statedOf(text: string): Partial<AgentControl> | null {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const { value } = read.read;
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) return null;
  const said = value.agentControl;
  if (said === undefined || said === null) return {};
  if (!isRecord(said)) return null;
  const stated: Partial<AgentControl> = {};
  for (const [key, on] of Object.entries(said)) {
    if (!KINDS.includes(key as keyof AgentControl) || typeof on !== 'boolean') return null;
    stated[key as keyof AgentControl] = on;
  }
  return stated;
}

/** The switches in effect: the defaults with what the file states over them; `null` when the file cannot be read. */
export function agentControlOf(text: string): AgentControl | null {
  const stated = statedOf(text);
  return stated === null ? null : { ...DEFAULTS, ...stated };
}

/**
 * The file with ONLY `agentControl` set so the switches read as `next`, or `null` when it cannot be edited. A switch
 * is written where the file already stated it or where it differs from the default; none left, the key is removed.
 */
export function withAgentControl(text: string, next: AgentControl): string | null {
  const stated = statedOf(text);
  if (stated === null) return null;
  const keep = KINDS.filter(kind => kind in stated || next[kind] !== DEFAULTS[kind]);
  try {
    return setConfigKey(
      text,
      'agentControl',
      keep.length === 0 ? undefined : Object.fromEntries(keep.map(kind => [kind, next[kind]])),
    );
  } catch {
    return null;
  }
}

/** Whether two readings say the same about every switch. */
export const sameAgentControl = (left: AgentControl | null, right: AgentControl | null): boolean =>
  left !== null && right !== null && KINDS.every(kind => left[kind] === right[kind]);

/**
 * The route that saves ONE switch (Ferrets owns it: `PATCH /v1/ferrets/agent-control`), and its answer. The Agents tab and
 * `machine set agent-control` send only the switches the person changed and never a text, so a change that waits in the
 * same file is neither put into effect nor discarded by it (docs/config-files.md, rule 3).
 */
export const AGENT_CONTROL_ROUTE = 'PATCH /v1/ferrets/agent-control' as const;
export { type AgentControlSaveAnswer, AgentControlSaveAnswerSchema } from '@ferretry/core-ferrets/contract';
