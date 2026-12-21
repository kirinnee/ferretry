import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';

const NOW = '2026-12-18T00:00:00.000Z';
const CUTOFF = '2026-12-11T00:00:00.000Z';
let rig: AsksRig;
let loops: 'ok' | 'throws' | 'off' = 'ok';
let board: 'ok' | 'throws' = 'ok';
const running = new Set<string>();
const failing = new Set<string>();
let tick = 0;
const clock = () => {
  tick += 1;
  return new Date(Date.parse(NOW) + tick * 1000).toISOString();
};
const make = () =>
  new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: clock },
    publish: { changed: () => undefined },
    activity: ((key: string) =>
      key === 'board'
        ? {
            runningOn: async (topic: string) => {
              if (board === 'throws' || failing.has(topic)) throw new Error('board is upgrading');
              return running.has(topic) ? 1 : 0;
            },
          }
        : loops === 'off'
          ? 'unavailable'
          : {
              active: async () => {
                if (loops === 'throws') throw new Error('loops restarting');
                return [];
              },
            }) as never,
  });
beforeAll(async () => {
  rig = await asksRig({ now: clock });
});
afterAll(async () => await rig.dispose());

const num = (id: string) => Number(id.slice(1));
const marked = async () =>
  await rig
    .db()
    .read<{ ask_id: number }>('SELECT ask_id FROM ask_objects WHERE verify_pending IS NOT NULL ORDER BY ask_id', []);
const ids = (r: { ok: boolean; value?: readonly { ask_id: number }[] }) => (r.value ?? []).map(row => row.ask_id);
const reopenNotes = async (id: string) =>
  await rig
    .db()
    .read<{ text: string }>("SELECT text FROM ask_messages WHERE ask_id = ? AND text LIKE 'Topic reopened%'", [
      num(id),
    ]);
const archived = async (title: string, requestId: string) => {
  loops = 'ok';
  board = 'ok';
  failing.clear();
  running.clear();
  const topics = make();
  const t = await topics.createTopic(
    'asks',
    { topic: { title, premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId },
  );
  await write(rig, [
    { sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?', params: ['2026-12-01T00:00:00.000Z', num(t.id)] },
  ]);
  expect(await topics.archiveTopic(t.id, CUTOFF)).toBe('archived');
  return t.id;
};
const stateOf = async (id: string) => (await make().readTopic(id as never, { existing: false }))?.state;

for (const [label, set] of [
  ['Loops read throws', () => (loops = 'throws')],
  ['Loops is off', () => (loops = 'off')],
  ['Board read throws', () => (board = 'throws')],
] as const) {
  test(`touch of an idle archived topic while ${label} leaves it archived and marked; a reconcile then clears the mark or reopens it`, async () => {
    const id = await archived(`Idle ${label}`, `r11-${label.replaceAll(' ', '-')}`);
    const version = await rig.db().read('SELECT version, closed_at FROM asks WHERE id = ?', [num(id)]);
    set();
    await make().touch(id as never);
    expect(await stateOf(id)).toBe('archived');
    expect(await reopenNotes(id)).toMatchObject({ ok: true, value: [] });
    expect(await rig.db().read('SELECT version, closed_at FROM asks WHERE id = ?', [num(id)])).toEqual(version);
    expect(ids(await marked())).toContain(num(id));
    // The owners are back and nothing runs: the mark clears and the topic stays archived.
    loops = 'ok';
    board = 'ok';
    await make().reconcileArchivedTopics();
    expect(ids(await marked())).not.toContain(num(id));
    expect(await stateOf(id)).toBe('archived');
    expect(await reopenNotes(id)).toMatchObject({ ok: true, value: [] });
    // A second unreadable touch marks it again (a fresh owed read, not a replay of the cleared one).
    set();
    await make().touch(id as never);
    expect(ids(await marked())).toContain(num(id));
    loops = 'ok';
    board = 'ok';
    await make().reconcileArchivedTopics();
  });

  test(`touch of an archived topic with real work while ${label}: archived and marked, then the next reconcile reopens it`, async () => {
    const id = await archived(`Busy ${label}`, `r11-busy-${label.replaceAll(' ', '-')}`);
    set();
    await make().touch(id as never);
    expect(await stateOf(id)).toBe('archived');
    expect(ids(await marked())).toContain(num(id));
    loops = 'ok';
    board = 'ok';
    running.add(id);
    await make().reconcileArchivedTopics();
    expect(await stateOf(id)).toBe('open');
    expect(ids(await marked())).not.toContain(num(id));
    expect(await reopenNotes(id)).toMatchObject({ ok: true, value: [{ text: 'Topic reopened: it still has work.' }] });
  });
}

test('touch wakes an archived topic only on a busy answer', async () => {
  const id = await archived('Busy touch', 'r11-busy-touch');
  running.add(id);
  await make().touch(id as never);
  expect(await stateOf(id)).toBe('open');
});

test('a topic whose read keeps failing does not starve the marked topics after it', async () => {
  const first = await archived('Starve first', 'r11-starve-1');
  const second = await archived('Starve second', 'r11-starve-2');
  const third = await archived('Starve third', 'r11-starve-3');
  await write(rig, [
    {
      sql: 'UPDATE ask_objects SET verify_pending = ? WHERE ask_id IN (?, ?, ?)',
      params: ['2026-12-18T00:00:01.000Z', num(first), num(second), num(third)],
    },
  ]);
  failing.add(first);
  running.add(third);
  await make().reconcileArchivedTopics();
  // The first stays archived and marked; the second is cleared; the third (real work) is open again.
  expect(await stateOf(first)).toBe('archived');
  expect(ids(await marked())).toContain(num(first));
  expect(ids(await marked())).not.toContain(num(second));
  expect(await stateOf(second)).toBe('archived');
  expect(await stateOf(third)).toBe('open');
  failing.clear();
  await make().reconcileArchivedTopics();
  expect(ids(await marked())).not.toContain(num(first));
});
