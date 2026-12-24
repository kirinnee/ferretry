/**
 * THE BOX UNDER "CHANGE" ON THE BOARD'S PLAN AND SPEC QUESTION: "What should change?", Send and Cancel. Change is the one answer that needs the
 * owner's words (the lead is told them whole), so it opens this box in place instead of answering at once. What is typed is kept on this
 * device like a half-filled form (`use-kept.ts`), survives a reload and goes when the machine took the answer. Empty words may be sent: then a
 * quiet line says what follows. Words over the limit are never cut and never sent: the line says by how much.
 */

import { Button } from '../../shell.ts';
import { useEffect, useRef } from 'react';
import { CHANGE_LABEL, MESSAGE_WORDS_STAY, overBy, tooLong, WITHOUT_WORDS } from '../../lib/change-words.ts';

export function ChangeWords({
  words,
  onWords,
  id,
  disabled,
  sending,
  focusOnOpen,
  messageWords,
  onSend,
  onCancel,
}: {
  /** The words typed so far: the page keeps them on this device (a reload brings them back; the machine taking the answer lets them go). */
  readonly words: string;
  readonly onWords: (words: string) => void;
  /** Makes the box's own id. */
  readonly id: string;
  readonly disabled: boolean;
  readonly sending: boolean;
  /** The caret goes into the box only when Change was PRESSED, never when a reload brings the box back (a phone's keyboard would move the page). */
  readonly focusOnOpen: boolean;
  /** Words wait in the page's message box: they stay there, and the box says so. */
  readonly messageWords: boolean;
  /** The trimmed words; empty when the owner sends none. */
  readonly onSend: (words: string) => void;
  readonly onCancel: () => void;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  /** The whole block (the box AND Send and Cancel): it is what is brought on screen, so Send shows on a phone too. */
  const block = useRef<HTMLDivElement | null>(null);
  // The caret is in the box, and the box is on screen (never under the keyboard area of a phone).
  useEffect(() => {
    if (!focusOnOpen) return;
    box.current?.focus({ preventScroll: true });
    block.current?.scrollIntoView?.({ block: 'nearest' });
    // The keyboard of a phone opens a moment later and shrinks what is visible: the block is brought into view once more, once.
    const visible = globalThis.visualViewport;
    if (visible === null || visible === undefined) return;
    const again = (): void => {
      block.current?.scrollIntoView?.({ block: 'nearest' });
      visible.removeEventListener('resize', again);
    };
    visible.addEventListener('resize', again);
    return () => visible.removeEventListener('resize', again);
  }, [focusOnOpen]);
  const trimmed = words.trim();
  const over = overBy(words) > 0;
  return (
    <div className="fy-ask-change" data-ask-change="" ref={block}>
      <label className="fy-ask-part__label" htmlFor={`${id}:change-box`}>
        {CHANGE_LABEL}
      </label>
      <textarea
        aria-invalid={over}
        className="fy-ask-page__note"
        id={`${id}:change-box`}
        onChange={event => onWords(event.target.value)}
        ref={box}
        value={words}
      />
      {trimmed === '' ? (
        <p className="fy-ask-page__line" data-ask-change-empty="" role="status">
          {WITHOUT_WORDS}
        </p>
      ) : null}
      {messageWords ? (
        <p className="fy-ask-page__line" data-ask-change-message="" role="status">
          {MESSAGE_WORDS_STAY}
        </p>
      ) : null}
      {over ? (
        <p className="fy-ask-page__line" data-ask-change-long="" role="alert">
          {tooLong(words)}
        </p>
      ) : null}
      <div className="fy-ask-change__actions">
        <Button
          busy={sending}
          data-ask-change-send=""
          disabled={disabled || over}
          onClick={() => onSend(trimmed)}
          size="sm"
          type="button"
          variant="primary"
        >
          Send
        </Button>
        <Button data-ask-change-cancel="" disabled={sending} onClick={onCancel} size="sm" type="button" variant="quiet">
          Cancel
        </Button>
      </div>
    </div>
  );
}
