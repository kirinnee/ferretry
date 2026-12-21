import type { Redaction, RouteHandler } from '@ferretry/kernel/contract';
import { pacedMask } from './paced-mask.ts';

/** Fields that hold bytes or a digest, not words: masking a run inside them would corrupt the file it names. */
const VERBATIM: ReadonlySet<string> = new Set(['base64', 'sha256']);

/**
 * Every string of `value` masked, one at a time through `text` (the scope's sliced mask), so a body of tens of megabytes
 * is never one hold of the main thread. A throw ends the walk: nothing unmasked leaves it.
 */
const masked = async (
  value: unknown,
  text: (s: string) => Promise<string>,
  verbatim: ReadonlySet<string>,
  key?: string,
): Promise<unknown> => {
  if (typeof value === 'string') return key !== undefined && verbatim.has(key) ? value : await text(value);
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await masked(item, text, verbatim));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const entries: [string, unknown][] = [];
    for (const [name, each] of Object.entries(value)) entries.push([name, await masked(each, text, verbatim, name)]);
    return Object.fromEntries(entries);
  }
  return value;
};

const isJson = (headers: ReadonlyMap<string, string>): boolean =>
  (headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');

/**
 * A `guard: 'secrets'` route whose body is built inside one `Redaction.read` (§7.3): the handler runs inside the read,
 * and every string its JSON answer carries is masked before it leaves — a queued message, a draft, a conversation's
 * first words or an attachment's name that holds a pasted secret is served masked. A redaction that cannot open fails
 * the route closed. An answer that is not plain JSON (a stream, a late body) passes as built. `alsoVerbatim` names a
 * route's further fields that hold bytes rather than words; the caller says why.
 */
export function maskedBody(
  redaction: Pick<Redaction, 'read'>,
  handler: RouteHandler,
  alsoVerbatim: readonly string[] = [],
): RouteHandler {
  const verbatim = new Set([...VERBATIM, ...alsoVerbatim]);
  return async call =>
    await redaction.read(async scope => {
      const response = await handler(call);
      if (!isJson(response.headers) || response.late !== undefined || response.gzip !== undefined) return response;
      return { ...response, body: JSON.stringify(await masked(JSON.parse(response.body), pacedMask(scope), verbatim)) };
    });
}

/** Every string of `value` masked (bytes and digests left as they are), for a handler that must mask BEFORE it measures or cuts. */
export const maskedValue = (value: unknown, text: (s: string) => Promise<string>): Promise<unknown> =>
  masked(value, text, VERBATIM);
