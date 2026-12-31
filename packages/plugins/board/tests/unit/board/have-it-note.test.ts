import { describe, expect, test } from 'bun:test';
import { CardActionRequestSchema, type Task, type TaskEvent } from '../../../contract/index.ts';
import { type BoardCaller, BoardService } from '../../../daemon/lib/board/index.ts';
import { boardTask, MemoryBoardStore, NOW, world } from './support.ts';

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const SAY = CardActionRequestSchema.parse({ action: 'note', text: 'I have it' });
const ago = (minutes: number): string => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
const made = boardTask().history[0] as TaskEvent;
const said = (minutes: number, by: string): TaskEvent =>
  ({
    seq: 2,
    at: ago(minutes),
    actor: { kind: 'ferret', name: by, ferret: by },
    type: 'note',
    text: 'I have it',
  }) as never;

/** How many words the story of `task` holds after `caller` said that it has it. */
const wordsAfter = async (task: Task, caller: BoardCaller): Promise<number> => {
  const ports = world({ store: new MemoryBoardStore([task]) });
  const { card } = await new BoardService(ports).act('F1', SAY, caller);
  expect(card.id).toBe('F1' as never);
  return (ports.store.cards.get('F1') as Task).history.filter(event => event.type === 'note').length;
};

describe('the word of a ferret that it has a task, in the story', () => {
  test('is one note, and none more when it is said again within ten minutes', async () => {
    expect(await wordsAfter(boardTask(), LEAD)).toBe(1);
    expect(await wordsAfter(boardTask({ history: [made, said(5, 'lead')] }), LEAD)).toBe(1);
  });

  test('is a new one later, after another ferret said it, and after something ended it', async () => {
    expect(await wordsAfter(boardTask({ history: [made, said(11, 'lead')] }), LEAD)).toBe(2);
    expect(await wordsAfter(boardTask({ history: [made, said(5, 'mara')] }), LEAD)).toBe(2);
    const given = { seq: 3, at: ago(4), actor: made.actor, type: 'assigned', from: 'mara', to: 'lead' } as never;
    expect(await wordsAfter(boardTask({ history: [made, said(5, 'lead'), given] }), LEAD)).toBe(2);
  });

  test('is nothing on a task that is over; the same words of a person are the note they wrote', async () => {
    const dropped = boardTask({ dropped: { reason: 'no', at: ago(5), by: made.actor } as never });
    expect(await wordsAfter(dropped, LEAD)).toBe(0);
    expect(await wordsAfter(boardTask(), { kind: 'owner', via: 'admin-token' })).toBe(1);
  });
});
