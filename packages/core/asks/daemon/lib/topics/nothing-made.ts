import type { AskId } from '../../../contract/v2/index.ts';
import { AskForbiddenError, AskNotFoundError, AskRefusedError } from '../../../contract/v2/index.ts';

/** What an add with `--same-as` answers besides its number (`same-as.ts`): the item it stands with now, and until when that can be taken back. */
export interface JoinedAtOnce {
  readonly into: AskId;
  readonly undoUntil: string;
  readonly notes: readonly string[];
}

/** Every refusal of it says that nothing was made, and the way that is left: a ferret with a question of its own never stands before a wall. */
export function nothingMade(error: unknown): unknown {
  if (
    !(error instanceof AskNotFoundError) &&
    !(error instanceof AskRefusedError) &&
    !(error instanceof AskForbiddenError)
  )
    return error;
  const why = `Nothing was made: ${error.message}.`;
  if (error.code === 'busy') return new AskRefusedError(`${why} Say the same command again.`, 'busy');
  const said = `${why} To ask it for itself: fy agenda add --file <the same file> --new --reason "<why it needs an answer of its own>"`;
  return error instanceof AskForbiddenError ? new AskForbiddenError(said) : new AskRefusedError(said, 'invalid');
}

export async function orNothingMade<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw nothingMade(error);
  }
}
