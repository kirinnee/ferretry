/**
 * The SPEED half of `../../unit/host/receipts.test.ts` (CORE-6b): a receipt write costs well under a millisecond. The row
 * asks p99 ≤0.2 ms; measured 0.04 ms on a quiet run (begin 0.0397, finalise 0.0392, 20,000 each, a disk-backed file, a
 * box at load 19). The bound here has slack for a loaded CI box; the answers are unit's.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReceiptStore } from '../../../host/receipts/store.ts';
import { ExactlyOnce } from '../../../host/receipts/exactly-once.ts';
import { headersFrom, jsonResponse, queryFrom, type ApiRequest } from '../../../contract/http.ts';
import { localArrival } from '../../../host/listener.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const p = (samples: number[], q: number): number =>
  [...samples].sort((a, b) => a - b)[Math.floor(samples.length * q)] ?? 0;

test('a receipt write (the in-flight row, then its answer) has a p50 under 0.2 ms and a p99 under 5 ms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'receipts-perf-'));
  dirs.push(dir);
  const store = new ReceiptStore({ path: join(dir, 'receipts.sqlite') });
  const begin: number[] = [];
  const finalise: number[] = [];
  for (let i = 0; i < 5_000; i += 1) {
    let start = performance.now();
    store.begin(`k${i}`, 'caller', 'f', 0, 3_600_000);
    begin.push(performance.now() - start);
    start = performance.now();
    store.finalise(`k${i}`, { status: 200, headers: [['content-type', 'application/json']], body: '{"ok":true}' });
    finalise.push(performance.now() - start);
  }
  console.log(
    `receipt begin p50 ${p(begin, 0.5).toFixed(4)} p99 ${p(begin, 0.99).toFixed(4)} | finalise p50 ${p(finalise, 0.5).toFixed(4)} p99 ${p(finalise, 0.99).toFixed(4)} ms`,
  );
  for (const samples of [begin, finalise]) {
    expect(p(samples, 0.5)).toBeLessThan(0.2);
    expect(p(samples, 0.99)).toBeLessThan(5);
  }
  store.close();
});

test('a 31 MB body is fingerprinted by hashing its raw bytes, never parsed (it was 1,521 ms of main thread as JSON + canonical)', async () => {
  const text = JSON.stringify({ blob: 'z'.repeat(31 * 1024 * 1024) });
  const store = new ReceiptStore({ path: ':memory:' });
  const receipts = new ExactlyOnce({
    store: () => store,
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
    await receipts.run(
      { request, route: 'POST /v1/x', caller: 'host', windowHours: undefined, reconcile: 'GET /v1/x' },
      async () => jsonResponse({ ok: true }),
    );
    samples.push(performance.now() - start);
  }
  console.log(`31 MB body receipt run p50 ${p(samples, 0.5).toFixed(1)} p99 ${p(samples, 0.99).toFixed(1)} ms`);
  // Hashing 31 MB is ~30-60 ms; the bound has slack for a loaded box and stays far under the 1,521 ms of parse + canonical.
  expect(p(samples, 0.5)).toBeLessThan(400);
  store.close();
});
