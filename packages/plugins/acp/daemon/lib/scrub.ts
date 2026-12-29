import type { AcpMcpServer } from '@ferretry/core-ferrets/contract';
import { MAX_SECRET_VALUE_LENGTH } from '@ferretry/core-vault/contract';
import type { RedactionScope } from '@ferretry/kernel/contract';
import type { AcpRecord } from '../../contract/index.ts';
import { type PayloadMask, scrubRecord } from './payload.ts';

/**
 * THE RUNNER'S OWN REDACTION (R5). The values it hands an agent in `session/new` (an MCP server's env and headers) can come
 * back in the agent's own words: echoed in a tool's input or output, a message, a title. Everything Ferretry WRITES from what the
 * agent said (the transcript, a held request's card, the readout) passes through here first, so a value it knows is never
 * stored. Every non-empty value is masked, however short: there is NO length floor. A value so short that masking it would
 * mangle every line (under {@link MIN_MASKABLE} characters: `1`, `on`) cannot be hidden safely, so {@link hasUnmaskable} finds it and the
 * runner REFUSES to start rather than let it into a record.
 *
 * Pure and total. It masks the value as written and as JSON writes it inside a string (quotes and backslashes escaped).
 */
const MIN_MASKABLE = 3;
export const MASK = '[redacted]';

export interface Scrubber {
  readonly text: (text: string) => string;
  /**
   * {@link text} for a reply still being written: after masking, the trailing run that is a PROPER prefix of some secret value
   * (written or JSON-escaped) is cut off, because the rest of the value has not arrived yet and a prefix of it is already a leak.
   * It reappears, masked, once the value completes (or as plain text once it stops matching).
   */
  readonly draft: (text: string) => string;
  /** The same over every string in a JSON-like value (the keys too), without changing its shape. */
  readonly deep: (value: unknown) => unknown;
  /** {@link deep} over a record, and over the value a tool's record still carries (`payload.ts`). */
  readonly record: (record: AcpRecord) => AcpRecord;
}

/** The values a launch's servers carry that must never be stored: every env and header value, longest first. */
export function secretValues(servers: readonly AcpMcpServer[]): readonly string[] {
  const values = servers.flatMap(server => Object.values('command' in server ? server.env : server.headers));
  const known = values.filter(value => value !== '');
  const escaped = known.map(value => JSON.stringify(value).slice(1, -1));
  return [...new Set([...known, ...escaped])].sort((left, right) => right.length - left.length);
}

/** Whether some env or header value is too short to be masked without mangling every line (its text is never returned). */
export const hasUnmaskable = (servers: readonly AcpMcpServer[]): boolean =>
  servers
    .flatMap(server => Object.values('command' in server ? server.env : server.headers))
    .some(value => value !== '' && value.length < MIN_MASKABLE);

/** Applies `text` to every string in a JSON-like value (the keys too), without changing its shape. */
export function maskDeep(value: unknown, text: (input: string) => string): unknown {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map(item => maskDeep(item, text));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [text(key), maskDeep(inner, text)]));
  return value;
}

/**
 * The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. A record
 * reaches 8 MiB and an extension answer 4 MiB, which the synchronous `text` cannot mask without holding the thread.
 */
export const scopeText =
  (scope: Pick<RedactionScope, 'text' | 'textAsync'>) =>
  async (input: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(input) : await scope.textAsync(input);

/** The end of a text that is asked for the start of a secret: more than the longest one, and within what the scope takes at once. */
const HELD_WINDOW = 2 * MAX_SECRET_VALUE_LENGTH;

/**
 * The masks of one read as the text of a tool's record is finished with them. What an end could hide is asked of the text BEFORE the mask;
 * where the mask changed that very end, or the scope cannot say, as much is left out as the longest secret has.
 */
export const payloadMask = (scope: Pick<RedactionScope, 'text' | 'textAsync' | 'heldBack'>): PayloadMask => ({
  text: scopeText(scope),
  held: (input, masked) => {
    const tail = input.slice(-HELD_WINDOW);
    const held = scope.heldBack?.(tail);
    const known = held !== undefined && masked.endsWith(tail.slice(tail.length - held));
    return masked.slice(0, Math.max(0, masked.length - (known ? held : MAX_SECRET_VALUE_LENGTH)));
  },
});

/** {@link maskDeep} through an asynchronous `text`: the same shape, one string at a time. */
export async function maskDeepAsync(value: unknown, text: (input: string) => Promise<string>): Promise<unknown> {
  if (typeof value === 'string') return await text(value);
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await maskDeepAsync(item, text));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields: Array<[string, unknown]> = [];
    for (const [key, inner] of Object.entries(value)) fields.push([await text(key), await maskDeepAsync(inner, text)]);
    return Object.fromEntries(fields);
  }
  return value;
}

/** How many trailing characters of `text` are a proper (shorter than the whole) prefix of `value`; 0 when none. */
function partialSuffix(text: string, value: string): number {
  for (let length = Math.min(value.length - 1, text.length); length > 0; length -= 1)
    if (text.endsWith(value.slice(0, length))) return length;
  return 0;
}

export function scrubber(values: readonly string[]): Scrubber {
  const text = (input: string): string => values.reduce((out, value) => out.split(value).join(MASK), input);
  const deep = (value: unknown): unknown => maskDeep(value, text);
  const draft = (input: string): string => {
    const masked = text(input);
    const held = values.reduce((most, value) => Math.max(most, partialSuffix(masked, value)), 0);
    return masked.slice(0, masked.length - held);
  };
  return {
    text,
    draft,
    deep,
    record: record => scrubRecord(record, whole => deep(whole) as AcpRecord, { text, draft }),
  };
}
