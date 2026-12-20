import { describe, expect, test } from 'bun:test';
import { workJoinRoutes } from '../../../daemon/routes/work-join.ts';

const report = {
  at: '2026-12-20T10:00:00.000Z',
  intent: 'F3',
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
};
const call = (id = 'F3', query = '') =>
  ({
    params: new Map([['taskId', id]]),
    request: { query: new Map([...new URLSearchParams(query)].map(([key, value]) => [key, [value]])) },
  }) as never;

describe('the join read route', () => {
  test('should parse the path and replacement query and serve only the published shape', async () => {
    // Arrange + Act
    const calls: unknown[] = [];
    const route = workJoinRoutes({
      read: async (...args) => {
        calls.push(args);
        return report;
      },
    })['GET /v1/board/work/join/:taskId'];
    const response = await route(call('F3', '?replaces=F1,F2&reason=new%20goal'));
    // Assert
    expect(JSON.parse(String((response as { body: string }).body))).toEqual(report);
    await route(call());
    expect(calls).toEqual([
      ['F3', ['F1', 'F2'], 'new goal'],
      ['F3', [], undefined],
    ]);
  });
  test('should refuse malformed ids, blank reasons and invalid replacement ids before the read', async () => {
    // Arrange + Act
    const route = workJoinRoutes({
      read: async () => {
        throw new Error('must not read');
      },
    })['GET /v1/board/work/join/:taskId'];
    for (const [id, query] of [
      ['bad', ''],
      ['F3', '?replaces=bad'],
      ['F3', '?reason=%20'],
      ['', ''],
    ]) {
      await expect(route(call(id, query))).rejects.toMatchObject({ status: 400 });
    }
  });
  test('should reject an invalid response at the route boundary', async () => {
    // Arrange + Act
    const route = workJoinRoutes({ read: async () => ({ ...report, extra: true }) })['GET /v1/board/work/join/:taskId'];
    // Assert
    await expect(route(call())).rejects.toThrow();
  });
});
