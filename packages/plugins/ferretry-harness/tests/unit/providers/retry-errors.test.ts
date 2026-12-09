import { describe, expect, test } from 'bun:test';
import { errorEvent, kindForCode, kindForStatus, safeCode } from '../../../agent/providers/lib/errors.ts';
import { backoffMs, isRetryableStatus, retryAfterMs, waitBeforeRetry } from '../../../agent/providers/lib/retry.ts';
import { parseArguments, parseJson } from '../../../agent/providers/lib/json.ts';

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n] ?? null });

describe('retry', () => {
  test('which statuses are worth sending again', () => {
    for (const s of [408, 409, 429, 500, 502, 503, 529]) expect(isRetryableStatus(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 422]) expect(isRetryableStatus(s)).toBe(false);
  });

  test('Retry-After in seconds, in milliseconds and as an HTTP date; junk is ignored', () => {
    expect(retryAfterMs(headers({ 'retry-after': '3' }), 0)).toBe(3000);
    expect(retryAfterMs(headers({ 'retry-after-ms': '250', 'retry-after': '9' }), 0)).toBe(250);
    expect(retryAfterMs(headers({ 'retry-after': new Date(10_000).toUTCString() }), 4_000)).toBe(6000);
    expect(retryAfterMs(headers({ 'retry-after': new Date(1_000).toUTCString() }), 4_000)).toBe(0);
    expect(retryAfterMs(headers({ 'retry-after': 'soon' }), 0)).toBeUndefined();
    expect(retryAfterMs(headers({ 'retry-after': ' ' }), 0)).toBeUndefined();
    expect(retryAfterMs(headers({ 'retry-after-ms': 'x' }), 0)).toBeUndefined();
    expect(retryAfterMs(headers({}), 0)).toBeUndefined();
    expect(retryAfterMs(undefined, 0)).toBeUndefined();
  });

  test('backoff doubles, is capped and jitter only shortens it', () => {
    expect([0, 1, 2, 3].map(a => backoffMs(a, 0))).toEqual([1000, 2000, 4000, 8000]);
    expect(backoffMs(20, 0)).toBe(30_000);
    expect(backoffMs(0, 0.999)).toBeLessThan(1000);
    expect(backoffMs(0, 0.999)).toBeGreaterThanOrEqual(750);
  });

  test('a server-given wait wins; one that is too long means do not retry', () => {
    expect(waitBeforeRetry(2, 0, undefined)).toBe(4000);
    expect(waitBeforeRetry(2, 0, 500)).toBe(500);
    expect(waitBeforeRetry(0, 0, 120_001)).toBeUndefined();
  });
});

describe('errors', () => {
  test('every status maps to one plain sentence that carries no body', () => {
    const body = 'sk-SECRET-123 {"error":{"message":"bad key sk-SECRET-123"}}';
    for (const s of [400, 401, 403, 404, 408, 409, 413, 422, 429, 500, 503, 529, 418]) {
      const e = errorEvent(kindForStatus(s, body), s);
      expect(e.message).not.toContain('SECRET');
      expect(e.message.split('. ').length).toBe(1);
      expect(e.status).toBe(s);
    }
    expect(kindForStatus(401, '')).toBe('auth');
    expect(kindForStatus(404, '')).toBe('not-found');
    expect(kindForStatus(429, '')).toBe('rate-limit');
    expect(kindForStatus(529, '')).toBe('overloaded');
    expect(kindForStatus(408, '')).toBe('timeout');
    expect(kindForStatus(502, '')).toBe('server');
    expect(kindForStatus(413, '')).toBe('context-length');
    expect(kindForStatus(400, 'prompt is too long: 250000 tokens')).toBe('context-length');
    expect(kindForStatus(400, 'input length and max_tokens exceed context limit: 1+2 > 3')).toBe('context-length');
    expect(kindForStatus(400, 'prompt exceeded the context limit')).toBe('context-length');
    expect(kindForStatus(400, 'something else')).toBe('bad-request');
    expect(kindForStatus(409, '')).toBe('server');
    expect(kindForStatus(418, '')).toBe('bad-request');
  });

  test('retryable kinds are the transient ones', () => {
    expect(errorEvent('rate-limit').retryable).toBe(true);
    expect(errorEvent('network').retryable).toBe(true);
    expect(errorEvent('auth').retryable).toBe(false);
    expect(errorEvent('context-length').retryable).toBe(false);
    expect(errorEvent('cancelled').retryable).toBe(false);
  });

  test('a detail is appended after the status sentence', () => {
    expect(errorEvent('config', undefined, 'set FOO_KEY').message).toBe(
      'This provider login is not set up completely: set FOO_KEY.',
    );
  });

  test('codes inside a 200 stream', () => {
    expect(kindForCode(undefined, 'context_length_exceeded')).toBe('context-length');
    expect(kindForCode(undefined, '')).toBe('stream');
    expect(kindForCode('rate_limit_error', '')).toBe('rate-limit');
    expect(kindForCode('insufficient_quota', '')).toBe('auth');
    expect(kindForCode('overloaded_error', '')).toBe('overloaded');
    expect(kindForCode('authentication_error', '')).toBe('auth');
    expect(kindForCode('permission_error', '')).toBe('auth');
    expect(kindForCode('not_found_error', '')).toBe('not-found');
    expect(kindForCode('invalid_request_error', '')).toBe('bad-request');
    expect(kindForCode('api_error', '')).toBe('server');
    expect(kindForCode('server_error', '')).toBe('server');
    expect(kindForCode('context_length_exceeded', '')).toBe('context-length');
    expect(kindForCode('weird', '')).toBe('stream');
  });

  test('only a short machine token is safe to print', () => {
    expect(safeCode('invalid_request_error')).toBe('invalid_request_error');
    expect(safeCode('Bad key sk-123')).toBeUndefined();
    expect(safeCode(5)).toBeUndefined();
  });
});

describe('json helpers', () => {
  test('arguments: empty is {}, bad JSON is invalid, good JSON is the input', () => {
    expect(parseArguments('')).toEqual({ input: {} });
    expect(parseArguments('{"a":1}')).toEqual({ input: { a: 1 } });
    expect(parseArguments('{"a":').invalid).toContain('not valid JSON');
    expect(parseJson('nope').ok).toBe(false);
  });
});
