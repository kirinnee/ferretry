import { describe, expect, test } from 'bun:test';
import { workJoinRead } from '../../../daemon/work-join-wiring.ts';
import { workSpecOf } from '../../../contract/index.ts';
import { MemoryBoardStore, OTHER_PROJECT, FakeLanes, MACHINE, PROJECT, oldQuickLanes } from '../../support/board.ts';
import { JOIN_AT, joinTask, joinGreen, noJoinTrains } from '../../support/join.ts';
import type { JoinBoard } from '../../../daemon/lib/work/join.ts';

const needs = (store: MemoryBoardStore) => ({
  store,
  lanes: new FakeLanes(),
  machineId: () => MACHINE,
  running: async () => new Set<string>(),
  now: () => JOIN_AT,
  trains: noJoinTrains,
  standing: async () => 'owner' as const,
});

describe('join snapshot composition', () => {
  test('hands W3 complete specs, real lanes, repo orders and machine identity', async () => {
    const full = joinGreen('F3');
    full.links.prs.push({ ...full.links.prs[0]!, repo: 'example/next', url: 'https://github.com/example/next/pull/3' });
    const summary = { ...full, work: { ...full.work!, spec: workSpecOf({ version: 1, markdown: 'summary' }) } };
    const legacy = joinTask('F2', {}, { projectId: OTHER_PROJECT, work: undefined, files: [] });
    const store = new MemoryBoardStore([full, legacy]);
    store.read = async () => ({ cards: [summary, legacy], quarantined: [] });
    const laneSet = oldQuickLanes();
    const lanes = new FakeLanes(new Map([[PROJECT, laneSet]]));
    lanes.repoOrder = async () => ['example/work', 'example/next'];
    let snapshot: JoinBoard | undefined;
    await workJoinRead({
      ...needs(store),
      lanes,
      trains: async board => {
        if (board.index.get({ id: 'F3' })) snapshot = board;
        return { unreadable: [], positions: new Map() };
      },
    }).read('F3');
    expect(snapshot?.index.get({ id: 'F3' })?.work?.spec?.markdown).toBe(full.work?.spec?.markdown);
    expect(snapshot?.laneSets.get(PROJECT)).toEqual(laneSet);
    expect(snapshot?.laneSets.has(OTHER_PROJECT)).toBe(false);
    expect(snapshot?.repoOrders.get(PROJECT)).toEqual(['example/work', 'example/next']);
    expect(snapshot?.index.machineId).toBe(MACHINE);
  });
  test('refuses quarantined rows without projecting a partial board', async () => {
    const store = new MemoryBoardStore([joinTask('F3')]);
    store.read = async () => ({ cards: [joinTask('F3')], quarantined: [{ id: 'F9', reason: 'unreadable' }] });
    expect((await workJoinRead(needs(store)).read('F3')).refused).toEqual([{ task: 'F9', reason: 'unreadable' }]);
  });
  test('includes eligible proven work, compares only within a project, and point-reads absent roots', async () => {
    const proven = joinTask('F1', { stage: 'proven' });
    const root = joinTask('F3');
    const store = new MemoryBoardStore([proven, root, joinTask('F4', {}, { projectId: OTHER_PROJECT })]);
    store.read = async () => ({ cards: [], quarantined: [] });
    expect((await workJoinRead(needs(store)).read('F3')).units[0]?.tasks).toEqual(['F1', 'F3']);
    store.workAt = async () => [];
    expect((await workJoinRead(needs(store)).read('F3')).units[0]?.tasks).toEqual(['F3']);
    expect((await workJoinRead(needs(store)).read('F99')).refused).toEqual([{ task: 'F99', reason: 'missing' }]);
  });
  test('uses the real W3 adapter by default and forwards authenticated standing', async () => {
    const { trains: _fake, ...ports } = needs(new MemoryBoardStore([joinTask('F1'), joinTask('F3')]));
    const report = await workJoinRead(ports).read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
    expect(report.invalidations[0]?.source).toBe('lead');
    expect(report.trains).toEqual([]);
  });
});
