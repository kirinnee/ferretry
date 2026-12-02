import type { AcpMcpServer } from '@ferretry/core-ferrets/contract';
import type { AcpRecord } from '../../contract/index.ts';

/**
 * THE RUNNER'S OWN REDACTION (R5). The values it hands an agent in `session/new` (an MCP server's env and headers) can come
 * back in the agent's own words: echoed in a tool's input or output, a message, a title. Everything Ferretry WRITES from what the
 * agent said (the transcript, a held request's card, the readout) passes through here first, so a value it knows is never
 * stored. A value shorter than {@link MIN_SECRET} is not taken for a secret (`1`, `true`): masking it would mangle every line.
 *
 * Pure and total. It masks the value as written and as JSON writes it inside a string (quotes and backslashes escaped).
 */
const MIN_SECRET = 6;
export const MASK = '[redacted]';

export interface Scrubber {
  readonly text: (text: string) => string;
  /** The same over every string in a JSON-like value (the keys too), without changing its shape. */
  readonly deep: (value: unknown) => unknown;
  readonly record: (record: AcpRecord) => AcpRecord;
}

/** The values a launch's servers carry that must never be stored: every env and header value, longest first. */
export function secretValues(servers: readonly AcpMcpServer[]): readonly string[] {
  const values = servers.flatMap(server => Object.values('command' in server ? server.env : server.headers));
  const wide = values.filter(value => value.length >= MIN_SECRET);
  const escaped = wide.map(value => JSON.stringify(value).slice(1, -1));
  return [...new Set([...wide, ...escaped])].sort((left, right) => right.length - left.length);
}

export function scrubber(values: readonly string[]): Scrubber {
  const text = (input: string): string => values.reduce((out, value) => out.split(value).join(MASK), input);
  const deep = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(deep);
    if (typeof value === 'object' && value !== null)
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [text(key), deep(inner)]));
    return value;
  };
  return {
    text,
    deep,
    record: record => deep(record) as AcpRecord,
  };
}
