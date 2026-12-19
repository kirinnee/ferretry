import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { DeadlineSweep, type DeadlineSweepPorts } from '../../../daemon/lib/work/deadline-sweep.ts';
import { Recording } from '../../../daemon/lib/work/effects.ts';
import { MemoryBoardStore, NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const named = (id: string, work: Partial<WorkBlock> = {}): Task => ({ ...workTask({ deadline: NOW, ...work }), id });
const world = (tasks: readonly Task[], over: Partial<DeadlineSweepPorts> = {}) => {
  const store = new MemoryBoardStore(tasks);
  const warnings: string[] = [];
  const changes: string[] = [];
  const ports: DeadlineSweepPorts = {
    candidates: async () => (await store.read('open')).cards,
    write: async (id, decide) => await store.write(id, decide),
    now: () => LATER,
    changed: rows => changes.push(...rows.map(task => task.id)),
    diagnostics: { warn: message => warnings.push(message) },
    ...over,
  };
  return { sweep: new DeadlineSweep(ports), store, warnings, changes, ports };
};

describe('the independent deadline sweep', () => {
  test('reads the board once, writes each overdue row independently and is idempotent', async () => {
    const r = world([named('F2'), named('F1'), named('F3', { deadline: LATER })]);
    let reads = 0;
    const sweep = new DeadlineSweep({
      ...r.ports,
      candidates: async () => {
        reads += 1;
        return [...r.store.cards.values()];
      },
    });
    expect(await sweep.tick()).toEqual({ failed: ['F1', 'F2'], refused: [] });
    expect(reads).toBe(1);
    expect(r.changes).toEqual(['F1', 'F2']);
    expect(await sweep.tick()).toEqual({ failed: [], refused: [] });
  });

  test.each(['done', 'built', 'proven', 'failed', 'superseded', 'dropped', 'parked'] as const)(
    'rechecks a row that became %s after the open read, and still fails the next row',
    async stage => {
      const r = world([named('F1'), named('F2')]);
      const sweep = new DeadlineSweep({
        ...r.ports,
        write: async (id, decide) => {
          if (id === 'F1') r.store.cards.set(id, named(id, { stage }));
          return await r.store.write(id, decide);
        },
      });
      expect((await sweep.tick()).failed).toEqual(['F2']);
      expect(r.store.cards.get('F1')?.work?.stage).toBe(stage);
    },
  );

  test.each(['removed', 'postponed', 'deleted', 'legacy'] as const)(
    'rechecks a row whose deadline or task was %s',
    async changed => {
      const r = world([named('F1'), named('F2')]);
      const sweep = new DeadlineSweep({
        ...r.ports,
        write: async (id, decide) => {
          if (id === 'F1') {
            if (changed === 'deleted') r.store.cards.delete(id);
            else if (changed === 'legacy') r.store.cards.set(id, { ...named(id), work: undefined });
            else r.store.cards.set(id, named(id, { deadline: changed === 'removed' ? undefined : LATER }));
          }
          return await r.store.write(id, decide);
        },
      });
      expect((await sweep.tick()).failed).toEqual(['F2']);
    },
  );

  test.each([new Error('locked'), 'plain failure'])('reports a row error and continues: %s', async error => {
    const r = world([named('F1'), named('F2')]);
    const sweep = new DeadlineSweep({
      ...r.ports,
      write: async (id, decide) => {
        if (id === 'F1') throw error;
        return await r.store.write(id, decide);
      },
    });
    const report = await sweep.tick();
    expect(report.failed).toEqual(['F2']);
    expect(report.refused[0]?.task).toBe('F1');
    expect(r.warnings).toHaveLength(1);
    expect(r.store.cards.get('F1')?.work?.stage).toBe('work');
  });

  test.each([new Error('rows unavailable'), 'plain rows'])('reports an unreadable board: %s', async error => {
    const r = world([], {
      candidates: async () => {
        throw error;
      },
    });
    expect(await r.sweep.tick()).toMatchObject({
      failed: [],
      refused: [],
      problem: expect.stringContaining('deadlines could not be read'),
    });
    expect(r.warnings).toHaveLength(1);
  });

  test('a fail that is committed and then not announced is reported as failed only, never also refused', async () => {
    const r = world([named('F1'), named('F2')], {
      changed: () => {
        throw new Error('wake-up lost');
      },
    });
    const report = await r.sweep.tick();
    expect(report.failed).toEqual(['F1', 'F2']);
    expect(report.refused).toEqual([]);
    expect(r.store.cards.get('F1')?.work?.stage).toBe('failed');
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toContain('could not tell the board');
  });

  test('a preview lists the rows the next tick would fail and writes nothing', async () => {
    const r = world([
      named('F2'),
      named('F1'),
      named('F3', { deadline: '2026-12-01T00:00:00.000Z' }),
      named('F4', { stage: 'done' }),
    ]);
    expect(await r.sweep.run(new Recording())).toEqual({ failed: ['F1', 'F2'], refused: [] });
    expect(r.store.cards.get('F1')?.work?.stage).toBe('work');
    expect(r.changes).toEqual([]);
    expect((await r.sweep.tick()).failed).toEqual(['F1', 'F2']);
    expect(await r.sweep.run(new Recording())).toEqual({ failed: [], refused: [] });
  });

  test('a preview of an unreadable board says why and fails nothing', async () => {
    const r = world([], {
      candidates: async () => {
        throw new Error('rows unavailable');
      },
    });
    expect(await r.sweep.run(new Recording())).toMatchObject({
      failed: [],
      problem: expect.stringContaining('rows unavailable'),
    });
  });
});
