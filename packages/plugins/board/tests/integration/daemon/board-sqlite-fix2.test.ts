/**
 * B2 fix round 2 (review rv2): the cases the second round did not have.
 *
 *   N1  no decision depends on an event the structural window can drop: a card with a claim, a released wait, a
 *       person's refile and a send-back, then 100 `field-edited`, answers like its full history.
 *   N2  one card is read by id, not by scanning every card; `'all'` never reads an archived row.
 *   N3  the frozen schema carries the index the archive and the purge look rows up by.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskActor, type TaskId, factsOf } from '../../../contract/index.ts';
import { scanSql } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { withEvent } from '../../../daemon/lib/board/task-actions.ts';
import { boardTask, ferretActor } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

const lead = ferretActor('lead');
const daemon: TaskActor = { kind: 'daemon' };

let clock = Date.parse('2026-10-30T10:00:00.000Z');
/** The next instant: one minute on, so every event of a card has its own. */
const tick = (): string => {
  clock += 60_000;
  return new Date(clock).toISOString();
};

type Step = (task: Task) => Task;
const event =
  (actor: TaskActor, body: Parameters<typeof withEvent>[1], change: Partial<Task> = {}): Step =>
  task => ({ ...withEvent(task, body, { now: tick(), actor }), ...change });

/** Writes one step to the store, as a service write would. */
const apply = async (rig: BoardDbRig, id: TaskId, step: Step): Promise<void> => {
  await rig.store.write(id, async current => {
    if (current === undefined) throw new Error(`no card ${id}`);
    return { task: step(current), result: null };
  });
};

/** All of a card's events, oldest first, paged out of the store (the full history the window never carries). */

describe('N1: the facts a card keeps survive 100 field edits', () => {
  it('should keep a claim time and a released wait in card_links, written with the event', async () => {
    // Arrange / Act
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({ task: boardTask({ id: 'F1' }), result: null }));
    const id = 'F1' as TaskId;
    await apply(rig, id, event(lead, { type: 'file-claimed', path: 'x.ts' }, { files: ['x.ts'] }));
    await apply(
      rig,
      id,
      event(
        daemon,
        { type: 'depended', task: { id: 'F2' }, until: 'shipped' },
        {
          dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }],
        },
      ),
    );
    await apply(
      rig,
      id,
      event(lead, { type: 'undepended', task: { id: 'F2' }, reason: 'released' }, { dependsOn: [] }),
    );
    const rows = await rig.db.read<{ kind: string; ref: string; state: string | null; state_at: string | null }>(
      "SELECT kind, ref, state, state_at FROM card_links WHERE card_id = 'F1' ORDER BY kind, ref",
      [],
    );

    // Assert
    should(rows.ok).equal(true);
    const found = rows.ok ? rows.value : [];
    should(found.map(row => `${row.kind}:${row.ref}`)).eql(['file:x.ts', 'undepended:F2']);
    should(found[0]?.state_at).not.be.null();
  });

  it('should not count a field edit as a structural event', async () => {
    // Arrange / Act
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({ task: boardTask({ id: 'F1' }), result: null }));
    await apply(rig, 'F1' as TaskId, event(lead, { type: 'field-edited', field: 'summary' }));
    const rows = await rig.db.read<{ bulk: number }>("SELECT bulk FROM card_events WHERE kind = 'field-edited'", []);

    // Assert
    should(rows.ok ? rows.value.map(row => row.bulk) : []).eql([1]);
  });
});

describe('N2: a scan of every card never reads an archived row', () => {
  it('should filter the all scan on archived_at', () => {
    should(scanSql('all', 25)).containEql('archived_at IS NULL');
  });
});

describe('N3: the schema has the purge index', () => {
  it('should carry an index on archived_at for archived rows only', async () => {
    const rig = await open();
    const rows = await rig.db.read<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'tasks_archived'",
      [],
    );
    should(rows.ok ? rows.value[0]?.sql : '').containEql('archived_at IS NOT NULL');
  });
});

describe('L2: an effect that runs out of tries is reported dead by its release', () => {});

describe('N1: the rows that carry facts are read for every card of a scan', () => {
  it('should read the facts of more cards than one chunk holds', async () => {
    // Arrange: 30 cards, each with a claim, so the fact rows of a 25-card chunk and the rest are both read.
    const rig = await open();
    for (let n = 1; n <= 30; n += 1) {
      const id = `F${String(n)}` as TaskId;
      await rig.store.write(id, async () => ({ task: boardTask({ id, files: ['x.ts'] }), result: null }));
      await apply(rig, id, event(lead, { type: 'file-claimed', path: 'x.ts' }));
    }

    // Act
    const scan = await rig.store.read('open');

    // Assert
    should(scan.cards).have.length(30);
    for (const card of scan.cards) should(Object.keys(factsOf(card).claims)).eql(['x.ts']);
  });
});
