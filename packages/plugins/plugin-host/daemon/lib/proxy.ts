import type { ProxyRequest, ProxyResponse } from './running.ts';

/**
 * Which headers cross to a plugin's process, and which come back. A plugin is the owner's own code, but a request
 * reaches Plugin Host carrying THIS caller's credentials (a device's session, a ferret's token): they stop here, so no
 * plugin ever holds one, and the plugin sees only what describes the call.
 */
const FORWARDED = ['accept', 'content-type', 'if-none-match', 'if-match', 'range', 'accept-language'] as const;
/** What a plugin may set on its answer. Anything else is dropped: it cannot set a cookie, a redirect or a security header. */
const ANSWERED = ['content-type', 'etag', 'cache-control', 'content-disposition', 'last-modified'] as const;

export function forwardedHeaders(headers: ReadonlyMap<string, string>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of FORWARDED) {
    const value = headers.get(name);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** The request as the plugin sees it: the path as matched, the raw query string, the body as text. */
export function proxyRequest(input: {
  readonly method: string;
  readonly path: string;
  readonly query: ReadonlyMap<string, readonly string[]>;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string | undefined;
}): ProxyRequest {
  const query = new URLSearchParams();
  for (const [name, values] of input.query) for (const value of values) query.append(name, value);
  return {
    method: input.method.toUpperCase(),
    path: input.path,
    query: query.toString(),
    headers: forwardedHeaders(input.headers),
    ...(input.body === undefined || input.body === '' ? {} : { body: input.body }),
  };
}

export function answeredHeaders(response: ProxyResponse): ReadonlyMap<string, string> {
  const lower = new Map(Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value] as const));
  return new Map(ANSWERED.flatMap(name => (lower.has(name) ? [[name, lower.get(name) as string] as const] : [])));
}
