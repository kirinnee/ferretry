/**
 * Which tool kinds ask the person first, and how an ask is spelled for the runner (`session/request_permission`). The runner
 * answers by the setting of now (`allow-once` picks the one-time allow; `ask` shows the person), so the agent asks for every
 * kind that can change something, and for a tool that says of itself it asks, and leaves reading and searching alone.
 */
import { readMeta, RuleMetaSchema, type ToolKind, type ToolSpec } from '../../contract/index.ts';

const ASKS: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'delete', 'move', 'execute', 'fetch']);

export function needsAsk(tool: Pick<ToolSpec, 'kind' | 'asks'>): boolean {
  return tool.asks === true || ASKS.has(tool.kind);
}

const ALLOW_ONCE = 'allow_once';
const REJECT_ONCE = 'reject_once';

/** One-time options only: this agent never asks for "always", so a runner cannot be tricked into remembering one. */
export const PERMISSION_OPTIONS = [
  { optionId: ALLOW_ONCE, name: 'Allow once', kind: 'allow_once' },
  { optionId: REJECT_ONCE, name: 'Reject', kind: 'reject_once' },
] as const;

/** True only for an explicit selection of the allow option. Everything else (reject, cancelled, anything odd) is a no. */
export function allowed(result: unknown): boolean {
  const outcome = (result as { outcome?: { outcome?: unknown; optionId?: unknown } } | null | undefined)?.outcome;
  return outcome?.outcome === 'selected' && outcome.optionId === ALLOW_ONCE;
}

/** The sentence of the rule that refused a call; `undefined`: a person did, or nobody said why. */
export const refusedByRule = (result: unknown): string | undefined =>
  readMeta((result as { readonly _meta?: unknown } | null | undefined)?._meta, RuleMetaSchema)?.rule;

/** The longest title a request is asked with: a longer one counts as cut, and a request that is cut can only be denied. */
const MAX_TITLE = 120;

/** A short line for a tool row: the tool and the most telling thing about its input (a command, a path), bounded. */
export function titleOf(name: string, input: unknown): string {
  const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of ['description', 'command', 'path', 'filePath', 'file_path', 'pattern', 'url']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      const line = value.trim().split('\n')[0] as string;
      const title = `${name}: ${line}`;
      return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 3)}...` : title;
    }
  }
  return name;
}
