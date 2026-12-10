/**
 * CORE-4c-5: `GET /v1/ferrets/:ferretId/events` masks a page of large strings through the sliced `textAsync`: the event loop
 * keeps ticking while 1.8 million characters are masked. Cap (D): a journal record is 1 MiB (`MAX_JOURNAL_RECORD_BYTES`,
 * `lib/storage/journal.ts`), no per-string cap. The stand-in Vault spends 50 ns per character (the real keyed matcher on a
 * flood of key prefixes, M, `core/vault/tests/perf/.../async-masks.test.ts`) in one block by `text`, in 16 KiB pieces by
 * `textAsync`. The whole route's max gap is NOT asserted: reading and parsing the journal page holds the thread ~85 ms on its
 * own (M, with the masking cost set to 0), which this row does not touch.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import type { TestHost } from '@ferretry/kernel/testing';
import { FerretHistoryFiles } from '../../../contract/index.ts';
import { host, record } from '../../unit/daemon/ferrets/route-fixture.ts';

let open: TestHost | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

const SECRET = 'hunter2-event-secret';
const COST_MS_PER_1000_CHARS = 0.05;
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const burn = (characters: number): void => {
  const until = performance.now() + (COST_MS_PER_1000_CHARS * characters) / 1000;
  while (performance.now() < until);
};
const bigText = (size: number): string =>
  `a line of the event ${SECRET} and its words\n`.repeat(Math.ceil(size / 43)).slice(0, size);

function slicedRedaction(calls: { sync: number[]; sliced: number[] }): Redaction {
  const scope: RedactionScope = {
    text: text => {
      calls.sync.push(text.length);
      burn(text.length);
      return star(text);
    },
    textAsync: async text => {
      calls.sliced.push(text.length);
      for (let at = 0; at < text.length; at += 16_384) {
        burn(Math.min(16_384, text.length - at));
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
}

const line = (sequence: number, data: unknown) =>
  JSON.stringify({
    format: 1,
    schemaVersion: 1,
    sequence,
    sessionId: 'wren',
    time: `2026-11-16T10:00:0${sequence}.000Z`,
    type: 'lifecycle',
    data,
  });

describe('the per-ferret events read masks without holding the main thread', () => {
  test('a page of three 600,000-character strings: the event loop keeps ticking while they are masked', async () => {
    const calls = { sync: [] as number[], sliced: [] as number[] };
    const first = await host([record('wren')], { redaction: slicedRedaction(calls) });
    first
      .state('ferrets')
      .plant(FerretHistoryFiles, [1, 2, 3].map(n => `${line(n, { note: bigText(600_000) })}\n`).join(''), 'wren');
    open = await first.restart();
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 1);
    last = performance.now();
    const response = await open.request('GET', '/v1/ferrets/wren/events');
    maxGap = Math.max(maxGap, performance.now() - last);
    clearInterval(timer);
    console.log(`events 3 x 600,000 chars: max gap ${maxGap.toFixed(1)} ms (journal read included), ${ticks} ticks`);
    expect(response.status).toBe(200);
    expect(ticks).toBeGreaterThan(20);
    expect(calls.sync).toEqual([]);
    expect(calls.sliced).toEqual([600_000, 600_000, 600_000]);
  }, 60_000);
});
