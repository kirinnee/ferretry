import { afterAll, expect, test } from 'bun:test';
import {
  planDueRequests,
  planKeyed,
  planLastPush,
  planOpenRequests,
  planStuckRequests,
} from '../../../../daemon/lib/requests/statements.ts';
import { human, jsonBody } from '../../../unit/daemon/routes/support.ts';
import { CHOICE, GOT_IT, minutes, requestsRig } from '../../../unit/daemon/requests/support.ts';

const r = await requestsRig();
afterAll(async () => await r.dispose());

const planOf = async (sql: string, params: readonly unknown[]): Promise<string[]> => {
  const answered = await r.rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!answered.ok) throw new Error(`explain failed: ${answered.error.kind}`);
  return answered.value.map(row => row.detail);
};
const scans = (plan: readonly string[]): string[] =>
  plan.filter(
    line => /^SCAN (?!\(subquery|.*subquery)/u.test(line) && !/^SCAN [a-z_]+ USING (COVERING )?INDEX/u.test(line),
  );

test('the Requests’ reads and the sweep walk only their indexes', async () => {
  const shapes = [
    planKeyed('k', '2999-01-01T00:00:00.000Z'),
    planKeyed('k', '2999-01-01T00:00:00.000Z', 'part'),
    planKeyed('k', '2999-01-01T00:00:00.000Z', 'holder'),
    planStuckRequests('2999-01-01T00:00:00.000Z', 10),
    planOpenRequests(200),
    planDueRequests('2999-01-01T00:00:00.000Z', 200),
    planLastPush('k'),
  ];
  for (const shape of shapes) expect(scans(await planOf(shape.sql, shape.params as unknown[]))).toEqual([]);
  expect((await planOf(planKeyed('k', 'x').sql, ['k', 'x'])).join('\n')).toContain('ask_requests_problem');
  expect((await planOf(planKeyed('k', 'x', 'part').sql, ['k', 'x'])).join('\n')).toContain('ask_requests_problem');
  expect((await planOf(planOpenRequests(1).sql, [1])).join('\n')).toContain('ask_requests_stack');
  expect((await planOf(planDueRequests('x', 1).sql, ['x', 1])).join('\n')).toContain('ask_requests_expiry');
  expect((await planOf(planStuckRequests('x', 1).sql, ['x', 1])).join('\n')).toContain('ask_requests_expiry');
});

test('a Request, its expiry and an agenda written before the fields all read back through the routes, and survive a restart', async () => {
  const old = jsonBody(
    await r.send('POST', '/v1/topics', human, { topic: { title: 'Before', premise: 'P', tabs: [] } }),
  ) as { id: string };
  const oldAgenda = jsonBody(
    await r.send('POST', '/v1/agendas', human, {
      agenda: { title: 'Asked before requests', topic: old.id, premise: 'P', whereWeAre: 'W', rounds: [GOT_IT] },
    }),
  ) as { id: string };
  const made = await r.requests.raise(
    'warden',
    {
      title: 'Disk full',
      premise: 'Ferrets are paused.',
      round: CHOICE,
      request: {
        expiresAt: r.iso(minutes(20)),
        default: 'deny',
        problemKey: 'disk:/',
        cause: 'disk-full',
        yes: ['allow'],
      },
    },
    { requestId: 'store-1' },
  );
  r.at += minutes(21);
  await r.requests.expireDue();
  await r.restart();
  expect(await r.requests.expireDue()).toBe(0);

  const read = async (id: string) =>
    jsonBody(await r.send('GET', `/v1/agendas/${id}`, human)) as never as Record<string, unknown>;
  expect('request' in (await read(oldAgenda.id))).toBe(false);
  expect(await read(made.id)).toMatchObject({
    state: 'open',
    request: { place: 'inbox', default: 'deny', expired: { default: 'deny' }, pushUntil: r.iso(-minutes(1)) },
  });
  const stack = jsonBody(await r.send('GET', '/v1/requests', human)) as { rows: { id: string }[] };
  expect(stack.rows.map(row => row.id)).not.toContain(made.id);
});
