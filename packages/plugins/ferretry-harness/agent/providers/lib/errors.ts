import { ProviderError, type ErrorKind, type ModelEvent } from '../../../contract/index.ts';

/** A failure as a decoder reports it: one plain sentence, never the provider's body, a header, a URL or a credential. */
export interface Failure {
  readonly type: 'error';
  readonly kind: ErrorKind;
  readonly message: string;
  readonly status?: number;
  readonly retryable: boolean;
}

/** What a decoder hands the adapter: events for the caller, or the failure that ends the call. */
export type Decoded = ModelEvent | Failure;

export const toProviderError = (f: Failure): ProviderError =>
  new ProviderError(f.message, f.kind, {
    retryable: f.retryable,
    ...(f.status === undefined ? {} : { status: f.status }),
  });

const CONTEXT_PATTERN =
  /context[_ ](?:length|window)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? the (?:model'?s )?(?:context|maximum)|exceed(?:s|ed)? (?:the )?context limit|request too large|string_above_max_length|context_length_exceeded/i;

const SENTENCES: Readonly<Record<ErrorKind, string>> = {
  auth: 'The provider rejected the sign-in or key for this login; check that it is valid and has access to the model.',
  'not-found': 'The provider does not know this model or address; check the model name and the base URL.',
  'bad-request': 'The provider rejected the request as malformed.',
  'context-length': "The conversation is longer than the model's context window.",
  'rate-limit': 'The provider is rate limiting this login; try again in a moment.',
  overloaded: 'The provider is overloaded right now; try again in a moment.',
  server: 'The provider had an internal error.',
  network: 'Could not reach the provider; check the network and the base URL.',
  timeout: 'The provider stopped answering before the reply finished.',
  stream: 'The reply was cut off before it finished.',
  config: 'This provider login is not set up completely.',
  cancelled: 'The call was cancelled.',
};

const RETRYABLE: ReadonlySet<ErrorKind> = new Set([
  'rate-limit',
  'overloaded',
  'server',
  'network',
  'timeout',
  'stream',
]);

/** The error event for a kind. `detail` is appended only if the caller has already made it safe (names, never values). */
export function errorEvent(kind: ErrorKind, status?: number, detail?: string): Failure {
  const base = SENTENCES[kind];
  const withStatus = status === undefined ? base : `${base.replace(/[.]$/, '')} (HTTP ${status}).`;
  const message = detail === undefined ? withStatus : `${withStatus.replace(/[.]$/, '')}: ${detail}.`;
  return {
    type: 'error',
    kind,
    message,
    ...(status === undefined ? {} : { status }),
    retryable: RETRYABLE.has(kind),
  };
}

/** Which kind an HTTP failure is. The body is read only to recognise a context-length failure; nothing of it is kept. */
export function kindForStatus(status: number, body: string): ErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not-found';
  if (status === 413) return 'context-length';
  if (status === 429) return 'rate-limit';
  if (status === 529 || status === 503) return 'overloaded';
  if (status === 408) return 'timeout';
  if (status >= 500) return 'server';
  if (status === 400 || status === 422) return CONTEXT_PATTERN.test(body) ? 'context-length' : 'bad-request';
  if (status === 409) return 'server';
  return 'bad-request';
}

/** Kind for a failure reported INSIDE a 200 stream (an `error` event / `response.failed`): by its short machine code. */
export function kindForCode(code: string | undefined, body: string): ErrorKind {
  const c = (code ?? '').toLowerCase();
  if (c === '') return CONTEXT_PATTERN.test(body) ? 'context-length' : 'stream';
  if (CONTEXT_PATTERN.test(c) || CONTEXT_PATTERN.test(body)) return 'context-length';
  if (c === 'insufficient_quota' || c.includes('billing')) return 'auth';
  if (c.includes('rate') || c.includes('quota')) return 'rate-limit';
  if (c.includes('overload')) return 'overloaded';
  if (c.includes('auth') || c.includes('permission') || c.includes('invalid_api_key')) return 'auth';
  if (c.includes('not_found')) return 'not-found';
  if (c.includes('invalid_request') || c.includes('invalid_prompt')) return 'bad-request';
  if (c.includes('server') || c.includes('api_error') || c.includes('internal')) return 'server';
  return 'stream';
}

/** Whether an error CODE (not a body) is safe to print: a short machine token such as `invalid_request_error`. */
export function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z][a-z0-9_.-]{2,48}$/.test(value) ? value : undefined;
}
