import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { BoardPort, CardCreateRequestSchema, type TaskCreateRequestInput } from '../../../contract/index.ts';
import { boardConformance } from '../../../contract/testing/index.ts';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { boot, TEST_IDENTITY } from '../../integration/daemon/harness.ts';

/**
 * The reads other plugins make of Board (the Warden's: lane sets, a ferret's focus task, and a cursor past one page),
 * through the real daemon half's `BoardPort`.
 */

const PERSON_ASK = { text: 'make the badge green', source: 'owner (board)' } as const;
const create = (input: Partial<TaskCreateRequestInput> = {}) =>
  CardCreateRequestSchema.parse({ kind: 'feature', title: 'Badge colour', ask: PERSON_ASK, assignee: 'f1', ...input });

let planted = 0;
const f1 = ferretId('f1') as FerretId;

// The same suite the fake passes, on the real daemon half: the fake and the real board cannot drift apart unseen.
boardConformance('the real Board daemon half', async () => (await boot()).host.provided(BoardPort));

const world = async () => {
  const { host, ferrets, db } = await boot();
  const board = host.provided(BoardPort);
  const made = async (by: 'owner' | FerretId, input: Partial<TaskCreateRequestInput> = {}) => {
    const result = await board.create(by, create(input));
    if (!result.ok) throw new Error(`create refused: ${result.error.message}`);
    return result.value;
  };
  /** Plants a focus row per ferret: ferret → the task it works on, as a stored ref. */
  const plantFocus = async (entries: Record<string, { id: string; machineId?: string } | null>): Promise<void> => {
    for (const [ferret, task] of Object.entries(entries)) {
      const key = `plant:${ferret}:${++planted}`;
      const done = await db.mutate({
        request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
        statements: [
          {
            sql: 'INSERT OR REPLACE INTO focus_rows (ferret, task) VALUES (?, ?)',
            params: [ferret, task === null ? null : JSON.stringify(task)],
          },
        ],
      });
      if (!done.ok) throw new Error(JSON.stringify(done.error));
    }
  };
  return { host, ferrets, board, made, plantFocus };
};

describe('BoardApi.laneSets', () => {
  test('lists the lane set of the board a card is on, without reading a card', async () => {
    // Arrange
    const { board, made } = await world();

    // Act
    const task = await made('owner');
    const sets = await board.laneSets();

    // Assert
    const own = sets.find(set => set.projectId === task.projectId);
    expect(own?.lanes.some(lane => lane.id === task.laneId)).toBe(true);
  });
});

describe('BoardApi.cardsPage', () => {
  test('reads past one page: the cursor leads to the next page and is null on the last', async () => {
    // Arrange
    const { board, made } = await world();
    for (let each = 0; each < 3; each += 1) await made('owner', { title: `Badge ${String(each)}` });

    // Act
    const first = await board.cardsPage({ state: 'open', limit: 2 });
    const second = await board.cardsPage({ state: 'open', limit: 2, cursor: first.nextCursor ?? undefined });

    // Assert
    expect(first.cards).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(second.cards).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.cards, ...second.cards].map(task => task.id)).size).toBe(3);
  });

  test('the whole read still agrees with `cards`', async () => {
    // Arrange
    const { board, made } = await world();
    await made('owner');

    // Act / Assert
    expect((await board.cardsPage({ state: 'open', limit: 100 })).cards).toEqual(
      await board.cards({ state: 'open', limit: 100 }),
    );
  });
});

describe('BoardApi.focusOf', () => {
  test('is the card a ferret works on, in full', async () => {
    // Arrange
    const { board, made, plantFocus } = await world();
    const task = await made('owner');
    await plantFocus({ f1: { id: task.id } });

    // Act
    const focus = await board.focusOf(f1);

    // Assert
    expect(focus?.card.id).toBe(task.id);
    expect(focus?.card.title).toBe('Badge colour');
  });

  test('comes with the lane set of the card’s board, as the card read does', async () => {
    // Arrange
    const { board, made, plantFocus } = await world();
    const task = await made('owner');
    await plantFocus({ f1: { id: task.id } });

    // Act
    const focus = await board.focusOf(f1);
    const sets = await board.laneSets();

    // Assert
    expect(focus?.laneSet).not.toBeNull();
    expect(focus?.laneSet).toEqual(sets.find(set => set.projectId === task.projectId));
  });

  test('a ferret that wrote to a card is focused on it', async () => {
    // Arrange
    const { board, made } = await world();
    const task = await made('owner');
    expect(await board.focusOf(f1)).toBeUndefined();

    // Act
    const wrote = await board.progress(f1, task.id, { now: 'colouring' });
    expect(wrote.ok).toBe(true);

    // Assert
    expect((await board.focusOf(f1))?.card.id).toBe(task.id);
  });

  test('a ferret with no focus gets none', async () => {
    // Arrange
    const { board } = await world();

    // Act / Assert
    expect(await board.focusOf(ferretId('nobody') as FerretId)).toBeUndefined();
  });

  test('a private card is answered to its own ferret’s focus, as the resume brief always did', async () => {
    // Arrange: the owner makes the task private
    const { board, made, plantFocus } = await world();
    const task = await made('owner');
    const hidden = await board.act('owner', task.id, { action: 'visibility', visibility: 'private' });
    expect(hidden.ok).toBe(true);
    await plantFocus({ f1: { id: task.id } });

    // Act
    const focus = await board.focusOf(f1);

    // Assert
    expect(focus?.card.id).toBe(task.id);
    expect(focus?.card.visibility).toBe('private');
  });

  test('a card of another machine, or one that is gone, is not answered', async () => {
    // Arrange
    const { board, made, plantFocus } = await world();
    const task = await made('owner');

    // Act / Assert
    await plantFocus({ f1: { id: task.id, machineId: 'fy_daemon_someone-else' } });
    expect(await board.focusOf(f1)).toBeUndefined();
    await plantFocus({ f1: { id: 'F999' } });
    expect(await board.focusOf(f1)).toBeUndefined();
    // …and this machine's own id still answers.
    await plantFocus({ f1: { id: task.id, machineId: TEST_IDENTITY.daemonId } });
    expect((await board.focusOf(f1))?.card.id).toBe(task.id);
  });
});

describe('BoardApi.orphanedCards', () => {
  test('lists an open card whose ferret has ended, with the lanes that name it, and not a card with a live ferret', async () => {
    // Arrange: two tasks on the implement lane; the ferret of one has stopped
    const { board, made, ferrets } = await world();
    ferrets.add({ id: ferretId('f2') as FerretId });
    const ended = await made('owner', { title: 'Ended', assignee: 'f1', laneId: 'doing' });
    const live = await made('owner', { title: 'Live', assignee: 'f2', laneId: 'doing' });
    ferrets.setState(f1, 'stopped');

    // Act
    const read = await board.orphanedCards();

    // Assert
    expect(read.cards.map(task => task.id)).toEqual([ended.id]);
    expect(read.cards.every(task => task.activity === 'orphaned')).toBe(true);
    expect(read.cards.map(task => task.id)).not.toContain(live.id);
    expect(read.laneSets.map(set => set.projectId)).toEqual([ended.projectId]);
  });

  test('is empty when no card is orphaned', async () => {
    // Arrange
    const { board, made } = await world();
    await made('owner');

    // Act / Assert
    expect((await board.orphanedCards()).cards).toEqual([]);
  });
});
