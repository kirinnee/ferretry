/**
 * The sign-in's network: the kernel's fetch port, bounded, never following a redirect, and nothing logged. A request
 * carries a code, a verifier or a refresh token; a failure raises a short code naming the KIND of failure, never the
 * address or the body. The manifest's `network` allows only auth.openai.com and api.openai.com.
 */
import type { FetchPort } from '@ferretry/kernel/contract';
import { type Http, type HttpRequest, type HttpResponse, Unreachable } from '../lib/ports.ts';

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 256 * 1024;

async function boundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Unreachable('RESPONSE_TOO_LARGE');
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'TIMEOUT';
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,63}$/u.test(code) ? code : 'UNKNOWN';
}

export class FetchHttp implements Http {
  /** `timeoutMs` is injectable only so a test can see the real deadline fire without waiting out the production 15 s. */
  constructor(
    private readonly network: FetchPort,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  async request(request: HttpRequest): Promise<HttpResponse> {
    let response: Response;
    try {
      response = await this.network.request(request.url, {
        method: request.method,
        headers: request.headers ?? {},
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new Unreachable(reasonOf(error));
    }
    return { status: response.status, text: await boundedText(response) };
  }
}
