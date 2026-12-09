import type { HttpDeps } from '../../../agent/providers/adapters/http.ts';
import { ProviderError, type ErrorKind, type ModelEvent, type ModelRequest } from '../../../contract/index.ts';

/** What a failed call looked like to the consumer, as data: the events that arrived, then the ProviderError that ended it. */
export type Seen =
  | ModelEvent
  | {
      readonly type: 'error';
      readonly kind: ErrorKind;
      readonly message: string;
      readonly status?: number;
      readonly retryable: boolean;
    };

/** Run a stream to its end. A ProviderError is recorded as a last `error` item (other throws are test bugs and propagate). */
export async function collect(events: AsyncIterable<ModelEvent>): Promise<Seen[]> {
  const out: Seen[] = [];
  try {
    for await (const e of events) out.push(e);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    out.push({
      type: 'error',
      kind: e.kind,
      message: e.sentence,
      ...(e.options.status === undefined ? {} : { status: e.options.status }),
      retryable: e.options.retryable ?? false,
    });
  }
  return out;
}

/** Server-sent events as the wire writes them: `event:` line (optional) + `data:` line + blank line. */
export function sse(events: readonly (readonly [string | undefined, unknown])[]): string {
  return events
    .map(
      ([name, data]) =>
        `${name === undefined ? '' : `event: ${name}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`,
    )
    .join('');
}

/** A streamed body split into `size`-character chunks, so a chunk boundary can fall inside a line. */
export function streamOf(text: string, size = text.length): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= text.length) return controller.close();
      controller.enqueue(enc.encode(text.slice(at, at + size)));
      at += size;
    },
  });
}

export function sseResponse(text: string, init: ResponseInit = {}, size = 7): Response {
  return new Response(streamOf(text, size), { status: 200, headers: { 'content-type': 'text/event-stream' }, ...init });
}

interface Sent {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
}

export interface Harness {
  readonly deps: Partial<HttpDeps>;
  readonly sent: Sent[];
  readonly sleeps: number[];
}

/** An injected fetch that answers each call with the next response and records what was sent. No clock, no network. */
export function harness(
  responses: readonly (Response | (() => Response) | Error)[],
  extra: Partial<HttpDeps> = {},
): Harness {
  const sent: Sent[] = [];
  const sleeps: number[] = [];
  let n = 0;
  const deps: Partial<HttpDeps> = {
    fetch: async (url, init) => {
      sent.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      const next = responses[Math.min(n++, responses.length - 1)];
      if (next === undefined) throw new Error('no response scripted');
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next() : next;
    },
    sleep: async ms => {
      sleeps.push(ms);
    },
    random: () => 0,
    now: () => 1_000_000,
    maxRetries: 3,
    ...extra,
  };
  return { deps, sent, sleeps };
}

export const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  model: 'm',
  system: 'You are a coding agent.',
  messages: [{ role: 'user', content: 'hello' }],
  tools: [
    {
      name: 'bash',
      description: 'run a command',
      input: { type: 'object', properties: { command: { type: 'string' } } },
      kind: 'execute',
    },
  ],
  ...over,
});

export const live = new AbortController().signal;
