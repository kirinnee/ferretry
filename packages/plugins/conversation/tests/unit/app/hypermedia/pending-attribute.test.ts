import { expect, it } from 'bun:test';
import { PENDING_PROSE_ATTRIBUTE } from '@ferretry/app';
import { PENDING_READING_ATTRIBUTE } from '../../../../app/hypermedia/plain-fallback.tsx';

/**
 * A Work body holds itself back while a prose view inside it is pending (`WorkStage`), and it finds that view by an
 * attribute the app names. Conversation's own pending marker must be the same word, or a body would be shown too early.
 */
it('marks a message still being read with the attribute a Work body waits on', () => {
  expect(PENDING_READING_ATTRIBUTE).toBe(PENDING_PROSE_ATTRIBUTE);
});
