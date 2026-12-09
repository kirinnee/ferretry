import type { Decoder } from '../lib/anthropic.ts';
import { errorEvent, kindForStatus, toProviderError, type Decoded, type Failure } from '../lib/errors.ts';
import { isRecord } from '../lib/json.ts';
import { isRetryableStatus, retryAfterMs, waitBeforeRetry } from '../lib/retry.ts';
import { createSseParser } from '../lib/sse.ts';
import { ProviderError, type ErrorKind, type ModelEvent } from '../../../contract/index.ts';

/** The world this adapter touches, injected so a test never needs a network, a clock or a sleep. */
export interface HttpDeps {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random: () => number;
  readonly now: () => number;
  /** Retries after the first try, for 429, 5xx and network failures that happen before any reply was streamed. */
  readonly maxRetries: number;
  /** No response headers, or a stream that sends nothing, for this long is cut (Freehand `stream_idle_timeout_ms`, 300 s). */
  readonly idleTimeoutMs: number;
}

export function realDeps(): HttpDeps {
  return {
    fetch: (url, init) => fetch(url, init),
    sleep: (ms, signal) =>
      new Promise<void>(resolve => {
        if (signal.aborted) return resolve();
        const timer = setTimeout(done, ms);
        function done(): void {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done, { once: true });
      }),
    random: () => Math.random(),
    now: () => Date.now(),
    maxRetries: 4,
    idleTimeoutMs: 300_000,
  };
}

/** One wire call: the request, how to read its reply and what to try if the service refuses an optional field. */
export interface WireCall {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly decoder: () => Decoder;
  /** Called once with a 400 and its body; returns the call to send instead (e.g. without `stream_options`). */
  readonly fallback?: (status: number, body: string) => WireCall | undefined;
}

const MAX_ERROR_BODY = 16_384;

class IdleTimeout extends Error {}

function failureKind(e: unknown, signal: AbortSignal): ErrorKind {
  if (signal.aborted) return 'cancelled';
  if (e instanceof IdleTimeout) return 'timeout';
  if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'timeout';
  return 'network';
}

/** Wait for `work`, but give up (and cut the connection) when it takes longer than `idleMs`. */
async function withIdle<T>(work: Promise<T>, idleMs: number, stall: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stall.abort();
      reject(new IdleTimeout());
    }, idleMs);
  });
  try {
    return await Promise.race([work, idle]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send a call and stream its decoded events. Retries 429, 5xx and network failures with backoff (honouring Retry-After)
 * ONLY while nothing has been yielded: once a delta reached the consumer a retry would double it, so a failure after that
 * throws a `retryable` ProviderError and the turn loop decides. A failure that is not retried (or has used its retries)
 * throws ProviderError with one plain sentence; a cancel by the signal throws kind `cancelled`. Never a body, a header or
 * a credential in the error.
 */
export async function* runCall(first: WireCall, deps: HttpDeps, signal: AbortSignal): AsyncGenerator<ModelEvent> {
  let call = first;
  let triedFallback = false;
  let attempt = 0;

  for (;;) {
    if (signal.aborted) throw toProviderError(errorEvent('cancelled'));
    const stall = new AbortController();
    const linked = AbortSignal.any([signal, stall.signal]);
    let failure: Failure | undefined;
    let asked: number | undefined;
    let emitted = false;
    const mayRetry = (f: Failure): boolean => !emitted && f.retryable && attempt < deps.maxRetries;

    try {
      const res = await withIdle(
        deps.fetch(call.url, {
          method: 'POST',
          headers: { ...call.headers },
          body: JSON.stringify(call.body),
          signal: linked,
          // Never follow a redirect: it would carry the key and body to whatever host the base URL points at.
          redirect: 'manual',
        }),
        deps.idleTimeoutMs,
        stall,
      );
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch(() => undefined);
        throw toProviderError(
          errorEvent(
            'config',
            undefined,
            `${new URL(call.url).host} answered with a redirect, which is never followed`,
          ),
        );
      }
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, MAX_ERROR_BODY);
        const next = res.status === 400 && !triedFallback ? call.fallback?.(res.status, text) : undefined;
        if (next !== undefined) {
          triedFallback = true;
          call = next;
          continue;
        }
        failure = errorEvent(kindForStatus(res.status, text), res.status);
        asked = retryAfterMs(res.headers, deps.now());
        if (!isRetryableStatus(res.status)) throw toProviderError(failure);
      } else {
        const decoder = call.decoder();
        const type = res.headers.get('content-type') ?? '';
        // Events for the caller go out; a failure is retried when it may be, else it ends the call.
        const feed = function* (events: readonly Decoded[]): Generator<ModelEvent, boolean> {
          for (const ev of events) {
            if (ev.type === 'error') {
              if (!mayRetry(ev)) throw toProviderError(ev);
              failure = ev;
              return true;
            }
            yield ev;
            emitted = true;
            if (ev.type === 'stop') return true;
          }
          return false;
        };
        if (type.includes('json') && !type.includes('event-stream')) {
          const parsed: unknown = await res.json().catch(() => undefined);
          yield* feed(decoder.json === undefined || !isRecord(parsed) ? [errorEvent('stream')] : decoder.json(parsed));
        } else if (res.body === null) {
          failure = errorEvent('stream');
        } else {
          const reader = res.body.getReader();
          const text = new TextDecoder();
          const sse = createSseParser();
          try {
            for (let ended = false; !ended; ) {
              const chunk = await withIdle(reader.read(), deps.idleTimeoutMs, stall);
              const events = chunk.done ? sse.flush() : sse.push(text.decode(chunk.value, { stream: true }));
              for (const sseEvent of events) {
                if (yield* feed(decoder.push(sseEvent))) {
                  ended = true;
                  break;
                }
              }
              if (!ended && chunk.done) {
                yield* feed(decoder.finish());
                ended = true;
              }
            }
          } finally {
            await reader.cancel().catch(() => undefined);
          }
        }
        if (failure === undefined) return;
      }
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const kind = failureKind(e, signal);
      failure = errorEvent(kind);
      if (kind === 'cancelled' || emitted) throw toProviderError(failure);
    }

    if (failure === undefined || !mayRetry(failure)) throw toProviderError(failure ?? errorEvent('stream'));
    const wait = waitBeforeRetry(attempt, deps.random(), asked);
    if (wait === undefined) throw toProviderError(failure);
    await deps.sleep(wait, signal);
    attempt++;
  }
}
