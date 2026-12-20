/**
 * Work wiring E1 on the real store: a task with a `work` block round-trips through `board.sqlite` with its stage, lane
 * and topic indexed on the same write, and a file built before those columns existed takes the appended tail and keeps
 * every task it held, unread-as-changed.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { TASK_SEARCH_SCHEMA } from '../../../daemon/adapters/store/task-search-schema.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { COLUMN_LIST } from '../../../daemon/adapters/store/board-db-sql.ts';
import { boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

interface Indexed {
  readonly stage: string | null;
  readonly topic: string | null;
  readonly lane: string;
  readonly category: string | null;
}
const indexed = async (rig: BoardDbRig, id: string): Promise<Indexed | undefined> => {
  const rows = await rig.db.read<Indexed>('SELECT stage, topic, lane, category FROM tasks WHERE id = ?', [id]);
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  return rows.value[0];
};

describe('a Work task on board.sqlite', () => {
  it('should store the stage, the derived lane and the topic with the row, and read the block back', async () => {
    // Arrange
    const rig = await open();
    const task = workTask({ stage: 'spec', topic: TOPIC, priority: 'high' }, { laneId: 'todo' });

    // Act
    await rig.store.write('F1' as TaskId, async () => ({ task, result: null }));
    const back = await rig.store.get('F1' as TaskId);

    // Assert
    should(await indexed(rig, 'F1')).deepEqual({ stage: 'spec', topic: 'lead/A7', lane: 'spec', category: 'active' });
    should(back?.work).deepEqual(task.work);
    should(back?.laneId).equal('spec');
  });

  it('should move the lane with the stage on the next write, from one write', async () => {
    // Arrange
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({ task: workTask({ stage: 'work' }), result: null }));

    // Act
    await rig.store.write('F1' as TaskId, async current => {
      if (current === undefined) throw new Error('F1 is stored');
      return { task: { ...current, assignee: 'helper' }, result: null };
    });

    // Assert
    should((await indexed(rig, 'F1'))?.lane).equal('doing');
  });

  it('should index a child with no topic of its own', async () => {
    // Arrange
    const rig = await open();
    const child = workTask({ topic: TOPIC }, { id: 'F2', parent: { id: 'F1' } });

    // Act
    await rig.store.write('F2' as TaskId, async () => ({ task: child, result: null }));

    // Assert
    should((await indexed(rig, 'F2'))?.topic).equal(null);
  });

  it('should find a topic’s top tasks by the topic index', async () => {
    // Arrange
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({ task: workTask({ topic: TOPIC }), result: null }));
    await rig.store.write('F3' as TaskId, async () => ({
      task: workTask({ topic: { ferret: 'lead', id: 'A8' } }, { id: 'F3' }),
      result: null,
    }));

    // Act
    const rows = await rig.db.read<{ id: string }>('SELECT id FROM tasks WHERE topic = ?', ['lead/A7']);

    // Assert
    should(rows.ok && rows.value.map(row => row.id)).deepEqual(['F1']);
  });

  it('should leave a task from before the block’s lane and body alone', async () => {
    // Arrange
    const rig = await open();

    // Act
    await rig.store.write('F1' as TaskId, async () => ({ task: boardTask({ laneId: 'plan' }), result: null }));
    const back = await rig.store.get('F1' as TaskId);

    // Assert
    should(await indexed(rig, 'F1')).deepEqual({ stage: null, topic: null, lane: 'plan', category: 'active' });
    should(back?.work).equal(undefined);
    should(back?.laneId).equal('plan');
  });
});

describe('the appended columns on a file that already holds tasks', () => {
  // The statements E22 appended last: they are not part of the tail this test applies.
  const SEARCH = TASK_SEARCH_SCHEMA.length;
  // The statements E1 appended start at the stage column (later ones, the lane-count indexes, follow it).
  const TAIL =
    BOARD_DB_SCHEMA.length - SEARCH - BOARD_DB_SCHEMA.findIndex(statement => statement.includes('ADD COLUMN stage'));
  const OLD_COLUMNS = COLUMN_LIST.split(', ').filter(column => column !== 'stage' && column !== 'topic');

  it('should apply to the existing rows without touching them, and index new ones', () => {
    // Arrange: a file built by the schema as it stood before E1, holding one pre-block task
    const db = new Database(':memory:');
    for (const statement of BOARD_DB_SCHEMA.slice(0, -TAIL - SEARCH)) db.run(statement);
    const unmarked = cardParams(cardRow(boardTask({ laneId: 'plan' }), 'active', () => true));
    const keep = (row: readonly unknown[]) =>
      row.filter(
        (_, position) => COLUMN_LIST.split(', ')[position] !== 'stage' && COLUMN_LIST.split(', ')[position] !== 'topic',
      );
    db.run(
      `INSERT INTO tasks (${OLD_COLUMNS.join(', ')}, version) VALUES (${[...OLD_COLUMNS, 'version'].map(() => '?').join(', ')})`,
      [...keep(unmarked), 1] as never,
    );
    const before = db.query('SELECT * FROM tasks WHERE id = ?').get('F1');

    // Act: the kernel runs only the new tail
    for (const statement of BOARD_DB_SCHEMA.slice(-TAIL - SEARCH, -SEARCH)) db.run(statement);

    // Assert
    const after = db.query('SELECT * FROM tasks WHERE id = ?').get('F1') as Record<string, unknown>;
    should({ ...after, stage: undefined, topic: undefined }).deepEqual({
      ...(before as object),
      stage: undefined,
      topic: undefined,
    });
    should([after.stage, after.topic]).deepEqual([null, null]);
    const index = db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'tasks_topic'").get();
    should(index).not.equal(null);
    should(db.query("SELECT name FROM sqlite_master WHERE name = 'work_specs'").get()).not.equal(null);
    db.close();
  });
});

describe('blocks on board.sqlite (Work wiring E4)', () => {
  it('should keep a dependency of any kind with its event, and who waits on whom stays one indexed lookup', async () => {
    // Arrange
    const rig = await open();
    const waiter = boardTask({
      id: 'F1',
      dependsOn: [
        {
          task: { id: 'F2' },
          until: 'done-after',
          freedBy: 'built',
          since: '2026-12-16T10:00:00.000Z',
          note: 'needs it',
        },
        { task: { id: 'F3' }, until: 'shipped' },
      ],
      worldBlocks: [
        { kind: 'decision', on: null, freedBy: 'owner-decision', since: '2026-12-16T10:00:00.000Z', note: 'pick one' },
      ],
    });

    // Act
    await rig.store.write('F1' as TaskId, async () => ({ task: waiter, result: null }));
    const back = await rig.store.get('F1' as TaskId);
    const waiting = await rig.db.read<{ card_id: string }>(
      "SELECT card_id FROM card_links WHERE kind = 'depends' AND ref = ? ORDER BY card_id",
      ['F2'],
    );

    // Assert
    should(back?.dependsOn).deepEqual(waiter.dependsOn);
    should(back?.worldBlocks).deepEqual(waiter.worldBlocks);
    should(waiting.ok && waiting.value.map(row => row.card_id)).deepEqual(['F1']);
  });

  it('should read a task stored before block kinds with no world blocks and the old until untouched', async () => {
    // Arrange
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({
      task: boardTask({ id: 'F1', dependsOn: [{ task: { id: 'F2' }, until: 'released' }] }),
      result: null,
    }));

    // Act
    const back = await rig.store.get('F1' as TaskId);

    // Assert
    should(back?.worldBlocks).be.undefined();
    should(back?.dependsOn).deepEqual([{ task: { id: 'F2' }, until: 'released' }]);
  });
});

describe('every spec version is kept as written (Work wiring E3′)', () => {
  const specTask = (version: number, markdown: string) =>
    workTask({ stage: 'spec', spec: workSpecOf({ version, markdown }) }, { laneId: 'todo' });
  const versions = async (rig: BoardDbRig, id: string) => {
    const rows = await rig.db.read<{ version: number; markdown: string; at: string }>(
      'SELECT version, markdown, at FROM work_spec_versions WHERE task_id = ? ORDER BY version',
      [id],
    );
    if (!rows.ok) throw new Error(JSON.stringify(rows.error));
    return rows.value;
  };

  it('should write each version WITH the task, so a change of mind never loses the text it replaces', async () => {
    // Arrange
    const rig = await open();

    // Act
    await rig.store.write('F1' as TaskId, async () => ({ task: specTask(1, '## Goal\n\none\n'), result: null }));
    await rig.store.write('F1' as TaskId, async current => ({
      task: {
        ...(current as Task),
        work: { ...(current as Task).work, spec: workSpecOf({ version: 2, markdown: '## Goal\n\ntwo\n' }) } as never,
      },
      result: null,
    }));
    // A write that changes nothing about the spec adds no row.
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), assignee: 'helper' },
      result: null,
    }));

    // Assert
    const kept = await versions(rig, 'F1');
    should(kept.map(row => [row.version, row.markdown])).deepEqual([
      [1, '## Goal\n\none\n'],
      [2, '## Goal\n\ntwo\n'],
    ]);
    should(kept.every(row => row.at !== '')).equal(true);
    // The row that stands is the newest; the text of the older one is only in its snapshot.
    should((await rig.store.get('F1' as TaskId))?.work?.spec?.markdown).equal('## Goal\n\ntwo\n');
  });

  it('should never replace a version once it is written: the same version with other words is refused', async () => {
    // Arrange
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({ task: specTask(1, '## Goal\n\none\n'), result: null }));

    // Act
    const refused = await rig.store
      .write('F1' as TaskId, async current => ({
        task: {
          ...(current as Task),
          work: {
            ...(current as Task).work,
            spec: workSpecOf({ version: 1, markdown: '## Goal\n\nother\n' }),
          } as never,
        },
        result: null,
      }))
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    // Assert
    should(refused).be.instanceOf(Error);
    should((await versions(rig, 'F1')).map(row => row.markdown)).deepEqual(['## Goal\n\none\n']);
  });

  it('should be one CREATE appended at the END of the list, so a file built before it takes it and keeps every row', () => {
    // Arrange: a file built by the list as it stood before this table, holding a task and its spec
    const db = new Database(':memory:');
    const last = BOARD_DB_SCHEMA.at(-1) as string;
    for (const statement of BOARD_DB_SCHEMA.slice(0, -1)) db.run(statement);
    db.run("INSERT INTO work_specs (task_id, version, markdown) VALUES ('F1', 1, 'kept')");

    // Act: the kernel runs only the new tail
    db.run(last);

    // Assert
    should(last).startWith('CREATE TABLE work_spec_versions');
    should(db.query('SELECT markdown FROM work_specs WHERE task_id = ?').get('F1')).deepEqual({ markdown: 'kept' });
    should(db.query('SELECT COUNT(*) AS n FROM work_spec_versions').get()).deepEqual({ n: 0 });
    db.close();
  });
});
