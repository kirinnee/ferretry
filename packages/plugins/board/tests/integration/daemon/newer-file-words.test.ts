/**
 * A board file another version of Ferretry wrote is refused (left untouched) but is not damaged: the store's refusal says
 * so in the kernel's one sentence, and real damage keeps the board's fixed words.
 */
import { expect, test } from 'bun:test';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { refusalOf } from '../../../daemon/adapters/store/sqlite-task-store.ts';

test('refusalOf says so for a schema difference and keeps the fixed words for real damage', () => {
  const newer = refusalOf({
    kind: 'damaged',
    damage: { file: 'board.sqlite', reason: 'schema', sentence: NEWER_FILE_WORDS },
  });
  const broken = refusalOf({
    kind: 'damaged',
    damage: { file: 'board.sqlite', reason: 'unparsable', sentence: 'board.sqlite cannot be read' },
  });
  expect(newer).toBeInstanceOf(BoardUnavailableError);
  expect(newer.message).toBe(NEWER_FILE_WORDS);
  expect(broken.message).toBe('the board cannot be reached right now');
});
