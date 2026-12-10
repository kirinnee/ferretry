import { describe, it } from 'bun:test';
import should from 'should';
import { CardSchema } from '../../../contract/index.ts';
import { boardTask, NOW } from './support.ts';

const actor = boardTask().createdBy;
const note = (seq: number) => ({ seq, at: NOW, actor, type: 'note' as const, text: `n${seq}` });
const moved = (seq: number) => ({
  seq,
  at: NOW,
  actor,
  type: 'moved' as const,
  from: 'todo',
  to: 'plan',
  backward: false,
  reason: null,
});

describe('a card’s history window', () => {
  it('should accept the whole history and a window of it that rises', () => {
    // Arrange
    const created = boardTask().history[0] as ReturnType<typeof boardTask>['history'][number];

    // Act / Assert
    should(CardSchema.safeParse(boardTask({ history: [created, note(2), note(3)] })).success).equal(true);
    should(CardSchema.safeParse(boardTask({ history: [created, moved(40), note(489), note(490)] })).success).equal(
      true,
    );
    should(CardSchema.safeParse(boardTask({ history: [moved(40), note(490)] })).success).equal(true);
  });

  it('should refuse a window that falls, repeats, opens at 1 without the created event or holds a second one', () => {
    // Arrange
    const created = boardTask().history[0] as ReturnType<typeof boardTask>['history'][number];

    // Act / Assert
    should(CardSchema.safeParse(boardTask({ history: [created, note(3), note(2)] })).success).equal(false);
    should(CardSchema.safeParse(boardTask({ history: [created, note(2), note(2)] })).success).equal(false);
    should(CardSchema.safeParse(boardTask({ history: [note(1)] })).success).equal(false);
    should(CardSchema.safeParse(boardTask({ history: [created, { ...created, seq: 5 }] })).success).equal(false);
  });
});
