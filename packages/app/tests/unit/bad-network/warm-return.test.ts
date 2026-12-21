/** THE WARM-RETURN CELL'S ARITHMETIC: whether the held chat was drawn before the live read, and the table a run is read from. */
import { describe, expect, test } from 'bun:test';
import type { RouteEntry, SocketMark } from '../../realworld/bad-network/phases.ts';
import type { ProfileResults } from '../../realworld/bad-network/results.ts';
import {
  describeOrder,
  describeSockets,
  paintedFrom,
  currentConfirmedAt,
  warmKeys,
} from '../../realworld/bad-network/warm-return.ts';
import { renderWarmRoutes, renderWarmTable } from '../../realworld/bad-network/warm-tables.ts';

const TAIL = 'GET /v1/ferrets/:ferretId/conversation-rows';
const answer = (route: string, endedAt: number): RouteEntry => ({
  route,
  startedAt: endedAt - 5,
  endedAt,
  status: 200,
  bytes: 1,
});

describe('was the held chat drawn from the held copy', () => {
  test('a stale sync snapshot mark proves the first drawn marker was held', () => {
    expect(paintedFrom(1000, true)).toStartWith('held (drawn with');
  });
  test('without a stale mark the source is not claimed as held', () => {
    expect(paintedFrom(2000, false)).toStartWith('not shown to be held');
  });
  test('without an observed provenance no held source is claimed', () => {
    expect(paintedFrom(1000, undefined)).toStartWith('not shown to be held');
  });
  test('never drawn is said so', () => {
    expect(paintedFrom(undefined, undefined)).toBe('the held chat was never drawn');
  });
});

describe('the warm-return table', () => {
  const cells = (n: number, ms: number): ProfileResults => ({
    [`warmPaintN${n}`]: { kind: 'ms', values: [ms], failures: [] },
    [`warmFromN${n}`]: {
      kind: 'text',
      values: ['held (drawn before the daemon answered the chat tail read)'],
      failures: [],
    },
    [`warmLastN${n}`]: { kind: 'ms', values: [], failures: ['0 of 1 new messages drawn 30 s after the page opened'] },
    [`warmRoutesN${n}`]: { kind: 'text', values: [`${TAIL} 52 KB ×1`], failures: [] },
  });
  const run = { clean: { ...cells(1, 700), ...cells(5, 900) } };

  test('one row per profile and N, and a failed run says why in its cell', () => {
    const table = renderWarmTable(run);
    expect(table.split('\n').filter(line => line.startsWith('| clean'))).toHaveLength(2);
    expect(table).toContain('failed (0 of 1 new messages drawn 30 s after the page opened)');
    expect(table).toContain('700 ms median / 700 ms worst (1 runs)');
  });
  test('the routes table names the route that spent the bytes', () => {
    expect(renderWarmRoutes(run)).toContain(`${TAIL} 52 KB ×1`);
  });
  test('every N has the same keys, so a table row can be read for either', () => {
    expect(warmKeys(1).map(([key]) => key.replace('N1', ''))).toEqual(
      warmKeys(5).map(([key]) => key.replace('N5', '')),
    );
  });
});

describe('what the page’s sockets had done', () => {
  const mark = (createdAt: number, firstFrameAt: number | undefined, bytes: number, closedAt?: number): SocketMark => ({
    createdAt,
    firstFrameAt,
    closedAt,
    bytes,
  });
  test('counts dialled, heard from and closed sockets and the frame bytes at that moment', () => {
    const text = describeSockets(
      [mark(1100, 1500, 300, 1900), mark(1200, undefined, 0), mark(5000, 5100, 99)],
      1000,
      2000,
    );
    expect(text).toBe('2 sockets dialled, 1 heard from (first at 500 ms), 1 closed, 300 B of frames received');
  });
  test('a transport that delivered nothing says so (the answer for a link no route is ever answered on)', () => {
    expect(describeSockets([mark(1100, undefined, 0)], 1000, 9000)).toBe(
      '1 sockets dialled, 0 heard from, 0 closed, 0 B of frames received',
    );
  });
});

describe('which route answered when', () => {
  test('lists each route once, in the order the daemon first answered it, with its seconds and answers', () => {
    const routes = [
      answer('GET /v1/grants', 3500),
      answer(TAIL, 2100),
      answer('GET /v1/plugins', 900),
      answer('GET /v1/grants', 4000),
    ];
    expect(describeOrder(routes, 0)).toBe(
      'plugins 0.9 s (1 KB); ferrets/:ferretId/conversation-rows 2.1 s (1 KB); grants 3.5 s (1 KB ×2)',
    );
  });
  test('says so when nothing was answered', () => {
    expect(describeOrder([], 0)).toBe('no request answered');
  });
  test('the drawn conversation confirmation time is relative to navigation, or absent if not observed', () => {
    expect(currentConfirmedAt(7000, 1000)).toBe(6000);
    expect(currentConfirmedAt(undefined, 0)).toBeUndefined();
  });
});
