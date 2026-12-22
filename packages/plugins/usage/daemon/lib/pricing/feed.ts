import { type AnalyticsPricingFeed, AnalyticsPricingFeedSchema } from '../../../contract/index.ts';

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 10_000;

const FAILURES = {
  unreachable: [502, 'this daemon could not reach the configured pricing source'],
  timeout: [504, 'the configured pricing source did not answer in time'],
  oversized: [502, 'the configured pricing source exceeded the response limit'],
  invalid_json: [502, 'the configured pricing source did not answer with JSON'],
  invalid_schema: [502, 'the configured pricing source did not answer with a Ferretry pricing feed'],
} as const;

export type PriceFeedRead =
  | { readonly feed: AnalyticsPricingFeed }
  | { readonly failure: keyof typeof FAILURES | 'status'; readonly status: number; readonly message: string };

const failed = (failure: keyof typeof FAILURES): PriceFeedRead => ({
  failure,
  status: FAILURES[failure][0],
  message: FAILURES[failure][1],
});

/** Never waits on a stream a stranger controls. */
const letGo = (stream: { cancel(): Promise<void> } | null): void => {
  void stream?.cancel().catch(() => undefined);
};

/** The body, or `undefined` once it is over the cap. */
async function boundedBody(response: Response): Promise<Buffer | undefined> {
  if (Number(response.headers.get('content-length') ?? '') > MAX_BYTES) {
    letGo(response.body);
    return undefined;
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (reader !== undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (received <= MAX_BYTES) continue;
    letGo(reader);
    return undefined;
  }
  return Buffer.concat(chunks);
}

/** One bounded GET of an address the owner configured. It follows no redirect, so it cannot be sent elsewhere. */
export async function readPriceFeed(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  after: (run: () => void, ms: number) => () => void,
  url: string,
): Promise<PriceFeedRead> {
  const abort = new AbortController();
  const late = Promise.withResolvers<PriceFeedRead>();
  const settle = after(() => {
    late.resolve(failed('timeout'));
    abort.abort();
  }, TIMEOUT_MS);

  const exchange = async (): Promise<PriceFeedRead> => {
    let body: Buffer | undefined;
    try {
      const response = await fetcher(url, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers: { accept: 'application/json' },
        signal: abort.signal,
      });
      if (!response.ok) {
        letGo(response.body);
        const message = `the configured pricing source answered HTTP ${String(response.status)}`;
        return { failure: 'status', status: 502, message };
      }
      body = await boundedBody(response);
    } catch {
      return failed('unreachable');
    }
    if (body === undefined) return failed('oversized');
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    } catch {
      return failed('invalid_json');
    }
    const parsed = AnalyticsPricingFeedSchema.safeParse(value);
    return parsed.success ? { feed: parsed.data } : failed('invalid_schema');
  };

  try {
    return await Promise.race([exchange(), late.promise]);
  } finally {
    settle();
  }
}
