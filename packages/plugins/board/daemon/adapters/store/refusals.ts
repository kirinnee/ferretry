/** How a failed board statement reads to a caller (split out of the store to keep it under its size cap). */
import type { DbFailure } from '@ferretry/kernel/worker-db';
import { BoardError, BoardUnavailableError } from '../../lib/board/index.ts';

export const staleError = (): BoardError =>
  new BoardError(
    'version-conflict',
    'the task changed while you were writing it; read it again and retry (nothing was written)',
  );

export function refusalOf(failure: DbFailure): Error {
  switch (failure.kind) {
    case 'stale':
      return staleError();
    case 'conflict':
      return new BoardError('invalid', `request ${failure.requestId} was already used for another request`);
    case 'caller-full':
      return new BoardUnavailableError(`${failure.caller} already holds as many request ids as one caller may`);
    case 'busy':
      return new BoardUnavailableError('the board database is busy');
    case 'timeout':
      return new BoardUnavailableError('the board database did not answer in time');
    case 'too-large':
      return new BoardUnavailableError(`a board read or write was ${failure.bytes} bytes, over the ${failure.cap} cap`);
    case 'damaged':
      return new BoardUnavailableError(failure.damage.sentence);
    case 'lease-lost':
      return new BoardUnavailableError(`the lease on effect ${failure.effectId} is no longer held`);
    case 'upgrading':
      return new BoardUnavailableError(
        `the board's saved data is being upgraded${failure.percent === undefined ? '' : ` (${failure.percent}%)`}`,
      );
    case 'failed':
      return new BoardUnavailableError(failure.message);
  }
}
