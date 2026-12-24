/**
 * ONE CALL AT A TIME, for every control that starts one (Talk, a notice's Retry, Resume): while another ferret's call is
 * on, a press asks first, and only the answer's own tap starts. `start` must be called inside the tap (a browser lets sound
 * start only from a gesture); `ask` is drawn anywhere beside the control.
 */
import { type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReadAloudController } from '../../hooks/use-read-aloud.ts';
import type { VoiceModeStore } from '../../lib/voice-mode/voice-mode-state.ts';
import type { CallBoard } from './call-board.ts';
import { EndCallAsk } from './end-call-ask.tsx';
import { useCallName } from './use-call.ts';

export function useOneCall({
  board,
  ferretId,
  store,
  begin,
}: {
  /** Absent for a surface drawn on its own: there is no other call to ask about. */
  readonly board: CallBoard | undefined;
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly begin: () => void;
}): { readonly start: () => void; readonly ask: ReactNode } {
  /** The ferret of the call that is on, while the person is asked whether to end it for this one. */
  const [other, setOther] = useState<string | null>(null);
  const reader = useReadAloudController();
  // Live, so a name that arrives or changes while the question is open is the one it shows.
  const otherName = useCallName(board, other ?? ferretId);
  const start = (): void => {
    const live = board?.live();
    if (live !== undefined && live.ferretId !== ferretId) setOther(live.ferretId);
    else begin();
  };
  const confirm = (running: string): void => {
    setOther(null);
    reader.stop('person');
    store.end(running);
    begin();
  };
  // At the page's root: the control may sit in a row or a paragraph that would trap a sheet.
  const ask =
    other === null
      ? null
      : createPortal(
          <EndCallAsk name={otherName} onCancel={() => setOther(null)} onConfirm={confirm} other={other} />,
          document.body,
        );
  return { start, ask };
}
