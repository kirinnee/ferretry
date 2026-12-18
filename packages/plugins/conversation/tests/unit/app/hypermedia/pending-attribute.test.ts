import { expect, it } from 'bun:test';
import { PENDING_PROSE_ATTRIBUTE } from '@ferretry/app';
import { PENDING_READING_ATTRIBUTE } from '../../../../app/hypermedia/plain-fallback.tsx';

/**
 * A Work text holds its box at the height it had last time while a prose view inside it is pending (`WorkProse`), and it finds
 * that view by an attribute the app names. Conversation's own pending marker must be the same word, or a box would be released too early.
 */
it('marks a message still being read with the attribute a Work text holds its height on', () => {
  expect(PENDING_READING_ATTRIBUTE).toBe(PENDING_PROSE_ATTRIBUTE);
});
