/**
 * Where the host's call draws its own controls and notices while the ferret's chat is on screen. A chat under an opened overlay (an agenda
 * item) is still mounted but cannot be seen or pressed, so it does not count: the call bar with Mute and End stands then.
 */
import { useLayoutEffect, useState } from 'react';
import { usePageCovered } from '../../shell-voice.ts';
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
  const covered = usePageCovered();
  useLayoutEffect(
    () => (element === null || covered ? undefined : board.show(ferretId, { element, turn })),
    [board, ferretId, element, turn, covered],
  );
  return <div className="contents" data-voice-call-view="" ref={setElement} />;
}
