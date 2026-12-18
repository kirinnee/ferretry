import { afterEach, describe, expect, test } from 'bun:test';
import { jsonResponse, headersFrom, queryFrom, type ApiRequest } from '../../../contract/http.ts';
import { ONCE_CAPS } from '../../../contract/once.ts';
import { localArrival } from '../../../host/listener.ts';
import { ExactlyOnce } from '../../../host/receipts/exactly-once.ts';
import { requestDigest, type WorkerDb } from '../../../worker-db/index.ts';
import { type Rig, rig } from './fixtures/worker-db-rig.ts';

const rigs: Rig[] = [];
const start = async (existingHome?: string): Promise<Rig> => {
  const r = await rig(existingHome);
  rigs.push(r);
  return r;
};
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.dispose();
});

/** A main-thread slice this long is a stall of some kind; a few in ~28k messages is the machine, more is the code. */
const LONG_SLICE_MS = 50;
const MAX_LONG_SLICES = 3;

const quantile = (values: readonly number[], q: number): number =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? 0;

/** One receipt-shaped write for `caller`: no statements, the request row alone (what the kernel's begin writes). */
const stamp = (caller: string, id: string) => ({
  request: { caller, requestId: id, digest: requestDigest(id), result: '{"s":"in-flight","until":9}' },
  statements: [],
});

/**
 * Runs `count` calls with at most 64 in flight (the store's own queue bound), resolving when all answered. Answers are
 * COUNTED: re-filtering the answer list on every answer was ~50 M visits and ~10k throw-away arrays on the very thread
 * whose slices the 10k-caller test measures (no change in the measured slices locally; it is simply not needed).
 */
async function pump(db: WorkerDb, count: number, make: (i: number) => ReturnType<typeof stamp>) {
  const answers: Awaited<ReturnType<WorkerDb['mutate']>>[] = [];
  let next = 0;
  let answered = 0;
  await new Promise<void>(resolve => {
    const fill = (): void => {
      while (db.inflight() < 64 && next < count) {
        const index = next++;
        void db.mutate(make(index)).then(answer => {
          answers[index] = answer;
          answered += 1;
          if (answered === count) resolve();
          else fill();
        });
      }
    };
    fill();
  });
  return answers;
}

describe('per-caller caps on a real worker thread', () => {
  test('10,000 callers hold one id each; one caller hammered to its cap is 429 alone, the 10,001st caller is unaffected, the main thread never waits', async () => {
    const r = await start();
    const db = await r.open();
    const callers = await pump(db, 10_000, i => stamp(`ferret:f${i}`, 'first'));
    expect(callers.every(answer => answer.ok)).toBe(true);
    const hog = await pump(db, ONCE_CAPS.ferret.rows + 5, i => stamp('ferret:hog', `id-${i}`));
    expect(hog.filter(answer => answer.ok)).toHaveLength(ONCE_CAPS.ferret.rows);
    const refused = hog.filter(answer => !answer.ok);
    expect(refused).toHaveLength(5);
    expect(refused[0]).toMatchObject({ ok: false, error: { kind: 'caller-full', caller: 'ferret:hog' } });
    // An id the hog already holds still replays; a different caller is untouched; so is a person.
    expect(await db.mutate(stamp('ferret:hog', 'id-0'))).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await db.mutate(stamp('ferret:f10001', 'first'))).toMatchObject({ ok: true, value: { replayed: false } });
    expect(await db.mutate(stamp('device:phone', 'first'))).toMatchObject({ ok: true, value: { replayed: false } });
    const slices = r.slices.map(slice => slice.ms);
    const long = slices.filter(ms => ms > LONG_SLICE_MS);
    console.log(
      `10k-caller cap test: ${slices.length} main-thread slices, p50 ${quantile(slices, 0.5).toFixed(4)} p99 ${quantile(slices, 0.99).toFixed(4)} p99.9 ${quantile(slices, 0.999).toFixed(4)} max ${Math.max(...slices).toFixed(2)} ms, over ${LONG_SLICE_MS} ms: ${long.length} [${long.map(ms => ms.toFixed(1)).join(', ')}]`,
    );
    // WHY 5 ms (G): this proves "the main thread never waits on the worker". A main thread that blocked on the worker
    // would show slices of a worker round trip (tens of ms and up, bounded only by the 2,000 ms deadline), which the
    // p99.9 bound catches (and the count of long slices below). A post or a decode is a µs-scale slice, but a shared CI runner can steal the core
    // for a millisecond at a time (p99.9 read 1.0158 ms on a GitHub runner, run 48555533769), so a 1 ms real-time bound
    // was a flake by design. 5 ms keeps the p99.9 a small multiple of a post and far below a blocked wait.
    //
    // WHY A COUNT, NOT A MAX (measured 2026-12-17). Over 274 Integration Shards (b) runs the largest slice was ~8 ms at the
    // median and under 24 ms in 270 of them, but 4 runs had ONE slice of 224-545 ms while their p99.9 stayed under 0.9 ms: one
    // message of ~28k that the runner (five test groups on one 8x16) or a collection took the core from. A wait on the worker
    // is a property of the code path, so it shows on every message that takes it, not on one of 28k; a single wall-clock
    // outlier is the machine. So the p99.9 above carries "never waits", and this bounds how many slices may be long.
    expect(quantile(slices, 0.999)).toBeLessThanOrEqual(5);
    expect(long.length).toBeLessThanOrEqual(MAX_LONG_SLICES);
  }, 120_000);
});

describe('exactly once across a crash, on a real worker thread', () => {
  test('via the store: a burst killed mid-way and retried with the same ids applies every effect exactly once', async () => {
    const r = await start();
    const db = await r.open({ deadlineMs: 4_000 });
    const total = 300;
    const send = async (i: number) =>
      await db.mutate({
        request: { caller: 'ferret:f1', requestId: `id-${i}`, digest: requestDigest(i), result: `${i}` },
        statements: [{ sql: 'INSERT INTO cards (id, title) VALUES (?, ?)', params: [i, `t${i}`] }],
      });
    const first = Promise.all(Array.from({ length: 60 }, (_, i) => send(i)));
    await r.handles[0]?.terminate(); // the worker dies with calls in flight: some committed, some not
    const answers = await first;
    // Retry EVERYTHING that was not answered ok, and then the rest of the work, all under the same ids.
    for (let i = 0; i < total; i += 1) {
      const known = i < 60 ? answers[i] : undefined;
      if (known?.ok === true) continue;
      const again = await send(i);
      expect(again.ok).toBe(true);
    }
    // And a blind resend of an id that did commit applies nothing a second time.
    for (let i = 0; i < 60; i += 1) expect(await send(i)).toMatchObject({ ok: true, value: { replayed: true } });
    const cards = await db.read<{ n: number }>('SELECT count(*) AS n FROM cards');
    const rows = await db.read<{ n: number }>('SELECT count(*) AS n FROM requests');
    expect(cards).toEqual({ ok: true, value: [{ n: total }] });
    expect(rows).toEqual({ ok: true, value: [{ n: total }] });
  }, 60_000);

  test('via the kernel: a receipt left in-flight by a daemon that died is 409 outcome_unknown after the file is opened again, and the effect is never rerun', async () => {
    const r = await start();
    const db = await r.open();
    let effects = 0;
    const request = (): ApiRequest => ({
      method: 'POST',
      path: '/v1/x',
      query: queryFrom([]),
      headers: headersFrom({ 'x-fy-request-id': 'crash-1' }),
      arrival: localArrival(true),
      text: async () => '{"a":1}',
    });
    const input = {
      route: 'POST /v1/x',
      caller: 'host',
      idempotent: { via: 'kernel' as const, reconcile: 'GET /v1/x' },
    };
    const before = new ExactlyOnce({ db: async () => db, nowMs: () => Date.now(), after: setTimer });
    // The effect runs and the process dies before its answer is settled: the handler never returns.
    void before.serve({ ...input, request: request() }, async () => {
      effects += 1;
      return await new Promise(() => undefined);
    });
    await until(() => effects === 1);
    await db.close();
    const home = r.home;
    // "Restart": the same file on a new worker, a new ExactlyOnce with nothing in memory.
    const reopened = await start(home);
    const db2 = await reopened.open();
    const after = new ExactlyOnce({ db: async () => db2, nowMs: () => Date.now(), after: setTimer });
    const retry = await after.serve({ ...input, request: request() }, async () => {
      effects += 1;
      return jsonResponse({ ok: true });
    });
    expect(retry.status).toBe(409);
    expect(JSON.parse(retry.body)).toMatchObject({ code: 'outcome_unknown', reconcile: 'GET /v1/x' });
    expect(effects).toBe(1);
  }, 30_000);
});

function setTimer(ms: number, fn: () => void): () => void {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
}

async function until(ready: () => boolean, ms = 4_000): Promise<void> {
  const stop = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > stop) throw new Error('timed out waiting');
    await Bun.sleep(2);
  }
}
