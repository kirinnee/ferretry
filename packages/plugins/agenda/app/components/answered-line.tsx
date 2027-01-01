/**
 * What the owner pressed or sent a moment ago (`lib/answered-notice.ts`), over the item, the list or the chat it led to, with the Undo of a Later and
 * the way back to an answered item (the owner, 2026-12-29: a reply moves on), for a further line.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { type AnsweredItem, answeredNotice } from '../lib/answered-notice.ts';
import { Button, useRouter } from '../shell.ts';
import { SlidingWords } from './sliding-words.tsx';
import './answered-line.css';

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

interface Pressed {
  readonly line: string;
  readonly nth: number;
  readonly undo: (() => Promise<unknown>) | undefined;
  readonly item: AnsweredItem | undefined;
}

/** What was pressed last, or nothing. */
const pressedNow = (): Pressed | null => {
  const line = answeredNotice.snapshot();
  return line === null
    ? null
    : { line, nth: answeredNotice.nth(), undo: answeredNotice.undo(), item: answeredNotice.item() };
};

/** One row: a long title runs in its place, and what was answered stays beside it. */
function OneRow({ line }: { readonly line: string }) {
  const [, before, title, after] = /^([^“]*“)(.*)(”.*)$/su.exec(line) ?? [];
  return (
    <span className="fy-answered">
      {before === undefined ? null : <span>{before}</span>}
      <SlidingWords title={title ?? line} />
      {after === undefined ? null : (
        <span className="fy-answered__end">
          <SlidingWords title={after} />
        </span>
      )}
    </span>
  );
}

function PressedLine({
  pressed: { line, nth, undo, item },
  onBack,
}: {
  readonly pressed: Pressed;
  /** Opens the answered item again. */
  readonly onBack: (item: AnsweredItem) => void;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wrong = (): string | undefined => answeredNotice.instead(nth);
  const instead = useSyncExternalStore(answeredNotice.subscribe, wrong, wrong);
  return (
    <p className="fy-ask-page__line" data-agenda-answered="" role={instead === undefined ? 'status' : 'alert'}>
      {said === null && instead === undefined ? <OneRow line={line} /> : <span>{said ?? instead}</span>}
      {undo === undefined || said !== null || instead !== undefined ? null : (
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
      )}
      {item === undefined || instead !== undefined ? null : (
        <Button
          data-answered-back=""
          onClick={() => {
            answeredNotice.comeBack(item);
            onBack(item);
          }}
          size="sm"
          type="button"
          variant="quiet"
        >
          Back to it
        </Button>
      )}
    </p>
  );
}

/** On the item a press led to: it stays as long as that page, for a line that went away would move the buttons under a thumb. */
export function PressedBefore() {
  const [pressed] = useState(pressedNow);
  const { navigate } = useRouter();
  useEffect(() => answeredNotice.clear(), []);
  // In place of this item, as the press led here: Back stays the way out.
  return pressed === null ? null : (
    <PressedLine onBack={({ href }) => navigate(href, { replace: true })} pressed={pressed} />
  );
}

/** Whether a press a moment ago led to the page that opens now. */
export const ledHere = (): boolean => answeredNotice.snapshot() !== null;

/** Over a list: it goes by itself. */
export function AnsweredLine() {
  const { navigate } = useRouter();
  const line = useSyncExternalStore(answeredNotice.subscribe, answeredNotice.snapshot, answeredNotice.snapshot);
  const pressed = line === null ? null : pressedNow();
  return pressed === null ? null : (
    <PressedLine key={pressed.line} onBack={({ href }) => navigate(href)} pressed={pressed} />
  );
}

/** Over the message box of a ferret's chat, where an item of it closed after its answer: only what went to this ferret. */
export function AnsweredInChat({
  ferret,
  onBack,
}: {
  readonly ferret: string;
  readonly onBack: (item: AnsweredItem) => void;
}) {
  const line = useSyncExternalStore(answeredNotice.subscribe, answeredNotice.snapshot, answeredNotice.snapshot);
  const pressed = line === null ? null : pressedNow();
  return pressed?.item?.ferret !== ferret || pressed === null ? null : (
    <div className="fy-chat-answers__sent">
      <PressedLine key={pressed.line} onBack={onBack} pressed={pressed} />
    </div>
  );
}
