/**
 * THE ONE LINE A PAGE DRAWS FOR A CHANGE THAT WAITS FOR THE PERSON'S OK (owner order, Dec 28: no page may send a person to Settings to say
 * yes). After the person's own save the Requests window opens by itself; when it is gone (Later, a reload, another tab) the page draws
 * this line and ONE button, "Decide", which opens that same window again. No Confirm of its own, no link to Settings › Files: the window's
 * Allow is the only yes. Presentational: the page says what to do on the press (`openHeldRequest`).
 */
import { Button } from './primitives.tsx';

/** The words every page uses for the line; a page adds what it knows ("It starts at the next restart") after them. */
export const HELD_DECIDE_WORDS = 'Waiting for your OK';

export function HeldDecideLine({
  words = HELD_DECIDE_WORDS,
  onDecide,
  busy = false,
}: {
  readonly words?: string;
  /** Absent when the machine gave no ask for the change: the line then says where it is and draws no button that does nothing. */
  readonly onDecide?: (() => void) | undefined;
  readonly busy?: boolean;
}) {
  return (
    <section
      aria-label={HELD_DECIDE_WORDS}
      className="kt-panel kt-panel--flat py-panel flex flex-wrap items-center gap-3"
      data-held-decide=""
    >
      <p className="m-0 min-w-0 flex-1 text-cell leading-base text-muted">
        {words}
        {onDecide === undefined ? '. It is not in Requests yet.' : ''}
      </p>
      {onDecide === undefined ? null : (
        <Button className="min-h-[44px]" data-held-decide-button="" disabled={busy} onClick={onDecide} type="button">
          Decide
        </Button>
      )}
    </section>
  );
}
