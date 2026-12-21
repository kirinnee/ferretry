import { useSyncExternalStore } from 'react';
import type { CallBoard } from './call-board.ts';

const NEVER = (): (() => void) => () => undefined;

/** One fact off the board, live. With no board (a surface drawn on its own) it is what `read` says of nothing. */
export function useCall<T>(board: CallBoard | undefined, read: (board: CallBoard | undefined) => T): T {
  return useSyncExternalStore(
    board?.subscribe ?? NEVER,
    () => read(board),
    () => read(board),
  );
}
