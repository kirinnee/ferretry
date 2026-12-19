import { describe, expect, test } from 'bun:test';
import type { NonCardBlock, Task } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { type OpenAgenda, decisionCardsOf, rankDecisions } from '../../../daemon/lib/work/decision-cards.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const laneSets = new Map([[PROJECT, lanes(PROJECT)]]);
const decision = (kind = 'decision', note = 'which?'): NonCardBlock => ({
  kind,
  on: null,
  freedBy: 'owner-decision',
  since: NOW,
  note,
});
const make = (id: string, work: Parameters<typeof workTask>[0] = {}, over: Partial<Task> = {}): Task =>
  workTask({ stage: 'spec', ...work }, { id, ...over });
const agenda = (id: string, tasks: string[], over: Partial<OpenAgenda> = {}): OpenAgenda => ({
  id,
  title: `Decide ${id}`,
  topic: 'A7',
  urgency: 2,
  at: NOW,
  tasks,
  ...over,
});
const rank = (tasks: Task[], agendas: OpenAgenda[], topic?: string) =>
  rankDecisions({ tasks, index: new BoardIndex(tasks, MACHINE), laneSets, agendas, topic });

describe('the owner’s decisions, ranked and joined to their agendas', () => {
  test('one agenda that gates several tasks is one decision that frees them and what waits behind them', () => {
    const tasks = [
      make('F1', { topic: TOPIC }, { worldBlocks: [decision()] }),
      make('F2', {}, { worldBlocks: [decision('approval')], parent: { id: 'F1' } }),
      make('F3', {}, { dependsOn: [{ task: { id: 'F1' }, until: 'done' }] }),
      make('F4', {}, { worldBlocks: [decision()] }),
    ];
    const ranked = rank(tasks, [agenda('A9', ['F1', 'F2']), agenda('A8', ['F4'])]);
    expect(ranked.map(view => view.key)).toEqual(['ask:A9', 'ask:A8']);
    expect(ranked[0]).toMatchObject({
      kind: 'decision',
      blocked: ['F1', 'F2'],
      frees: ['F1', 'F2', 'F3'],
      weight: 6,
      ask: { id: 'A9', title: 'Decide A9', topic: 'A7', urgency: 2, at: NOW },
    });
    expect(ranked[1]).toMatchObject({ blocked: ['F4'], weight: 2 });
  });

  test('a block no agenda names stands alone, asked nowhere yet; a task named by two agendas belongs to the lowest', () => {
    const tasks = [make('F1', {}, { worldBlocks: [decision()] }), make('F2', {}, { worldBlocks: [decision()] })];
    const ranked = rank(tasks, [agenda('A12', ['F2']), agenda('A3', ['F2'])]);
    expect(ranked.map(view => [view.key, view.ask?.id ?? null])).toEqual([
      ['F1:decision', null],
      ['ask:A3', 'A3'],
    ]);
  });

  test('only a decision or an approval is the owner’s; a finished task frees nothing and a freed task leaves the list', () => {
    const tasks = [
      make('F1', {}, { worldBlocks: [decision('owner-action')] }),
      make('F2', { stage: 'done' }, { worldBlocks: [decision()] }),
      make('F3', {}, { worldBlocks: [{ ...decision(), freedAt: NOW }] }),
      make('F4', {}, { worldBlocks: [decision()] }),
    ];
    expect(rank(tasks, []).map(view => view.key)).toEqual(['F4:decision']);
  });

  test('priority weighs what is freed, and an emergency or a deadline is read', () => {
    const tasks = [
      make('F1', { priority: 'urgent', deadline: NOW }, { worldBlocks: [decision()] }),
      make('F2', { emergency: true, deadline: 'not a time' as never }, { worldBlocks: [decision()] }),
      make('F3', { priority: 'low' }, { worldBlocks: [decision()] }),
    ];
    expect(rank(tasks, []).map(view => [view.key, view.weight])).toEqual([
      ['F2:decision', 16],
      ['F1:decision', 8],
      ['F3:decision', 1],
    ]);
  });

  test('narrowed to a topic: the decisions that block a task of it, or are asked on it', () => {
    const tasks = [
      make('F1', { topic: TOPIC }, { worldBlocks: [decision()] }),
      make('F2', { topic: { ferret: 'lead', id: 'A8' } }, { worldBlocks: [decision()] }),
      make('F3', { topic: { ferret: 'lead', id: 'A9' } }, { worldBlocks: [decision()] }),
    ];
    const agendas = [agenda('A20', ['F3'], { topic: 'A8' })];
    expect(rank(tasks, agendas, 'A7').map(view => view.key)).toEqual(['F1:decision']);
    expect(rank(tasks, agendas, 'A8').map(view => view.key)).toEqual(['F2:decision', 'ask:A20']);
    expect(rank(tasks, agendas, 'A99')).toEqual([]);
    expect(rank(tasks, agendas)).toHaveLength(3);
  });

  test('the cards carry the standing the ranking reads: dependencies by status, stage, parent, leaf', () => {
    const blocker = make('F9', { stage: 'work' });
    const tasks = [
      make(
        'F1',
        { stage: 'plans' },
        {
          dependsOn: [
            { task: { id: 'F9' }, until: 'shipped' },
            { task: { id: 'F5', machineId: 'elsewhere' }, until: 'shipped' },
          ],
        },
      ),
      make('F2', { stage: 'proven' }, { parent: { id: 'F1' } }),
      make('F3', { stage: 'weird' as never }),
      make('F4', {}, { dropped: { reason: 'no', at: NOW } }),
      boardTask({ id: 'F5' }),
      boardTask({ id: 'F6', laneId: 'closed' }),
      make('F7', {}, { parent: { id: 'F5', machineId: 'elsewhere' } }),
    ];
    const cards = decisionCardsOf(tasks, new BoardIndex([...tasks, blocker], MACHINE), laneSets, []);
    expect(cards.map(card => [card.id, card.state, card.parent, card.leaf])).toEqual([
      ['F1', 'ready', null, false],
      ['F2', 'proving', 'F1', true],
      ['F3', 'ready', null, true],
      ['F4', 'dropped', null, true],
      ['F5', 'ready', null, true],
      ['F6', 'done', null, true],
      ['F7', 'spec', null, true],
    ]);
    expect(cards[0]!.blocks).toEqual([{ kind: 'build-after', on: 'F9', freedBy: 'built', open: true }]);
  });
});
