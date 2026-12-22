/** Where the host's call draws its own notices while the ferret's chat is on screen. */
import { useLayoutEffect, useState } from 'react';
import type { CallBoard, CallTurn } from './call-board.ts';

export function CallViewAnchor({
  board,
  ferretId,
  turn,
}: {
  readonly board: CallBoard;
  readonly ferretId: string;
  readonly turn: CallTurn | undefined;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(
    () => (element === null ? undefined : board.show(ferretId, { element, turn })),
    [board, ferretId, element, turn],
  );
  return <div className="contents" data-voice-call-view="" ref={setElement} />;
}
