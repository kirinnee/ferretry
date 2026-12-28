/**
 * What the owner pressed a moment ago (`lib/answered-notice.ts`), over the item or the list the press led to, with the Undo of a Later.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { answeredNotice } from '../lib/answered-notice.ts';
import { Button } from '../shell.ts';

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

interface Pressed {
  readonly line: string;
  readonly nth: number;
  readonly undo: (() => Promise<unknown>) | undefined;
}

/** What was pressed last, or nothing. */
const pressedNow = (): Pressed | null => {
  const line = answeredNotice.snapshot();
  return line === null ? null : { line, nth: answeredNotice.nth(), undo: answeredNotice.undo() };
};

function PressedLine({ pressed: { line, nth, undo } }: { readonly pressed: Pressed }) {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wrong = (): string | undefined => answeredNotice.instead(nth);
  const instead = useSyncExternalStore(answeredNotice.subscribe, wrong, wrong);
  return (
    <p className="fy-ask-page__line" data-agenda-answered="" role={instead === undefined ? 'status' : 'alert'}>
      {said ?? instead ?? line}
      {undo === undefined || said !== null || instead !== undefined ? null : (
        <>
          {' '}
          <Button
            busy={busy}
            data-answered-undo=""
            disabled={busy}
            onClick={() => {
              setBusy(true);
              undo().then(
                () => setSaid('Undone. It is back in your list.'),
                (failure: unknown) => setSaid(`Could not undo: ${wordsOf(failure)}`),
              );
            }}
            size="sm"
            type="button"
            variant="quiet"
          >
            Undo
          </Button>
        </>
      )}
    </p>
  );
}

/** On the item a press led to: it stays as long as that page, for a line that went away would move the buttons under a thumb. */
export function PressedBefore() {
  const [pressed] = useState(pressedNow);
  useEffect(() => answeredNotice.clear(), []);
  return pressed === null ? null : <PressedLine pressed={pressed} />;
}

/** Whether a press a moment ago led to the page that opens now. */
export const ledHere = (): boolean => answeredNotice.snapshot() !== null;

/** Over a list: it goes by itself. */
export function AnsweredLine() {
  const line = useSyncExternalStore(answeredNotice.subscribe, answeredNotice.snapshot, answeredNotice.snapshot);
  const pressed = line === null ? null : pressedNow();
  return pressed === null ? null : <PressedLine key={pressed.line} pressed={pressed} />;
}
