import { describe, expect, it } from 'bun:test';
import type { RoundRunRow } from '../../contract/index.ts';
import { todaysStandstills } from '../../daemon/lib/rebuild/todays-standstills.ts';
import type { StuckRun } from '../../daemon/lib/rounds/step-failing.ts';

const stuck = (task: string, generation: number): StuckRun => ({
  task,
  generation,
  line: 'Stuck since 4:05 PM.',
  kind: 'step',
  sinceMs: 1_000,
});
const run = (task: string, generation: number, loop?: 'rebuild') =>
  ({ task, generation, state: 'active', config: loop === undefined ? {} : { loop } }) as unknown as RoundRunRow;
const elsewhere = { owns: (each: Pick<RoundRunRow, 'config'>) => each.config.loop === 'rebuild' };

describe('which standstills are still true', () => {
  it('should drop one of a run that is over when the rebuild loop builds the task now, and call that task’s old item over', () => {
    const found = { stuck: [stuck('F1', 1), stuck('F2', 3)], recovered: ['F9'] };

    const told = todaysStandstills(found, [run('F1', 2, 'rebuild'), run('F2', 3)], elsewhere);

    expect(told.stuck.map(each => each.task)).toEqual(['F2']);
    expect(told.active).toEqual(new Set(['F2']));
    expect(told.recovered).toEqual(['F9']);
  });

  it('should drop one of an earlier run of the task, and one of a run that has ended', () => {
    const told = todaysStandstills(
      { stuck: [stuck('F1', 1), stuck('F3', 1)], recovered: [] },
      [run('F1', 2)],
      elsewhere,
    );

    expect(told.stuck).toEqual([]);
  });

  it('should leave everything as it is while the runs cannot be read', () => {
    const found = { stuck: [stuck('F1', 1)], recovered: [] };

    expect(todaysStandstills(found, undefined, elsewhere)).toEqual({ ...found, active: undefined });
  });
});
