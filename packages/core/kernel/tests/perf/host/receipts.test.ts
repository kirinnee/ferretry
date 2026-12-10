/**
 * The SPEED half of `../../unit/host/receipts.test.ts` (CORE-6b, on the CORE-6d worker store). The main-thread cost of a receipt
 * is hashing the body and posting messages; the worker-thread numbers (a real thread, 10,000 callers) are in
 * `tests/integration/host/receipts-caps.test.ts`.
 */
import { expect, test } from 'bun:test';
import { headersFrom, jsonResponse, queryFrom, type ApiRequest } from '../../../contract/http.ts';
import { ExactlyOnce } from '../../../host/receipts/exactly-once.ts';
import { localArrival } from '../../../host/listener.ts';
import { memoryReceiptDb } from '../../../testing/memory-receipts.ts';

const p = (samples: number[], q: number): number =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length * q)] ?? 0;

test('a 31 MB body is fingerprinted by hashing its raw bytes, never parsed (it was 1,521 ms of main thread as JSON + canonical)', async () => {
  const text = JSON.stringify({ blob: 'z'.repeat(31 * 1024 * 1024) });
  const db = memoryReceiptDb(() => 0);
  const receipts = new ExactlyOnce({
    db: async () => db,
    nowMs: () => 0,
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  const samples: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    const request: ApiRequest = {
      method: 'POST',
      path: '/v1/x',
      query: queryFrom([]),
      headers: headersFrom({ 'x-fy-request-id': `big-${i}` }),
      arrival: localArrival(true),
      text: async () => text,
    };
    const start = performance.now();
    await receipts.serve(
      { request, route: 'POST /v1/x', caller: 'host', idempotent: { via: 'kernel', reconcile: 'GET /v1/x' } },
      async () => jsonResponse({ ok: true }),
    );
    samples.push(performance.now() - start);
  }
  console.log(`31 MB body receipt run p50 ${p(samples, 0.5).toFixed(1)} p99 ${p(samples, 0.99).toFixed(1)} ms`);
  // Hashing 31 MB is ~30-60 ms; the bound has slack for a loaded box and stays far under the 1,521 ms of parse + canonical.
  expect(p(samples, 0.5)).toBeLessThan(400);
});
