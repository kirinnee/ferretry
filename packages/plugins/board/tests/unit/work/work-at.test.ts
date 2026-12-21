import { describe, expect, test } from 'bun:test';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { readWorkAt, type WorkAtPort } from '../../../daemon/lib/work/work-at.ts';
import { workTask } from '../../support/work.ts';

interface Row {
  readonly idk: string;
}
const rowsOf = (count: number): readonly Row[] =>
  Array.from({ length: count }, (_, at) => ({ idk: String(at + 1).padStart(4, '0') }));
const join: WorkAtPort<Row>['join'] = async rows => ({
  tasks: rows.map(row => workTask({}, { id: `F${String(Number(row.idk))}` })),
  unreadable: [],
});

/** A store of `all` rows that answers `after`/`limit` like the SQL does, and says `too-large` for a page over `most` rows. */
const store = (all: readonly Row[], most = Infinity): { port: WorkAtPort<Row>; limits: number[] } => {
  const limits: number[] = [];
  return {
    limits,
    port: {
      join,
      rows: async (after, limit) => {
        limits.push(limit);
        return limit > most ? 'too-large' : all.filter(row => row.idk > after).slice(0, limit);
      },
    },
  };
};

describe('readWorkAt: the pages of the tasks at these stages', () => {
  test('reads every page until one is short, and nothing when there are none', async () => {
    const { port, limits } = store(rowsOf(60));
    expect((await readWorkAt(port)).map(task => task.id)).toEqual(rowsOf(60).map(row => `F${String(Number(row.idk))}`));
    expect(limits).toEqual([25, 25, 25]);
    expect(await readWorkAt(store([]).port)).toEqual([]);
  });

  test('a page the store calls too large is retried with half as many rows and the answer is whole', async () => {
    const { port, limits } = store(rowsOf(10), 3);
    expect(await readWorkAt(port)).toHaveLength(10);
    expect(limits.slice(0, 4)).toEqual([25, 12, 6, 3]);
  });

  test('a single row too large to read refuses the whole read, never a partial answer', async () => {
    await expect(readWorkAt(store(rowsOf(2), 0).port)).rejects.toThrow(BoardUnavailableError);
  });
});

test('a quarantined row omitted by the join refuses the entire W2 read, including earlier healthy rows', async () => {
  const { port } = store(rowsOf(27));
  await expect(
    readWorkAt(
      { ...port, join: async rows => await join(rows.filter(row => row.idk !== '0027')) },
      { requireWhole: true },
    ),
  ).rejects.toMatchObject({ name: 'BoardUnavailableError', detail: 'a Work row could not be read whole' });
});

test('read surfaces keep healthy rows and receive quarantines by default', async () => {
  const { port } = store(rowsOf(3));
  const notices: string[] = [];
  const tasks = await readWorkAt(
    {
      ...port,
      join: async rows => ({
        ...(await join(rows.filter(row => row.idk !== '0002'))),
        unreadable: [{ id: 'F2' }],
      }),
    },
    { onQuarantined: ids => notices.push(...ids) },
  );
  expect(tasks.map(task => task.id)).toEqual(['F1', 'F3']);
  expect(notices).toEqual(['F2']);
});
