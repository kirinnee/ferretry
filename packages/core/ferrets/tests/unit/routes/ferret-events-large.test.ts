/**
 * CORE-4c-5: `GET /v1/ferrets/:ferretId/events` masks every string of an event's data through the sliced `textAsync`, so a
 * 1 MiB string (the journal's per-record cap, D: `MAX_JOURNAL_RECORD_BYTES` in `lib/storage/journal.ts`, no per-string cap)
 * is masked through the sliced door. The stand-in Vault has both doors and records which one is asked (the timing is
 * `tests/perf/routes/ferret-events-large.test.ts`).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import type { TestHost } from '@ferretry/kernel/testing';
import { FerretHistoryFiles } from '../../../contract/index.ts';
import { host, record } from '../daemon/ferrets/route-fixture.ts';

let open: TestHost | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

const SECRET = 'hunter2-event-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
function slicedRedaction(calls: { sync: number[]; sliced: number[] }): Redaction {
  const scope: RedactionScope = {
    text: text => {
      calls.sync.push(text.length);
      return star(text);
    },
    textAsync: async text => {
      calls.sliced.push(text.length);
      for (let at = 0; at < text.length; at += 16_384) {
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

const bigText = (size: number): string =>
  `a line of the event ${SECRET} and its words\n`.repeat(Math.ceil(size / 43)).slice(0, size);

describe('the per-ferret events read masks a large string through the sliced door', () => {
  test('a 600,000-character string and nested strings: the same masks as the synchronous door, nothing synchronous asked of a large text', async () => {
    const calls = { sync: [] as number[], sliced: [] as number[] };
    const big = bigText(600_000);
    const data = { note: big, deep: { list: [`x ${SECRET}`, 7, { k: `y ${SECRET}` }] }, n: 1 };
    const first = await host([record('wren')], { redaction: slicedRedaction(calls) });
    first.state('ferrets').plant(FerretHistoryFiles, `${line(1, data)}\n`, 'wren');
    open = await first.restart();

    const response = await open.request('GET', '/v1/ferrets/wren/events');

    expect(response.status).toBe(200);
    expect(response.body).not.toContain(SECRET);
    const [event] = response.json<Array<{ data: unknown }>>();
    expect(event?.data).toEqual({
      note: star(big),
      deep: { list: [`x ${'*'.repeat(SECRET.length)}`, 7, { k: `y ${'*'.repeat(SECRET.length)}` }] },
      n: 1,
    });
    expect(calls.sync).toEqual([]);
    expect(calls.sliced).toContain(600_000);
  }, 60_000);
});
