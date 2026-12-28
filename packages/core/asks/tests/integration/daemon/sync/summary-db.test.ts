import { afterAll, expect, test } from 'bun:test';
import { AGENDA_COUNT_SQL, AsksSummaryDb } from '../../../../daemon/adapters/store/summary-db.ts';
import { AgendaSummarySource, AGENDA_OBJECT } from '../../../../daemon/lib/sync/agenda-summary.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { countsOf } from '../../../../app/features/home/use-question-count.ts';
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

test("the first page counts only the owner's QUESTIONS: a card, a sign-in task, a permission and a notice are other kinds", async () => {
  const owned = rig.service().view('plugin-b');
  const draft = (kind: string, n: number) => ({
    kind,
    title: `Q ${kind} ${n}`,
    why: `why ${n}`,
    raisedBy: 'daemon' as const,
  });
  const forms = [{ id: '1', type: 'text', label: 'Which?' }];
  clock = '2027-02-01T00:00:00.000Z';
  const raise = async (n: number, input: Record<string, unknown>) =>
    await owned.raise({ ...draft(String(input.kind), n), ...input } as never, { requestId: `owner-${n}` });
  await raise(1, { kind: 'form', fields: forms });
  await raise(2, { kind: 'reply' });
  await raise(3, { kind: 'yesno' });
  await raise(4, { kind: 'permission' });
  await raise(5, { kind: 'task' });
  await raise(6, { kind: 'notice' });
  // A login that ended: stored as a notice, and a request all the same.
  await rig
    .service()
    .view('logins')
    .raise(draft('notice', 7) as never, { requestId: 'owner-7', raiseKey: 'logins.login-ended:box:1' as never });
  // What an older build made beside a request: a small agenda of its own.
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => clock },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  await topics.oneOff('plugin-b', {
    key: 'plugin-b.approval:1',
    title: 'Approve',
    premise: 'It waits',
    after: 'It closes',
  });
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
  const page = source.snapshot(AGENDA_OBJECT, 10_000)?.page as { kinds: Record<string, number> };
  // Conversation raises a question as a form (or a reply when no form holds it); a prompt it stopped at is a task.
  expect(page.kinds).toMatchObject({ form: 1, reply: 1, yesno: 3, permission: 1, task: 1, notice: 2, oneoff: 2 });
  // What the first page makes of it: questions (form, reply, yesno here) and the other asks that are not notices (a prompt a
  // ferret stopped at is `task`, a permission is `permission`): never 0 while those wait.
  expect(countsOf({ owner: 10, kinds: page.kinds })).toEqual({ questions: 5, others: 2, oneOffs: 2 });
});
