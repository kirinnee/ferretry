import { describe, expect, test } from 'bun:test';
import { LOG_PAGE_MAX_BYTES } from '../../../contract/index.ts';
import { read, readerOver, resultLine, userLine, walk } from '../../support/log-page-rig.ts';

/**
 * THE WIRE-BUDGET COUNTER for the conversation's log page (run by `scripts/ci/counter-gates.sh`).
 *
 * `GET /v1/ferrets/:ferretId/log-page` has a byte budget (`LOG_PAGE_MAX_BYTES`), but a budget nothing measures drifts:
 * a later change can grow an answer past it while every ordinary test still passes. This drives the real route over a
 * long transcript with multi-hundred-KB tool results, once for the tail and once for an older page, and counts the
 * JSON bytes that would leave the socket. It reads no clock, so a slow runner cannot fail it.
 * The detailed cases of the budget itself (one huge record, secrets at the cut) are `log-page-byte-budget-route.test.ts`.
 */

/** The MiB budget, written out on purpose: a counter that compared with the constant a change just raised would pass. */
const ANSWER_BUDGET_BYTES = 1_048_576;

const bytes = (text: string): number => Buffer.byteLength(text);

/** 300 records; every 10th is a 300 KB tool result, so the transcript is about 9 MB: nine times one page. */
const RECORDS = 300;
const BIG_EVERY = 10;
const BIG_BYTES = 300_000;
const transcript = Array.from({ length: RECORDS }, (_, index) =>
  index % BIG_EVERY === 0
    ? resultLine(index + 1, `${'y'.repeat(BIG_BYTES)}#${String(index)}`)
    : userLine(index + 1, `a short message ${String(index)}`),
);

describe('the log page wire budget', () => {
  test('the page byte bound is still within the budget', () => {
    expect(LOG_PAGE_MAX_BYTES).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });

  const routes = readerOver(transcript);

  test('the tail of a large transcript is within the byte budget', async () => {
    // Act
    const { body, page } = await read(routes, { limit: '2000' });

    // Assert — the page is a real page (many records) and an older one is left to ask for.
    expect(bytes(body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
    expect(page.offsets?.length).toBeGreaterThan(1);
    expect(page.start).toBeGreaterThan(0);
  });

  test('an older page is within the byte budget too, and meets the tail with no gap', async () => {
    // Arrange
    const tail = await read(routes, { limit: '2000' });
    const every = (await walk(routes)).flatMap(({ page }) => page.offsets ?? []).sort((x, y) => x - y);

    // Act
    const older = await read(routes, { limit: '2000', before: String(tail.page.start) });

    // Assert — the older page's newest record is the very record before the tail's first one: nothing lies between.
    expect(bytes(older.body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
    const newest = older.page.offsets?.at(-1) as number;
    expect(every[every.indexOf(newest) + 1]).toBe(tail.page.start);
  });

  test('walking the whole transcript meets every record once, every page within the budget', async () => {
    // Act
    const pages = await walk(routes);

    // Assert
    for (const { body } of pages) expect(bytes(body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
    const offsets = pages.flatMap(({ page }) => page.offsets ?? []);
    expect(offsets).toHaveLength(RECORDS);
    expect(new Set(offsets).size).toBe(RECORDS);
    expect(pages.at(-1)?.page.start).toBe(0);
  });
});
