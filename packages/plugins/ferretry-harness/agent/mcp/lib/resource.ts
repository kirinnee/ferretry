import { err, ok, type Result } from '@ferretry/std';
import { isAppMime } from './ui-meta.ts';

export interface AppDocument {
  readonly html: Uint8Array;
  /** The `resources/read` content item's own `_meta` (where the spec puts `ui.csp` and `ui.prefersBorder`). */
  readonly meta: unknown;
}

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/**
 * Picks the one content item of a `resources/read` result that IS the requested `ui://` resource and checks it before a
 * byte is decoded: its URI must be the one asked for, its MIME exactly `text/html;profile=mcp-app`, and its size (the
 * base64 length is checked before decoding) at most `maxBytes`. Returns the reason in one sentence on any failure.
 */
export function appDocument(result: unknown, uri: string, maxBytes: number): Result<AppDocument, string> {
  const contents = record(result)?.contents;
  if (!Array.isArray(contents)) return err('the server answered the app request with no contents');
  const item = contents.map(record).find(candidate => candidate?.uri === uri);
  if (item === undefined) return err('the server did not return the app resource it named');
  if (!isAppMime(item.mimeType)) return err('the app resource is not text/html;profile=mcp-app');
  const { text, blob } = item;
  if (typeof text === 'string') {
    const bytes = new TextEncoder().encode(text);
    return bytes.byteLength > maxBytes
      ? err('the app is larger than the 2 MiB limit')
      : ok({ html: bytes, meta: item._meta });
  }
  if (typeof blob === 'string') {
    if (!BASE64.test(blob) || blob.length % 4 !== 0) return err('the app resource is not valid base64');
    const padding = blob.endsWith('==') ? 2 : blob.endsWith('=') ? 1 : 0;
    if ((blob.length / 4) * 3 - padding > maxBytes) return err('the app is larger than the 2 MiB limit');
    return ok({ html: new Uint8Array(Buffer.from(blob, 'base64')), meta: item._meta });
  }
  return err('the app resource has neither text nor a blob');
}
