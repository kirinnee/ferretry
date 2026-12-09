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
import {
  type Task,
  type TaskActor,
  type TaskEvent,
  type TaskId,
  factsFromHistory,
  factsOf,
  UNFILED_PROJECT_ID,
} from '../../../contract/index.ts';
import { scanSql } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { gateEntry } from '../../../daemon/lib/board/gate-policy.ts';
import { lastSentBackMs } from '../../../daemon/lib/board/lane-facts.ts';
import { withEvent } from '../../../daemon/lib/board/task-actions.ts';
import { unfiledOnPurpose } from '../../../daemon/lib/github/plan.ts';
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
const owner: TaskActor = { kind: 'owner' };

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
const fullHistory = async (rig: BoardDbRig, id: TaskId): Promise<readonly TaskEvent[]> => {
  const all: TaskEvent[] = [];
  let before: number | undefined;
  for (;;) {
    const page = await rig.store.cardEvents(id, { limit: 100, ...(before === undefined ? {} : { before }) });
    all.push(...page.events);
    if (page.before === null) break;
    before = page.before;
  }
  return all.reverse();
};

describe('N1: the facts a card keeps survive 100 field edits', () => {
  it('should answer gate entry, claim time, released wait, refile and send-back as its full history does', async () => {
    // Arrange: created, a claim, a daemon claim-time wait, a released wait, a person's refile to Unfiled, a forward move, a backward move.
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({
      task: boardTask({ id: 'F1', laneId: 'implement' }),
      result: null,
    }));
    const id = 'F1' as TaskId;
    await apply(rig, id, event(lead, { type: 'file-claimed', path: 'x.ts' }, { files: ['x.ts'] }));
    const claimedAt = (await rig.store.get(id))?.history.at(-1)?.at;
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
      event(
        lead,
        { type: 'depended', task: { id: 'F3' }, until: 'shipped' },
        {
          dependsOn: [
            { task: { id: 'F2' }, until: 'shipped' },
            { task: { id: 'F3' }, until: 'shipped' },
          ],
        },
      ),
    );
    await apply(
      rig,
      id,
      event(
        lead,
        { type: 'undepended', task: { id: 'F3' }, reason: 'not needed' },
        {
          dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }],
        },
      ),
    );
    await apply(
      rig,
      id,
      event(
        owner,
        {
          type: 'refiled',
          fromProject: boardTask().projectId,
          toProject: UNFILED_PROJECT_ID,
          toLane: 'implement',
          reason: 'on purpose',
        },
        { projectId: UNFILED_PROJECT_ID },
      ),
    );
    await apply(
      rig,
      id,
      event(
        lead,
        { type: 'moved', from: 'implement', to: 'review', backward: false, reason: null },
        { laneId: 'review' },
      ),
    );
    await apply(
      rig,
      id,
      event(
        lead,
        { type: 'moved', from: 'review', to: 'implement', backward: true, reason: 'one more fix' },
        {
          laneId: 'implement',
        },
      ),
    );
    // 100 field edits (bulk), and 100 structural events besides: the window of 60 cannot hold the card's early events.
    for (let at = 0; at < 100; at += 1) {
      await apply(rig, id, event(lead, { type: 'field-edited', field: 'progress' }));
      await apply(rig, id, event(lead, { type: 'ordered', from: at === 0 ? null : at, to: at + 1 }, { order: at + 1 }));
    }

    // Act: the card as every read serves it, and its history as the child page pages it.
    const served = [await rig.store.get(id), (await rig.store.read('open')).cards[0], (await rig.store.many([id]))[0]];
    const history = await fullHistory(rig, id);
    const truth = factsFromHistory(history);

    // Assert: the window really dropped the old events…
    for (const card of served) {
      should(card).not.be.undefined();
      should(card?.history.some(each => each.type === 'created')).equal(false);
      should(card?.history.some(each => each.type === 'file-claimed')).equal(false);
    }
    // …yet every fact is what the full history gives.
    for (const card of served as Task[]) {
      should(factsOf(card)).eql(truth);
      should(gateEntry(card)).equal(history.findLast(each => each.type === 'moved')?.seq);
      should(factsOf(card).claims['x.ts']).equal(claimedAt);
      should(factsOf(card).released.map(ref => ref.id)).eql(['F3']);
      should(factsOf(card).claimWaits.map(ref => ref.id)).eql(['F2']);
      should(unfiledOnPurpose(card)).equal(true);
      should(lastSentBackMs(card)).equal(Date.parse(history.findLast(each => each.type === 'moved')?.at ?? ''));
    }
  });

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

describe('L2: an effect that runs out of tries is reported dead by its release', () => {
  it('should answer dead once its tries are used up, and not dead for a lease it no longer holds', async () => {
    // Arrange: a write that causes one effect.
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({
      task: boardTask({ id: 'F1' }),
      result: null,
      effects: [{ effectId: 'fx-1', kind: 'board.test', payload: { id: 'F1' } }],
    }));

    // Act: claim and release until the kernel gives up on it (a stale token is a lease it lost).
    const answers: boolean[] = [];
    for (let tries = 0; tries < 40; tries += 1) {
      const [effect] = await rig.store.claimEffects(1, 1);
      if (effect === undefined) break;
      if (tries === 0) answers.push((await rig.store.releaseEffect({ ...effect, token: effect.token + 99 }, 0)).dead);
      answers.push((await rig.store.releaseEffect(effect, 0)).dead);
    }

    // Assert
    should(answers[0]).equal(false);
    should(answers.filter(Boolean)).have.length(1);
    should(answers.at(-1)).equal(true);
  });
});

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
