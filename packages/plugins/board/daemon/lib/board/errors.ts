import { isNewerFile, NEWER_FILE_WORDS, type StateDamage } from '@ferretry/kernel/contract';
import type { DbFailure } from '@ferretry/kernel/worker-db';
import type { BoardErrorCode } from '../../../contract/index.ts';
import type { BoardStanding } from './authority.ts';

/**
 * A refusal in the board protocol's own taxonomy (`BoardErrorCodeSchema`): something the CALLER asked
 * that the board will not do. The message is what the caller reads, so it always says what to do
 * instead; `allowed` names who may do it when the refusal is about authority.
 */
export class BoardError extends Error {
  readonly code: BoardErrorCode;
  readonly allowed: readonly BoardStanding[];

  constructor(code: BoardErrorCode, message: string, allowed: readonly BoardStanding[] = []) {
    super(message);
    this.name = 'BoardError';
    this.code = code;
    this.allowed = allowed;
  }
}

/**
 * The whole message a persistence refusal answers with. Fixed, for the reason `BOARD_SWITCH_UNAVAILABLE_MESSAGE`
 * gives: the API is reachable by every agent on the host, and a message interpolated from the failure
 * would hand each of them the operator's state-home path. The evidence stays in `detail`.
 */
export const BOARD_UNAVAILABLE_MESSAGE = 'the board cannot be reached right now';

/**
 * Board state the daemon holds but refuses to write: a quarantined card (overwriting it would destroy
 * the evidence), or a daemon that has not opened its machine identity yet. Not a {@link BoardError},
 * because the caller did nothing wrong.
 */
export class BoardUnavailableError extends Error {
  readonly detail: string;

  constructor(detail: string, words: string = BOARD_UNAVAILABLE_MESSAGE) {
    super(words);
    this.name = 'BoardUnavailableError';
    this.detail = detail;
  }

  /** What a failed read of the board is, for the paths that name their own detail: a newer file says so, anything else keeps `what` and the kind as its detail. */
  static fromFailure(failure: DbFailure, what: string): BoardUnavailableError {
    return failure.kind === 'damaged'
      ? BoardUnavailableError.fromDamage(failure.damage)
      : new BoardUnavailableError(`${what} (${failure.kind})`);
  }

  /** A database the board could not open: a file another version wrote says so ({@link NEWER_FILE_WORDS}), anything else keeps the fixed words. */
  static fromDamage(damage: StateDamage): BoardUnavailableError {
    return new BoardUnavailableError(
      damage.sentence,
      isNewerFile(damage) ? NEWER_FILE_WORDS : BOARD_UNAVAILABLE_MESSAGE,
    );
  }
}
