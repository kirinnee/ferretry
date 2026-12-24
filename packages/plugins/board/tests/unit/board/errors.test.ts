import { describe, it } from 'bun:test';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import should from 'should';
import { reraiseBoardError } from '../../../daemon/routes/http.ts';
import { BoardError, BoardUnavailableError, BOARD_UNAVAILABLE_MESSAGE } from '../../../daemon/lib/board/index.ts';

describe('board errors', () => {
  it('should carry the refusal code and who may instead', () => {
    // Act
    const error = new BoardError('forbidden', 'only the owner', ['owner-human']);

    // Assert
    should(error).match({ name: 'BoardError', code: 'forbidden', allowed: ['owner-human'] });
    should(new BoardError('invalid', 'no').allowed).eql([]);
  });

  it('should keep the evidence of an unavailable board out of its message', () => {
    // Act
    const error = new BoardUnavailableError('card F1 at /home/someone/.ferretry/state/board is damaged');

    // Assert
    should(error.message).equal(BOARD_UNAVAILABLE_MESSAGE);
    should(error.detail).containEql('/home/someone');
  });

  it('should say a file another version wrote was changed by another version, and keep real damage on the fixed words', () => {
    // Arrange
    const newer = { file: 'board.sqlite', reason: 'schema', sentence: NEWER_FILE_WORDS } as const;
    const damaged = { file: 'board.sqlite', reason: 'unparsable', sentence: 'board.sqlite cannot be read' } as const;

    // Act
    const asNewer = BoardUnavailableError.fromDamage(newer);
    const asDamaged = BoardUnavailableError.fromDamage(damaged);

    // Assert
    should(asNewer.message).equal(NEWER_FILE_WORDS);
    should(asDamaged.message).equal(BOARD_UNAVAILABLE_MESSAGE);
    should(asDamaged.detail).equal('board.sqlite cannot be read');
    should(() => reraiseBoardError(asNewer)).throw(NEWER_FILE_WORDS);
    should(() => reraiseBoardError(asNewer)).throw({ status: 503, code: 'unavailable' });
    should(() => reraiseBoardError(asDamaged)).throw({
      status: 503,
      message: BOARD_UNAVAILABLE_MESSAGE,
      code: 'unavailable',
    });
  });

  it('should say a newer file for the paths that name their own detail, and keep their detail for anything else', () => {
    // Arrange
    const damage = { file: 'board.sqlite', reason: 'schema', sentence: NEWER_FILE_WORDS } as const;

    // Act
    const asNewer = BoardUnavailableError.fromFailure(
      { kind: 'damaged', damage },
      'the tasks could not be read (damaged)',
    );
    const asBusy = BoardUnavailableError.fromFailure({ kind: 'busy' }, 'the tasks could not be read (busy)');

    // Assert
    should(asNewer.message).equal(NEWER_FILE_WORDS);
    should(asBusy.message).equal(BOARD_UNAVAILABLE_MESSAGE);
    should(asBusy.detail).equal('the tasks could not be read (busy)');
  });
});
