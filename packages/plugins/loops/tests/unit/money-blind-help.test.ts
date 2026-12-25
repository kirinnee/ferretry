import { expect, test } from 'bun:test';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { blindHelp } from '../../daemon/lib/rounds/money-blind.ts';

/** The help of the blind item takes the DATABASE'S OWN words from the store's real error (`LoopsStoreError.failure`), not from the function's guess. */
const FREE = 'Free some space on this computer. Then choose Go on on the task.';

test('a full disk, said by the database through the real store error, tells Kirin to free space', () => {
  const error = new LoopsStoreError({ kind: 'failed', message: 'database or disk is full' });
  expect(error.message).not.toContain('disk is full');
  expect(blindHelp(error)).toBe(FREE);
});

test('a file another version wrote, through the real store error, says its own sentence and never "free space"', () => {
  const error = new LoopsStoreError({
    kind: 'damaged',
    damage: { file: 'state/loops/loops.sqlite', reason: 'schema', sentence: NEWER_FILE_WORDS },
  } as never);
  const help = blindHelp(error);
  expect(help).toContain(NEWER_FILE_WORDS);
  expect(help).not.toContain('Free some space');
});

test("another database failure gets the generic sentence with the database's words (a different failed message, a damaged file that is not newer)", () => {
  const failed = blindHelp(new LoopsStoreError({ kind: 'failed', message: 'SQLITE_IOERR disk I/O error' }));
  expect(failed).toContain('SQLITE_IOERR disk I/O error');
  expect(failed).toContain('Restart Ferretry');
  expect(failed).not.toContain('Free some space');
  const damaged = blindHelp(
    new LoopsStoreError({
      kind: 'damaged',
      damage: { file: 'state/loops/loops.sqlite', reason: 'corrupt', sentence: 'bad pages' },
    } as never),
  );
  expect(damaged).toContain('Restart Ferretry');
  expect(damaged).not.toContain('Free some space');
  expect(damaged).not.toContain(NEWER_FILE_WORDS);
});

test('an error that is not the store\'s is read as before: a plain "no space left" still says free space', () => {
  expect(blindHelp(new Error('ENOSPC: no space left on device'))).toBe(FREE);
  expect(blindHelp('plain text')).toContain('Restart Ferretry');
});
