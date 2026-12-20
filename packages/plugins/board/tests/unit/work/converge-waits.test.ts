import { describe, expect, test } from 'bun:test';
import { CARD_BLOCK_EVENTS, CardSchema, type BoardDependency, type Task } from '../../../contract/index.ts';
import { convergeWaits } from '../../../daemon/lib/board/converge-waits.ts';
import { BoardIndex, dependencyStatus } from '../../../daemon/lib/board/graph.ts';
import { JOIN_AT, joinGreen, joinTask } from '../../support/join.ts';
import { MACHINE, PROJECT, oldQuickLanes } from '../../support/board.ts';

const wait = (freedBy: string, over: Partial<BoardDependency> = {}): BoardDependency => ({
  task: { id: 'F3' },
  until: 'review',
  freedBy,
  ...over,
});
const make = joinGreen('F3');
const act = joinTask('F3', { kind: 'act', triage: { ...make.work!.triage!, kind: 'act' } });
const legacy = joinTask('F3', {}, { work: undefined });
const lanes = oldQuickLanes();
lanes.lanes.push(
  { id: 'shipped', name: 'Shipped', category: 'shipped' },
  { id: 'verify', name: 'Verify', category: 'verify' },
);
const laneSets = new Map([[PROJECT, lanes]]);
const profiles = [
  {
    name: 'Work make',
    target: make,
    implications: ['done>approved', 'done>built', 'released>built', 'released>merged'],
  },
  { name: 'Work act', target: { ...act, links: make.links }, implications: ['done>approved', 'released>merged'] },
  {
    name: 'legacy',
    target: legacy,
    implications: [
      'built>approved',
      'proven>approved',
      'proven>built',
      'proven>released',
      'done>approved',
      'done>built',
      'done>proven',
      'done>released',
      'released>approved',
      'released>built',
    ],
  },
];

describe('target-aware converging dependency conditions', () => {
  for (const profile of profiles)
    for (const first of CARD_BLOCK_EVENTS)
      for (const second of CARD_BLOCK_EVENTS) {
        test(`${profile.name}: ${first}/${second} follows guaranteed implication in both row orders`, () => {
          const a = wait(first),
            b = wait(second);
          const result = convergeWaits(a, b, profile.target);
          expect(result).toEqual(convergeWaits(b, a, profile.target));
          if (first === second) expect(result).toEqual([a]);
          else if (profile.implications.includes(`${first}>${second}`)) expect(result).toEqual([a]);
          else if (profile.implications.includes(`${second}>${first}`)) expect(result).toEqual([b]);
          else expect(result).toHaveLength(2);
        });
      }
  test('semantic status: no open original hold disappears across schema-valid independent event facts', () => {
    const links = [
      [],
      make.links.prs,
      make.links.prs.map(pr => ({ ...pr, state: 'merged' as const, mergedAt: JOIN_AT, mergeSha: 'a'.repeat(40) })),
      make.links.prs.map(pr => ({
        ...pr,
        state: 'merged' as const,
        mergedAt: JOIN_AT,
        mergeSha: 'a'.repeat(40),
        releasedIn: { version: '1.0.0', tag: 'v1.0.0', at: JOIN_AT },
      })),
    ];
    const targets: Task[] = [];
    for (const base of [make, act])
      for (const stage of ['work', 'built', 'proven', 'done', 'triage', 'failed'] as const)
        for (const milestones of [
          {},
          { builtAt: JOIN_AT },
          { provenAt: JOIN_AT },
          { builtAt: JOIN_AT, provenAt: JOIN_AT },
        ])
          for (const prs of links)
            targets.push(
              CardSchema.parse({ ...base, work: { ...base.work, stage, milestones }, links: { ...base.links, prs } }),
            );
    for (const laneId of ['todo', 'doing', 'shipped', 'verify', 'closed'])
      for (const prs of links) targets.push(CardSchema.parse({ ...legacy, laneId, links: { ...legacy.links, prs } }));
    for (const target of targets) {
      const index = new BoardIndex([target], MACHINE);
      for (const first of CARD_BLOCK_EVENTS)
        for (const second of CARD_BLOCK_EVENTS) {
          const a = wait(first),
            b = wait(second);
          const kept = convergeWaits(a, b, target);
          if ([a, b].some(row => dependencyStatus(row, index, laneSets) !== 'freed'))
            expect(kept.some(row => dependencyStatus(row, index, laneSets) !== 'freed')).toBe(true);
        }
    }
  });
  test('provenAt without builtAt stays independent; legacy release does not absorb a merge', () => {
    const proofOnly = joinTask('F3', { milestones: { provenAt: JOIN_AT } });
    const index = new BoardIndex([proofOnly], MACHINE);
    expect(dependencyStatus(wait('proven'), index, laneSets)).toBe('freed');
    expect(dependencyStatus(wait('built'), index, laneSets)).toBe('open');
    expect(convergeWaits(wait('proven'), wait('built'), proofOnly)).toHaveLength(2);
    expect(convergeWaits(wait('released'), wait('merged'), { ...legacy, laneId: 'closed' })).toHaveLength(2);
    expect(convergeWaits(wait('released'), wait('merged'), joinTask('F3'))).toHaveLength(2);
  });
  test('stored shipped/released on non-make Work mean done, independently of a linked release', () => {
    const shipped: BoardDependency = { task: { id: 'F3' }, until: 'shipped' };
    const released: BoardDependency = { task: { id: 'F3' }, until: 'released' };
    expect(convergeWaits(shipped, released, act)).toHaveLength(1);
    expect(convergeWaits(shipped, wait('done'), act)).toHaveLength(1);
    expect(convergeWaits(released, wait('released'), act)).toHaveLength(2);
    expect(convergeWaits(shipped, wait('built'), act)).toHaveLength(2);
    expect(convergeWaits(shipped, released, make)).toEqual([released]);
  });
  test('active rows survive explicit waivers, and equivalent automatic holds keep deterministic evidence', () => {
    const ship: BoardDependency = { task: { id: 'F3' }, until: 'shipped' };
    const waived = wait('released', { override: { by: 'owner', at: JOIN_AT, reason: 'waived' } });
    const freed = wait('done', { freedAt: JOIN_AT });
    expect(convergeWaits(waived, ship, make)).toEqual([ship]);
    expect(convergeWaits(ship, freed, make)).toEqual([ship]);
    expect(convergeWaits(waived, freed, make)).toEqual(convergeWaits(freed, waived, make));
    expect(convergeWaits(wait('built', { note: 'z' }), wait('built', { note: 'a' }), make)).toEqual([
      wait('built', { note: 'a' }),
    ]);
    expect(convergeWaits(wait('built', { note: 'a' }), wait('built', { note: 'z' }), make)).toEqual([
      wait('built', { note: 'a' }),
    ]);
  });
  test('unknown targets and manual holds remain independent; mismatched identities refuse', () => {
    expect(convergeWaits(wait('by-hand'), wait('built'), make)).toHaveLength(2);
    expect(convergeWaits(wait('constructor'), wait('built'), make)).toHaveLength(2);
    expect(convergeWaits(wait('built'), wait('constructor'), make)).toHaveLength(2);
    expect(convergeWaits(wait('by-hand'), wait('by-hand'), make)).toHaveLength(2);
    expect(convergeWaits(wait('released'), wait('built'), undefined)).toHaveLength(2);
    expect(convergeWaits({ task: { id: 'F3' }, until: 'shipped' }, wait('built'), undefined)).toHaveLength(2);
    expect(() => convergeWaits(wait('built'), wait('done', { task: { id: 'F4' } }), make)).toThrow('same task');
    expect(() =>
      convergeWaits(wait('built'), wait('done', { task: { id: 'F3', machineId: 'elsewhere' } }), make),
    ).toThrow('same task');
    expect(() => convergeWaits(wait('built'), wait('done'), joinTask('F4'))).toThrow('target must match');
    expect(() =>
      convergeWaits(
        wait('built', { task: { id: 'F3', machineId: 'elsewhere' } }),
        wait('done', { task: { id: 'F3', machineId: 'elsewhere' } }),
        make,
      ),
    ).toThrow('target must match');
  });
});
