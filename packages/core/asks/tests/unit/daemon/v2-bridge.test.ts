import { expect, test } from 'bun:test';
import { AskForbiddenError, type AskRef } from '../../../contract/v2/index.ts';
import { asksV2Conformance, sampleRaise } from '../../../contract/testing/v2.ts';
import { asksPort } from '../../../daemon/adapters/asks-port.ts';
import { v2Bridge } from '../../../daemon/adapters/v2-bridge.ts';
import { agendaService } from './routes/support.ts';

const fresh = () => {
  const agenda = agendaService();
  const asks = asksPort(agenda, { ferrets: async () => ['s1'] }, () => 'unavailable');
  const bridge = v2Bridge({ asks, agenda, now: () => '2026-12-08T12:00:00.000Z' });
  return { agenda, bridge };
};

asksV2Conformance("v2 bridge over today's engine", () => ({
  api: fresh().bridge('bridge-test'),
  input: (n, extra) => sampleRaise(n, { from: 's1', ...extra }),
}));

test('ids are machine-wide and stable across reads', async () => {
  const { bridge } = fresh();
  const api = bridge('bridge-test');
  const input = (n: number) => sampleRaise(n, { from: 's1' });
  const a = await api.raise(input(1), { requestId: 'r1' });
  const b = await api.raise(input(2), { requestId: 'r2' });
  expect([String(a), String(b)]).toEqual(['A1', 'A2']);
  expect((await api.find({})).rows.map(row => String(row.id))).toEqual(['A2', 'A1']);
  expect(String((await api.show(a))?.id)).toBe('A1');
});

test('a plugin view cannot answer or snooze; the owner (host) can', async () => {
  const { bridge } = fresh();
  const api = bridge('plugin:board');
  const ref = await api.raise(sampleRaise(1, { from: 's1', kind: 'permission' }), { requestId: 'r1' });
  await expect(api.answer(ref, { effect: 'approve' }, { requestId: 'a1' })).rejects.toBeInstanceOf(AskForbiddenError);
  await expect(
    api.snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 's1' }),
  ).rejects.toBeInstanceOf(AskForbiddenError);
  await api.answer(ref, { effect: 'approve' }, { requestId: 'a2', by: 'host' });
  await api.answer(ref, { effect: 'approve' }, { requestId: 'a2', by: 'host' });
  const full = await api.show(ref as AskRef);
  expect(full?.state).toBe('answered');
  expect((await api.find({ in: 'me' })).rows).toHaveLength(0);
});
