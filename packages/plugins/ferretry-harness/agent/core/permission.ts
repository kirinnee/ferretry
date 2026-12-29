/**
 * Which tool kinds ask the person first, and how an ask is spelled for the runner (`session/request_permission`). The runner
 * answers by its own launch mode (`allow-once` picks the one-time allow; `ask` shows the person), so the agent asks for every
 * kind that can change something and leaves reading and searching alone.
 */
import { readMeta, RuleMetaSchema, type ToolKind } from '../../contract/index.ts';

const ASKS: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'delete', 'move', 'execute', 'fetch']);

export function needsAsk(kind: ToolKind): boolean {
  return ASKS.has(kind);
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

/** A short line for a tool row: the tool and the most telling thing about its input (a command, a path), bounded. */
export function titleOf(name: string, input: unknown): string {
  const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of ['description', 'command', 'path', 'filePath', 'file_path', 'pattern', 'url']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      const line = value.trim().split('\n')[0] as string;
      return `${name}: ${line.length > 120 ? `${line.slice(0, 117)}...` : line}`;
    }
  }
  return name;
}

/** The longest title a question may carry and still be allowed: the card cuts a longer one, and what is cut can only be denied. */
const ASK_TITLE_MAX = 120;

/**
 * The title of a QUESTION: the tool row's own while the card can hold it whole, else the tool's bare name, never a cut one. The card's body
 * holds the whole input either way. `goes-on.sit.test.ts` holds this length against the real card.
 */
export function askTitleOf(name: string, input: unknown): string {
  const title = titleOf(name, input);
  return title.length <= ASK_TITLE_MAX ? title : name;
}
