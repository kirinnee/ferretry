import { afterAll, describe, expect, test } from 'bun:test';
import { FIND_SINCE_WINDOW } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { ask, noop, readerOf, seed, setState, write } from '../../../support/daemon/find-rig.ts';

const rigs: Awaited<ReturnType<typeof asksRig>>[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
const fresh = async () => {
  const rig = await asksRig();
  rigs.push(rig);
  return rig;
};
const ids = (page: { rows: readonly { id: string }[] }): string[] => page.rows.map(row => row.id).sort();

describe('since=<version>', () => {
  test('answers only what changed, plus a tombstone as `gone`, never the rest', async () => {
    const rig = await fresh();
    const refs = await seed(rig, 30);
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', { limit: 200 });
    expect(first.rows).toHaveLength(30);
    await setState(rig, refs[2] as string, 'answered');
    await setState(rig, refs[3] as string, 'dismissed');
    const [added] = await seed(rig, 1);
    await write(rig, [noop()], [{ id: refs[28] as string, tombstone: true }]);
    const delta = await reader.find('plugin-a', { since: first.version });
    expect(ids(delta)).toEqual([refs[2] as string, refs[3] as string, added as string].sort());
    expect(delta.gone).toEqual([refs[28] as never]);
    expect(delta.next).toBeNull();
    expect(delta.reset).toBeUndefined();
    expect(delta.version).toBeGreaterThan(first.version);
    const again = await reader.find('plugin-a', { since: delta.version });
    expect(again.rows).toEqual([]);
    expect(again.gone).toBeUndefined();
    expect(again.reset).toBeUndefined();
  });

  test('stays inside the query’s scope, but delivers an ask that left the asked state so the caller can drop it', async () => {
    const rig = await fresh();
    const mine = await rig
      .service()
      .view('s1')
      .raise(ask(1, { from: 's1', raisedBy: 'agent' }), { requestId: 'a' });
    const other = await rig
      .service()
      .view('s2')
      .raise(ask(2, { from: 's2', raisedBy: 'agent' }), { requestId: 'b' });
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', { in: 'ferret:s1', state: ['open'] });
    expect(ids(first)).toEqual([mine]);
    await setState(rig, mine, 'answered');
    await setState(rig, other, 'answered');
    const delta = await reader.find('plugin-a', { in: 'ferret:s1', state: ['open'], since: first.version });
    expect(delta.rows.map(row => [row.id, row.state])).toEqual([[mine, 'answered']]);
  });

  test('a row a tombstone also names is only `gone`', async () => {
    const rig = await fresh();
    const [one] = await seed(rig, 1);
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', {});
    await write(rig, [noop()], [{ id: one as string }, { id: one as string, tombstone: true }]);
    const delta = await reader.find('plugin-a', { since: first.version });
    expect(delta.rows).toEqual([]);
    expect(delta.gone).toEqual([one as never]);
  });

  test('a since the store never issued, one older than the window, and one with over 200 changes answer a reset page one', async () => {
    const rig = await fresh();
    const refs = await seed(rig, 3);
    const reader = readerOf(rig);
    const first = await reader.find('plugin-a', {});
    const ahead = await reader.find('plugin-a', { since: first.version + 50 });
    expect(ahead.reset).toBe(true);
    expect(ids(ahead)).toEqual([...refs].sort());
    await write(
      rig,
      [noop()],
      Array.from({ length: 250 }, () => ({ id: refs[0] as string })),
    );
    const many = await reader.find('plugin-a', { since: first.version });
    expect(many.reset).toBe(true);
    expect(many.rows).toHaveLength(3);
    await write(
      rig,
      [noop()],
      Array.from({ length: FIND_SINCE_WINDOW + 5 }, () => ({ id: refs[0] as string })),
    );
    const old = await reader.find('plugin-a', { since: first.version });
    expect(old.reset).toBe(true);
  });
});
