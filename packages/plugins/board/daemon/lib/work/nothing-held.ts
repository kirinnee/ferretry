/**
 * A LOOP THAT STOPS HOLDS NOTHING. The route that lifted such a hold and the port call that set one still stand in the contract (an open page of an
 * earlier build may call them); both answer with this one sentence and change nothing.
 */
import type { TaskId } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';

export const nothingHeld = (id: TaskId): BoardError =>
  new BoardError(
    'invalid',
    `nothing is held for the owner any more: who leads &${id} says where it goes (fy task stage ${id} <stage>)`,
  );
