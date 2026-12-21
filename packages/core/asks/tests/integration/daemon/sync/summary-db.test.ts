import { afterAll, expect, test } from 'bun:test';
import { AGENDA_COUNT_SQL, AsksSummaryDb } from '../../../../daemon/adapters/store/summary-db.ts';
import { AgendaSummarySource, AGENDA_OBJECT } from '../../../../daemon/lib/sync/agenda-summary.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

let clock = '2026-12-01T00:00:00.000Z';
const rig = await asksRig({ now: () => clock });
afterAll(async () => await rig.dispose());

const api = rig.service().view('plugin-a');

test('an empty agenda counts nothing', async () => {
  expect(await new AsksSummaryDb(rig.store()).count(clock)).toEqual([]);
});

test('open asks are counted by kind and by who they wait on; closed ones are not counted', async () => {
  const raise = async (n: number, kind: 'yesno' | 'notice') =>
    await api.raise({ kind, title: `Ask ${n}`, why: `why ${n}`, raisedBy: 'daemon' }, { requestId: `raise-${n}` });
  clock = '2026-12-01T00:00:00.000Z';
  await raise(1, 'yesno');
  clock = '2026-12-02T00:00:00.000Z';
  await raise(2, 'yesno');
  clock = '2026-12-03T00:00:00.000Z';
  const third = await raise(3, 'notice');
  clock = '2026-12-04T00:00:00.000Z';
  const fourth = await raise(4, 'notice');
  const owner = rig.service().view('agenda');
  await owner.ownerAction({ action: 'dismiss', ask: fourth }, { requestId: 'dismiss-4', by: 'host' });
  await owner.ownerAction(
    { action: 'snooze', ask: third, until: '2026-12-30T00:00:00.000Z' as never },
    { requestId: 'snooze-3', by: 'host' },
  );

  const rows = [...(await new AsksSummaryDb(rig.store()).count(clock))].sort((a, b) => a.kind.localeCompare(b.kind));
  expect(rows.map(({ kind, waiting, n }) => ({ kind, waiting, n }))).toEqual([
    { kind: 'notice', waiting: 'snoozed', n: 1 },
    { kind: 'yesno', waiting: 'owner', n: 2 },
  ]);
  expect(rows.find(row => row.kind === 'yesno')?.newest).toBe('2026-12-02T00:00:00.000Z');
});

test("a snooze that has run out counts as the owner's again, with no wake job needed", async () => {
  const rows = await new AsksSummaryDb(rig.store()).count('2027-01-01T00:00:00.000Z');
  expect(
    rows.map(({ kind, waiting, n }) => ({ kind, waiting, n })).sort((a, b) => a.kind.localeCompare(b.kind)),
  ).toEqual([
    { kind: 'notice', waiting: 'owner', n: 1 },
    { kind: 'yesno', waiting: 'owner', n: 2 },
  ]);
});

test('the statement searches the open range of a state index, never scans the table', async () => {
  const plan = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${AGENDA_COUNT_SQL}`, [clock]);
  if (!plan.ok) throw new Error(plan.error.kind);
  const detail = plan.value.map(row => row.detail).join(' | ');
  expect(detail).toMatch(/SEARCH asks USING (COVERING )?INDEX asks_\w+ \(state=\?\)/u);
  expect(detail).not.toMatch(/SCAN asks/u);
});

test("the source reads the real database: counts the owner's device is told", async () => {
  const source = new AgendaSummarySource({
    count: async () => await new AsksSummaryDb(rig.store()).count(clock),
    epoch: 1,
    after: () => undefined,
    defer: run => run(),
    warn: message => {
      throw new Error(message);
    },
  });
  await source.load();
  expect(source.snapshot(AGENDA_OBJECT, 10_000)?.page).toMatchObject({ owner: 2, snoozed: 1, kinds: { yesno: 2 } });
});
