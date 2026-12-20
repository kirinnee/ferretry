import { describe, expect, test } from 'bun:test';
import { workJoinRead } from '../../../daemon/work-join-wiring.ts';
import { workSpecOf, type Task } from '../../../contract/index.ts';
import { MemoryBoardStore, OTHER_PROJECT, FakeLanes, MACHINE, PROJECT, oldQuickLanes } from '../../support/board.ts';
import type { TrainBoard } from '../../../daemon/lib/work/trains-read.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const named = (id: string, over: Partial<Task> = {}): Task =>
  workTask(
    { triage: triage(), spec: workSpecOf({ version: 1, markdown: '## Goal\nShaped\n' }) },
    { id, files: ['src/a.ts'], ...over },
  );
const needs = (store: MemoryBoardStore) => ({
  store,
  lanes: new FakeLanes(),
  machineId: () => MACHINE,
  running: async () => new Set<string>(),
  now: () => '2026-12-20T10:00:00.000Z',
  trains: () => ({ positions: () => new Map<string, string>() }),
});

describe('join composition', () => {
  test('should give W3 complete specs, real lane sets, machine identity and unreadable-task facts', async () => {
    // Arrange
    const full = named('F3');
    const summary = named('F3', {
      work: { ...full.work, kind: 'make', stage: 'work', spec: workSpecOf({ version: 1, markdown: 'summary' }) },
    });
    const legacy = named('F2', { projectId: OTHER_PROJECT, work: undefined });
    const store = new MemoryBoardStore([full, legacy]);
    store.read = async () => ({ cards: [summary, legacy], quarantined: [{ id: 'F9', reason: 'unreadable' }] });
    const laneSet = oldQuickLanes();
    let snapshot: TrainBoard | undefined;
    // Act
    await workJoinRead({
      ...needs(store),
      lanes: new FakeLanes(new Map([[PROJECT, laneSet]])),
      trains: board => {
        snapshot = board;
        return { positions: () => new Map() };
      },
    }).read('F3');
    // Assert
    expect(snapshot?.index.get({ id: 'F3' })?.work?.spec?.markdown).toBe(full.work?.spec?.markdown);
    expect(snapshot?.laneSets.get(PROJECT)).toEqual(laneSet);
    expect(snapshot?.laneSets.has(OTHER_PROJECT)).toBe(false);
    expect(snapshot?.unreadable).toEqual(['F9']);
    expect(snapshot?.index.machineId).toBe(MACHINE);
  });
  test('should use the whole open graph and compare file claims only within their project', async () => {
    // Arrange + Act
    const store = new MemoryBoardStore([named('F1'), named('F3'), named('F4', { projectId: OTHER_PROJECT })]);
    const report = await workJoinRead(needs(store)).read('F3');
    // Assert
    expect(report.clashes.map(clash => clash.on)).toEqual(['F1']);
  });
  test('should point-read a root absent from the open board and report a missing root without inventing it', async () => {
    // Arrange + Act
    const store = new MemoryBoardStore([named('F3')]);
    const read = store.read.bind(store);
    store.read = async scope => (scope === 'open' ? { cards: [], quarantined: [] } : await read(scope));
    store.workAt = async () => [];
    // Assert
    expect((await workJoinRead(needs(store)).read('F3')).units[0]?.tasks).toEqual(['F3']);
    expect((await workJoinRead(needs(store)).read('F99')).refused).toEqual([{ task: 'F99', reason: 'missing' }]);
  });
  test('should include eligible proven work even when it is absent from the open-board read', async () => {
    // Arrange
    const proven = named('F1', { work: { ...named('F1').work, kind: 'make', stage: 'proven' } });
    const root = named('F3');
    const store = new MemoryBoardStore([proven, root]);
    const original = store.read.bind(store);
    store.read = async scope => (scope === 'open' ? { cards: [root], quarantined: [] } : await original(scope));
    // Act
    const report = await workJoinRead(needs(store)).read('F3');
    // Assert
    expect(report.clashes.map(clash => clash.on)).toEqual(['F1']);
  });
  test('should wire the actual W3 projection when no test override is supplied', async () => {
    // Arrange
    const { trains: _testOnly, ...ports } = needs(new MemoryBoardStore([named('F3')]));
    // Act
    const report = await workJoinRead(ports).read('F3');
    // Assert
    expect(report.units[0]?.tasks).toEqual(['F3']);
    expect(report.trains).toEqual([]);
  });
});
