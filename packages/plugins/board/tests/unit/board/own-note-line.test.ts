import { describe, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import should from 'should';
import type { TaskView } from '../../../contract/index.ts';
import { ownNoteLine } from '../../../daemon/lib/board/own-note-line.ts';

const at = (minute: number): Instant => `2026-10-22T12:${String(minute).padStart(2, '0')}:00.000Z` as Instant;
const note = (seq: number, minute: number, actor: unknown, text: string) => ({
  seq,
  at: at(minute),
  actor,
  type: 'note' as const,
  text,
});
const mine = { kind: 'ferret', name: 'Mine', ferret: 'me' };
const theirs = { kind: 'ferret', name: 'Other', ferret: 'other' };
const task = (...history: unknown[]): TaskView => ({ history }) as unknown as TaskView;

describe('ownNoteLine', () => {
  it('should be the newest note the ferret wrote itself, across the tasks it holds, with its time', () => {
    // Arrange
    const held = [task(note(1, 5, mine, 'first')), task(note(1, 30, mine, 'newest'), note(2, 40, theirs, 'not mine'))];

    // Act / Assert
    should(ownNoteLine('me', held)).deepEqual({ kind: 'note', text: 'newest', at: at(30) });
  });

  it('should not count a note the owner, the daemon or another ferret wrote, nor other events', () => {
    // Arrange
    const held = [
      task(
        note(1, 1, { kind: 'owner' }, 'owner'),
        note(2, 2, { kind: 'daemon' }, 'daemon'),
        note(3, 3, theirs, 'other'),
        { seq: 4, at: at(4), actor: mine, type: 'created', laneId: 'x' },
      ),
    ];

    // Act / Assert
    should(ownNoteLine('me', held)).be.undefined();
  });
});
