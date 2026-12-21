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
const call = (id = 'F3', query = '', identity: object = {}) =>
  ({
    params: new Map([['taskId', id]]),
    request: { query: new Map([...new URLSearchParams(query)].map(([key, value]) => [key, [value]])) },
    ...identity,
  }) as never;
describe('authenticated join read route', () => {
  test('R5: derives lead and owner marks from server credentials, never source query data', async () => {
    const calls: unknown[] = [];
    const route = workJoinRoutes({
      read: async (...args) => {
        calls.push(args);
        return report;
      },
    })['GET /v1/board/work/join/:taskId'];
    const response = await route(
      call('F3', '?replaces=F1,F2&reason=new%20goal&source=owner', {
        credential: { tokenClass: 'ferret', ferret: 'lead' },
      }),
    );
    expect(JSON.parse(String((response as { body: string }).body))).toEqual(report);
    await route(call('F3', '?replaces=F1', { actor: 'admin-cli' }));
    await route(call());
    expect(calls).toEqual([
      ['F3', ['F1', 'F2'], 'new goal', { kind: 'ferret', ferret: 'lead' }],
      ['F3', ['F1'], undefined, { kind: 'owner', via: 'admin-token' }],
      ['F3', [], undefined, undefined],
    ]);
    await expect(route(call('F3', '?replaces=F1&source=owner'))).rejects.toMatchObject({ status: 403 });
  });
  test('refuses bad ids/reasons before identity parsing, and rejects response drift', async () => {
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
    ])
      await expect(route(call(id, query))).rejects.toMatchObject({ status: 400 });
    const invalid = workJoinRoutes({ read: async () => ({ ...report, extra: true }) })[
      'GET /v1/board/work/join/:taskId'
    ];
    await expect(invalid(call())).rejects.toThrow();
  });
});
