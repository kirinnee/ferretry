import { describe, expect, it } from 'bun:test';
import { childLanes, embedTaskOf, embedSpecOf, groupEmbedLanes } from '../../../app/lib/embed-lanes.ts';
import { NO_BOARD_FILTERS } from '../../../app/lib/board-model.ts';
import { boardModelOf, boardTask, OTHER_PROJECT } from './board-support.ts';

describe('embedSpecOf: what a block named', () => {
  it('reads a card, a list and a parent', () => {
    expect(embedSpecOf({ kind: 'card', id: 'F1' })).toEqual({ kind: 'card', id: 'F1' });
    expect(embedSpecOf({ kind: 'cards', ids: ['F1', 'F2'] })).toEqual({ kind: 'cards', ids: ['F1', 'F2'] });
    expect(embedSpecOf({ kind: 'children', parent: 'F7' })).toEqual({ kind: 'children', parent: 'F7' });
  });

  it('draws nothing for a value it cannot name', () => {
    for (const value of [
      null,
      undefined,
      'F1',
      7,
      {},
      { kind: 'card' },
      { kind: 'cards', ids: [1] },
      { kind: 'children' },
    ])
      expect(embedSpecOf(value)).toBeNull();
  });
});

describe('groupEmbedLanes: the lanes of a mini board', () => {
  it('puts cards under their Work lane in board order, per project', () => {
    const grouped = groupEmbedLanes([
      { task: boardTask('F1', { laneId: 'built', lane: 'built' }) },
      { task: boardTask('F2', { laneId: 'new', lane: 'new' }) },
      { task: boardTask('F4', { laneId: 'built', lane: 'built' }) },
    ]);
    expect(grouped.map(lane => [lane.name, lane.cards.map(entry => entry.task.id)])).toEqual([
      ['Triage', ['F2']],
      ['Built', ['F1', 'F4']],
    ]);
    expect(grouped.map(lane => lane.category)).toEqual(['backlog', 'shipped']);
  });

  it('keeps each project together, in the order its first card was listed', () => {
    const grouped = groupEmbedLanes([
      { task: boardTask('F1', { laneId: 'built', lane: 'built' }) },
      { task: boardTask('F2', { laneId: 'new', lane: 'new', projectId: OTHER_PROJECT }) },
      { task: boardTask('F3', { laneId: 'new', lane: 'new' }) },
    ]);
    expect(grouped.map(lane => lane.name)).toEqual(['Triage', 'Built', 'Triage']);
  });

  it('names a card by this machine, never by what an author typed', () => {
    expect(embedTaskOf(boardTask('F1')).daemonId).toBe(embedTaskOf(boardTask('F2')).daemonId);
    expect(embedTaskOf(boardTask('F1')).task.id).toBe('F1');
  });
});

describe('childLanes: the children of one card by lane', () => {
  it('keeps only the lanes that hold a child', async () => {
    const model = await boardModelOf(
      [
        boardTask('F10'),
        boardTask('F11', { parent: { id: 'F10' } }),
        boardTask('F12', { parent: { id: 'F10' }, laneId: 'built', lane: 'built' }),
        boardTask('F13', { parent: { id: 'F99' } }),
      ],
      { ...NO_BOARD_FILTERS, state: 'all', agents: true },
    );
    const grouped = childLanes(model, 'F10');
    expect(grouped.map(lane => [lane.name, lane.cards.map(entry => entry.task.id)])).toEqual([
      ['Doing', ['F11']],
      ['Built', ['F12']],
    ]);
  });
});
