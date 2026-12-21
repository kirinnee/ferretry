import { describe, expect, test } from 'bun:test';
import { boardUnits, unitLines } from '../../../cli/lib/units-command.ts';
import type { WorkUnit, WorkUnitsReport } from '../../../contract/work-units.ts';

const unit = (over: Partial<WorkUnit> = {}): WorkUnit => ({
  id: 'unit-F1',
  project: 'unfiled',
  tasks: ['F1'],
  files: [],
  links: [],
  cycle: [],
  ...over,
});
const report = (units: readonly WorkUnit[]): WorkUnitsReport => ({ at: '2026-12-20T10:00:00.000Z', units: [...units] });

describe('fy board units', () => {
  test('says when no task is ready or running', () => {
    expect(unitLines(report([]))).toEqual(['no work units: no task is ready or running']);
  });

  test('names each unit, its tasks in build order as references, and why they are one', () => {
    expect(
      unitLines(
        report([
          unit(),
          unit({
            id: 'unit-F2',
            tasks: ['F3', 'F2', 'F4'],
            links: [
              { kind: 'wait', task: 'F2', on: 'F3' },
              { kind: 'file', tasks: ['F2', 'F4'], path: 'docs/board.md' },
            ],
          }),
        ]),
      ),
    ).toEqual([
      'unit-F1: &F1',
      'unit-F2: &F3 -> &F2 -> &F4',
      '  &F2 waits for &F3',
      '  &F2 and &F4 both claim docs/board.md',
    ]);
  });

  test('says when waits go in a circle', () => {
    expect(unitLines(report([unit({ tasks: ['F1', 'F2'], cycle: ['F1', 'F2'] })]))).toEqual([
      'unit-F1: &F1 -> &F2',
      '  waits go in a circle through &F1, &F2: they cannot be built in order',
    ]);
  });

  test('reads the route, parses it, and prints the lines or the JSON', async () => {
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        return report([unit()]);
      },
    };
    const out: string[] = [];
    const output = { success: (m: string) => out.push(m), diagnostic: (m: string) => out.push(`! ${m}`) };
    await boardUnits(client as never, output, { json: false });
    expect(out).toEqual(['unit-F1: &F1']);
    out.length = 0;
    await boardUnits(client as never, output, { json: true });
    expect(JSON.parse(out[0] ?? '')).toMatchObject({ units: [{ id: 'unit-F1' }] });
    expect(calls).toEqual(['GET /v1/board/work/units', 'GET /v1/board/work/units']);
  });

  test('refuses an answer that is not a units report', async () => {
    const client = { call: async () => ({ units: 'nope' }) };
    await expect(
      boardUnits(client as never, { success: () => undefined, diagnostic: () => undefined }, { json: false }),
    ).rejects.toThrow();
  });
});

test('units print a quarantine notice with the readable units, including when none remain', () => {
  expect(unitLines({ ...report([unit()]), unreadable: ['F404'] })).toEqual([
    'warning: quarantined tasks &F404 were left out of these units',
    'unit-F1: &F1',
  ]);
  expect(unitLines({ ...report([]), unreadable: ['F404'] })[0]).toContain('quarantined tasks &F404');
});
