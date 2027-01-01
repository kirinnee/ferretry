import { describe, it } from 'bun:test';
import should from 'should';
import {
  type NonCardBlock,
  type Task,
  toReadOf,
  TO_READ_PREFIX,
  UNREAD_KIND,
  unreadOf,
} from '../../../contract/index.ts';
import { applyAction, BoardIndex } from '../../../daemon/lib/board/index.ts';
import { requireRead } from '../../../daemon/lib/board/merge/authority.ts';
import { putWorldBlock } from '../../../daemon/lib/work/blocks-service.ts';
import { inLines, unreadWiring } from '../../../daemon/unread-wiring.ts';
import { MACHINE, NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const AT = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const line = (text: string, minute: number, kind = 'daemon') =>
  ({
    type: 'note',
    text,
    at: AT(minute),
    actor: kind === 'daemon' ? { kind } : { kind, ferret: 'f1' },
    seq: minute,
  }) as never;

describe('what the owner has not read on a task', () => {
  it('should be one entry however many results are behind it, and all of their words are found from its first instant', () => {
    const task = workTask({ stage: 'done' }, { id: 'F1' });
    const first = putWorldBlock(
      task,
      { kind: UNREAD_KIND, note: 'one', freedBy: undefined, nudgeAt: undefined },
      AT(1),
    );
    const other: NonCardBlock = { kind: 'event', on: null, freedBy: 'by-hand', since: AT(0), note: 'rain' } as never;
    const held = { ...task, worldBlocks: [other, ...first.worldBlocks] } as Task;
    const second = putWorldBlock(
      held,
      { kind: UNREAD_KIND, note: 'two', freedBy: undefined, nudgeAt: undefined },
      AT(9),
    );
    should(second.worldBlocks.map(({ kind, note, since }) => [kind, note, since])).eql([
      ['event', 'rain', AT(0)],
      [UNREAD_KIND, 'There is more than one thing to read.', AT(1)],
    ]);
    const story = {
      ...workTask({ stage: 'done' }, { id: 'F1' }),
      worldBlocks: second.worldBlocks,
      history: [
        line(`${TO_READ_PREFIX}an older one, read long ago`, 0),
        line(`${TO_READ_PREFIX}the first`, 1),
        line(`${TO_READ_PREFIX}written by a ferret`, 2, 'ferret'),
        line('told Nova: something', 3),
        line(`${TO_READ_PREFIX}the second`, 9),
      ],
    } as unknown as Task;
    should(toReadOf(story)).eql(['the first', 'the second']);
    should(toReadOf({ ...story, worldBlocks: [] })).eql([]);
    should(unreadOf({ worldBlocks: undefined })).be.undefined();
  });

  it('should keep long words whole over several lines, cut between two words where there are any', () => {
    should(inLines('  a few words ', 100)).eql(['a few words']);
    should(inLines('', 100)).eql([]);
    const words = Array.from({ length: 60 }, (_, at) => `word${String(at)}`).join(' ');
    const lines = inLines(words, 100);
    should(lines.every(each => each.length <= 100)).be.true();
    should(lines.join(' ')).equal(words);
    should(inLines('x'.repeat(250), 100).map(each => each.length)).eql([100, 100, 50]);
  });

  it('should be neither set nor ended by a ferret, and the task neither dropped nor joined away by one', () => {
    const block: NonCardBlock = { kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: AT(1), note: 'x' } as never;
    const task = workTask({ stage: 'built' }, { id: 'F1', worldBlocks: [block] });
    const act = (kind: 'ferret' | 'owner' | 'daemon', action: object, on: Task = task) =>
      applyAction(on, action as never, {
        now: NOW,
        actor: (kind === 'ferret' ? { kind, ferret: 'f1', name: 'Nova' } : { kind }) as never,
        standing: 'owner',
        index: new BoardIndex([on], MACHINE),
      }).task;
    const free = { action: 'unblock', kind: UNREAD_KIND };
    const refused = /ends when the owner has read it: tell the owner on an item that names &F1/u;
    for (const action of [free, { action: 'drop', reason: 'x' }, { action: 'block', kind: UNREAD_KIND, reason: 'x' }])
      should(() => act('ferret', action)).throw(refused);
    should(() => requireRead({ kind: 'ferret', ferret: 'f1' }, task)).throw(refused);
    should(() => requireRead({ kind: 'owner' }, task)).not.throw();
    for (const kind of ['owner', 'daemon'] as const) should(unreadOf(act(kind, free) as Task)).be.undefined();
    // Every other task a ferret drops, and every other wait it frees, as before.
    const plain = workTask({ stage: 'built' }, { id: 'F1' });
    should(act('ferret', { action: 'drop', reason: 'x' }, plain)?.dropped?.reason).equal('x');
    should(() => requireRead({ kind: 'ferret', ferret: 'f1' }, plain)).not.throw();
  });

  it('should put the entry before the words, each once, and end with its reason', async () => {
    const acts: unknown[][] = [];
    const marks = unreadWiring({
      found: { all: async () => ['F7', 'F8', 'F9', 'F10'] as never },
      get: async task =>
        task === ('F10' as never)
          ? undefined
          : workTask(
              { stage: 'built' },
              {
                worldBlocks: [
                  { kind: UNREAD_KIND, note: task === ('F9' as never) ? 'another' : 'a plan waits' },
                ] as never,
              },
            ),
      act: async (...given) => void acts.push(given),
    });
    await marks.put('F1' as never, 'Nobody told you.', 'It is done. '.repeat(200), 'result:F1:1');
    should(acts[0]).eql(['F1', { action: 'block', kind: UNREAD_KIND, reason: 'Nobody told you.' }]);
    should(acts).have.length(3);
    should(acts.slice(1).every(([, act]) => (act as { text: string }).text.startsWith(TO_READ_PREFIX))).be.true();
    should(new Set(acts.slice(1).map(([, , key]) => key)).size).equal(2);
    await marks.end('F1' as never, 'an item tells the owner');
    should(acts.at(-1)).eql(['F1', { action: 'unblock', kind: UNREAD_KIND, reason: 'an item tells the owner' }]);
    should(await marks.tasks()).eql(['F7', 'F8', 'F9', 'F10']);
    // What is no longer true ends by itself; what is, and what says something else, stays.
    acts.length = 0;
    await marks.over(line => line === 'a plan waits', new Set(['F7']), 'it is over');
    should(acts).eql([['F8', { action: 'unblock', kind: UNREAD_KIND, reason: 'it is over' }]]);
  });

  it('should take off every mark it can, and say that one could not be', async () => {
    const ended: string[] = [];
    const marks = unreadWiring({
      found: { all: async () => ['F1', 'F2', 'F3'] as never },
      get: async () =>
        workTask({ stage: 'built' }, { worldBlocks: [{ kind: UNREAD_KIND, note: 'it waits' }] as never }),
      act: async task => {
        if (task === ('F1' as never)) throw new Error('its board is read-only');
        ended.push(task);
      },
    });
    const went = marks.over((_line, task) => task !== 'F3', new Set(), 'it is over');
    await should(went).be.rejectedWith('its board is read-only');
    should(ended).eql(['F2']);
  });
});
