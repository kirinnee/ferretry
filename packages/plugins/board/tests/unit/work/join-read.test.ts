import { describe, expect, test } from 'bun:test';
import type { BoardStanding } from '../../../daemon/lib/board/authority.ts';
import { WorkJoinRead } from '../../../daemon/lib/work/join-read.ts';
import { joinMembers, joinPlacement } from '../../../daemon/lib/work/join-shaping.ts';
import { JOIN_AT, joinBoard, joinReader, joinTask, noJoinTrains } from '../../support/join.ts';
import { MACHINE } from '../../support/board.ts';

describe('join readiness and trusted replacement sources', () => {
  test('finishing fanned-out legacy children does not invent a cleared discovery outcome', async () => {
    const base = joinTask('F3').work!.triage!;
    const root = joinTask('F3', {
      stage: 'spec',
      triage: {
        ...base,
        discovery: ['survey'],
        clarity: { ...base.clarity, answers: { ...base.clarity.answers, approachKnown: false } },
      },
      discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F4', 'F99'] } },
    });
    const finished = joinTask('F4', {}, { parent: { id: 'F3' }, work: undefined, laneId: 'closed' });
    expect((await joinReader([root, finished]).read('F3')).refused[0]?.reason).toBe('unshaped');
  });
  test('R5: a verified lead may mark disjoint work; a verified human retains owner source', async () => {
    const tasks = [joinTask('F1', {}, { files: ['old'], assignee: 'worker' }), joinTask('F3', {}, { files: ['new'] })];
    for (const [standing, source] of [
      ['owner', 'lead'],
      ['ancestor', 'lead'],
      ['owner-human', 'owner'],
    ] as const) {
      const reader = new WorkJoinRead({
        board: async () => joinBoard(tasks),
        running: async () => new Set(['worker']),
        roles: async () => [],
        now: () => JOIN_AT,
        trains: noJoinTrains,
        standing: async () => standing,
      });
      const report = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
      expect(report.invalidations[0]).toMatchObject({
        source,
        task: 'F1',
        by: 'F3',
        reason: 'new goal',
        running: true,
      });
      expect(report.at).toBe(JOIN_AT);
      expect(report.approval).toBe('owner');
      expect(tasks[0]?.work?.stage).toBe('work');
    }
    expect((await joinReader(tasks).read('F3', ['F1'], undefined, { kind: 'owner' })).invalidations[0]?.reason).toBe(
      'This intent replaces the goal',
    );
  });
  test('R5: refuses anonymous, unrelated, daemon and missing replacement targets', async () => {
    const tasks = [joinTask('F1'), joinTask('F3')];
    await expect(joinReader(tasks).read('F3', ['F1'])).rejects.toMatchObject({ code: 'forbidden' });
    await expect(joinReader(tasks).read('F3', ['F99'])).rejects.toMatchObject({ code: 'not-found' });
    for (const standing of ['reader', 'assignee', 'assignee-lead', 'daemon'] as BoardStanding[]) {
      const reader = new WorkJoinRead({
        board: async () => joinBoard(tasks),
        running: async () => new Set(),
        roles: async () => [],
        now: () => JOIN_AT,
        trains: noJoinTrains,
        standing: async () => standing,
      });
      await expect(reader.read('F3', ['F1'], undefined, { kind: 'ferret', ferret: 'stranger' })).rejects.toMatchObject({
        code: 'forbidden',
      });
    }
    expect((await joinReader(tasks).read('F3')).invalidations).toEqual([]);
  });
  test('canonical discovery refuses forged stages and lost assumptions, and accepts completed discovery', async () => {
    const task = joinTask('F3');
    const triage = task.work!.triage!;
    const needs = {
      ...triage,
      discovery: ['survey'] as const,
      clarity: { ...triage.clarity, answers: { ...triage.clarity.answers, approachKnown: false } },
    };
    expect(
      (await joinReader([joinTask('F3', { triage: { ...needs, discovery: ['survey'] } })]).read('F3')).refused[0]
        ?.reason,
    ).toBe('unshaped');
    expect(
      (
        await joinReader([
          joinTask('F3', {
            triage: { ...needs, discovery: ['survey'] },
            discovery: { outcome: { outcome: 'clear' }, assumptions: [] },
          }),
        ]).read('F3')
      ).refused,
    ).toEqual([]);
    const lost = joinTask('F3', {
      triage: { ...triage, assumptions: [{ text: 'must know', blocking: false }] },
      discovery: { assumptions: [], outcome: null },
    });
    expect(() => joinPlacement(lost, joinBoard([lost]), JOIN_AT)).toThrow('tracks too few assumptions');
    const unapproved = joinTask('F3', { stage: 'spec', spec: { ...task.work!.spec!, approved: undefined } });
    expect((await joinReader([unapproved]).read('F3')).refused[0]?.reason).toBe('unshaped');
  });
  test('local descendant traversal crosses finished ancestors, terminates parent cycles, and excludes remote links', () => {
    const tasks = [
      joinTask('F3', {}, { parent: { id: 'F4' } }),
      joinTask('F4', {}, { parent: { id: 'F3' } }),
      joinTask('F5', {}, { parent: { id: 'F3', machineId: 'elsewhere' } }),
      joinTask('F6', { stage: 'done' }, { parent: { id: 'F3' } }),
      joinTask('F7', {}, { parent: { id: 'F6' } }),
      joinTask('F8', {}, { parent: { id: 'F3', machineId: MACHINE } }),
    ];
    expect(joinMembers('F3', joinBoard(tasks))).toEqual(['F3', 'F4', 'F8', 'F7']);
  });
});
