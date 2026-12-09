import { createHash } from 'node:crypto';
import { MAX_TOOL_NAME } from './limits.ts';

const UNSAFE = /[^A-Za-z0-9_-]/gu;
const sanitise = (text: string): string => text.replace(UNSAFE, '_');
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/**
 * The name the model sees: `<server>__<tool>`, restricted to the characters every provider accepts and at most 64 long.
 * A name that does not fit keeps its head and gains a hash of the ORIGINAL pair, and a name already taken gains a counter,
 * so two different tools can never share one model-facing name. The model-facing name is only ever looked up in a table
 * built from these results, never parsed back into a server and a tool.
 */
export function qualifiedName(server: string, tool: string, taken: ReadonlySet<string>): string {
  const plain = `${sanitise(server)}__${sanitise(tool)}`;
  const base =
    plain.length <= MAX_TOOL_NAME ? plain : `${plain.slice(0, MAX_TOOL_NAME - 9)}_${digest(`${server}\u0000${tool}`)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${base.slice(0, MAX_TOOL_NAME - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}
