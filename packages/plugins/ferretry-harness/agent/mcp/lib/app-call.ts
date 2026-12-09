import { err, ok, type Result } from '@ferretry/std';
import type { AppReadResult, AppToolResult } from './types.ts';

/** Keys whose value is binary payload: masking cannot read it, and a 10 MB image would cost a pass over every byte. */
const BINARY_KEYS = new Set(['data', 'blob']);

function maskDeep(value: unknown, mask: (text: string) => string, key?: string): unknown {
  if (typeof value === 'string') return key !== undefined && BINARY_KEYS.has(key) ? value : mask(value);
  if (Array.isArray(value)) return value.map(item => maskDeep(item, mask));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, mask, k)]));
  return value;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const TOO_LARGE = 'the MCP server answered with more than 10 MB';

/**
 * What an app is handed back from a `tools/call`: ONLY `content`, `structuredContent` and `isError` (never `_meta` or anything
 * else the server added), every text masked, and at most `maxBytes` once serialised. Over the cap is refused, never truncated.
 */
export function toolResult(
  raw: unknown,
  mask: (text: string) => string,
  maxBytes: number,
): Result<AppToolResult, string> {
  const source = record(raw);
  const content = (Array.isArray(source.content) ? source.content : [])
    .filter((item): item is { type: string } => typeof record(item).type === 'string')
    .map(item => maskDeep(item, mask) as { type: string });
  const shaped: AppToolResult = {
    content,
    ...(source.structuredContent === undefined
      ? {}
      : { structuredContent: maskDeep(record(source.structuredContent), mask) as Record<string, unknown> }),
    ...(source.isError === true ? { isError: true } : {}),
  };
  return Buffer.byteLength(JSON.stringify(shaped)) > maxBytes ? err(TOO_LARGE) : ok(shaped);
}

/** The same cut for a `resources/read`: only the uri, MIME type and body of each item, masked, under the same cap. */
export function readResult(
  raw: unknown,
  mask: (text: string) => string,
  maxBytes: number,
): Result<AppReadResult, string> {
  const items = Array.isArray(record(raw).contents) ? (record(raw).contents as unknown[]) : [];
  const contents = items.flatMap(item => {
    const r = record(item);
    if (typeof r.uri !== 'string') return [];
    return [
      {
        uri: mask(r.uri),
        ...(typeof r.mimeType === 'string' ? { mimeType: r.mimeType } : {}),
        ...(typeof r.text === 'string' ? { text: mask(r.text) } : {}),
        ...(typeof r.blob === 'string' ? { blob: r.blob } : {}),
      },
    ];
  });
  return Buffer.byteLength(JSON.stringify({ contents })) > maxBytes ? err(TOO_LARGE) : ok({ contents });
}
