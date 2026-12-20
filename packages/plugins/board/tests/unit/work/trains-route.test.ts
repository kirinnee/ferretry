import { describe, expect, test } from 'bun:test';
import { workTrainsRoutes } from '../../../daemon/routes/work-trains.ts';

const AT = '2026-12-20T10:00:00.000Z';

describe('GET /v1/board/work/trains', () => {
  test('answers what the read says', async () => {
    const report = { at: AT, cap: 12, unreadable: [], trains: [], held: [] };
    const routes = workTrainsRoutes({ read: async () => report });
    const response = await routes['GET /v1/board/work/trains']({} as never);
    expect(JSON.parse(String((response as { body?: unknown }).body))).toEqual(report);
  });

  test('a read that drifts from the wire shape is an error, never a shape a reader meets', async () => {
    const routes = workTrainsRoutes({ read: async () => ({ at: AT, cap: 12, trains: 'nope', held: [] }) });
    await expect(routes['GET /v1/board/work/trains']({} as never)).rejects.toThrow();
  });
});
