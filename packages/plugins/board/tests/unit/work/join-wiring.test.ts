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
  roundRoles: () => [],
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

test('r2 R4: an unassigned victim with a live round holding needs the owner, using one roster snapshot', async () => {
  const store = new MemoryBoardStore([joinTask('F1'), joinTask('F3')]);
  const live = new Set(['reviewer']);
  const seen: unknown[] = [];
  let rosterReads = 0;
  const reader = workJoinRead({
    ...needs(store),
    running: async () => {
      rosterReads += 1;
      return live;
    },
    roundRoles: () => [
      {
        liveRoles: async roster => {
          seen.push(roster);
          return [
            { task: 'F1', ferret: 'reviewer', project: PROJECT },
            { task: 'F1', ferret: 'stopped-builder', project: PROJECT },
          ];
        },
      },
    ],
  });
  const report = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
  expect(report.invalidations[0]).toMatchObject({ task: 'F1', running: true });
  expect(report.approval).toBe('owner');
  expect(seen).toEqual([live]);
  expect(seen[0]).toBe(live);
  expect(rosterReads).toBe(1);
  expect(store.cards.get('F1')?.assignee).toBeNull();
});

test('r2 R4: stopped round roles do not count, and incomplete/invalid role reads cannot grant lead approval', async () => {
  const store = new MemoryBoardStore([joinTask('F1'), joinTask('F3')]);
  const stopped = workJoinRead({
    ...needs(store),
    roundRoles: () => [{ liveRoles: async () => [{ task: 'F1', ferret: 'stopped', project: PROJECT }] }],
  });
  const report = await stopped.read('F3', ['F1'], 'new goal', { kind: 'owner' });
  expect(report.invalidations[0]?.running).toBe(false);
  expect(report.approval).toBe('lead');
  for (const failure of [new Error('round source unavailable'), 'partial rounds']) {
    const broken = workJoinRead({
      ...needs(store),
      roundRoles: () => [
        {
          liveRoles: async () => {
            throw failure;
          },
        },
      ],
    });
    await expect(broken.read('F3', ['F1'], 'new goal', { kind: 'owner' })).rejects.toMatchObject({
      name: 'BoardUnavailableError',
      detail: expect.stringContaining('round roles unknown'),
    });
    expect((await broken.read('F3')).refused).toEqual([]);
  }
  const invalid = workJoinRead({
    ...needs(store),
    roundRoles: () => [{ liveRoles: async () => [{ task: 'bad', ferret: 'reviewer', project: PROJECT }] }],
  });
  await expect(invalid.read('F3', ['F1'], 'new goal', { kind: 'owner' })).rejects.toMatchObject({
    name: 'BoardUnavailableError',
  });
});
