/** Public encrypted store only. Every daemon call continues through RegistryClient and its sealed session. */
import { WebCryptoRelayCrypto, type RelayCrypto } from '@ferretry/app';
import { z } from 'zod';
import {
  linkStoreOriginProblem,
  LINK_GONE_SENTENCE,
  type RegistryLinkSeed,
  type SharedRegistryLinkBundle,
} from '../../contract/wire/index.ts';
import { browserLinkToken, LINK_DOWNLOAD_MAX_BYTES, openBrowserLink } from './link-envelope.ts';

declare const __FY_RELAY_DIRECTORY__: string | undefined;
export const defaultDownloadStore = (): string | undefined => {
  if (typeof __FY_RELAY_DIRECTORY__ !== 'string' || !URL.canParse(__FY_RELAY_DIRECTORY__)) return undefined;
  const origin = new URL(__FY_RELAY_DIRECTORY__).origin;
  return linkStoreOriginProblem(origin) === null ? origin : undefined;
};
const PeekSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(['one-time', 'public']),
  expiresAt: z.iso.datetime().optional(),
});
export type DownloadPeek = z.infer<typeof PeekSchema>;
const LINK_OFFLINE = 'The link store could not be reached. Try again when you are online.';
export interface DownloadLinkNetwork {
  peek(seed: RegistryLinkSeed, shownOrigin: string): Promise<DownloadPeek>;
  open(seed: RegistryLinkSeed, shownOrigin: string, fetched: () => void): Promise<SharedRegistryLinkBundle>;
}
/**
 * The store refused and gave no copy, so the link is kept for another try. Only a rate limit (429) proves it is unused: the
 * store answers that before it looks at the link, while a 503 can also follow a failure just after the link was used.
 */
export class DownloadNotSpent extends Error {
  constructor(
    readonly retrySeconds = 60,
    unused = true,
  ) {
    super(
      `${unused ? 'The link has not been used.' : 'The link store did not answer.'} Try again in ${retrySeconds} seconds.`,
    );
  }
}
type Network = (url: string, init: RequestInit) => Promise<Response>;

async function bounded(response: Response, maximum: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > maximum || response.body === null) {
    await response.body?.cancel().catch(() => {});
    throw Error('This copy is too large or incomplete. Nothing was installed.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > maximum) throw Error('This copy is too large. Nothing was installed.');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export function downloadLinkNetwork(
  network: Network = (url, init) => globalThis.fetch(url, init),
  crypto: RelayCrypto = new WebCryptoRelayCrypto(),
  now: () => number = Date.now,
): DownloadLinkNetwork {
  const request = async (
    seed: RegistryLinkSeed,
    shownOrigin: string,
    operation: 'peek' | 'fetch',
  ): Promise<Response> => {
    const origin = seed.storeOrigin ?? defaultDownloadStore();
    if (origin === undefined || linkStoreOriginProblem(origin) !== null || origin !== shownOrigin)
      throw Error('The link store changed. Check its host before opening.');
    let response: Response;
    try {
      response = await network(`${origin}/v1/links/${encodeURIComponent(seed.bundleId)}/${operation}`, {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: await browserLinkToken(crypto, seed) }),
      });
    } catch {
      throw Error(LINK_OFFLINE);
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      if ([400, 401, 403, 404, 409, 413, 429, 503].includes(response.status)) {
        const after = response.headers.get('retry-after');
        const seconds =
          after === null ? 60 : /^\d+$/u.test(after) ? Number(after) : Math.ceil((Date.parse(after) - now()) / 1000);
        throw new DownloadNotSpent(
          Number.isFinite(seconds) ? Math.max(1, Math.min(86400, seconds)) : 60,
          response.status === 429,
        );
      }
      throw Error(response.status === 410 ? LINK_GONE_SENTENCE : LINK_OFFLINE);
    }
    return response;
  };
  return {
    peek: async (seed, shown) => {
      const response = await request(seed, shown, 'peek');
      const bytes = await bounded(response, 4096);
      try {
        return PeekSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
      } catch {
        throw Error('This link was made by a newer Ferretry. Update Ferretry to open it.');
      }
    },
    open: async (seed, shown, fetched) => {
      const response = await request(seed, shown, 'fetch');
      fetched();
      return await openBrowserLink(crypto, seed, await bounded(response, LINK_DOWNLOAD_MAX_BYTES), now());
    },
  };
}
