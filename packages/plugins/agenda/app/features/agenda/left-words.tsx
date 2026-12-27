/**
 * WORDS LEFT BEHIND BY A CHANGED QUESTION, where no message box can take them (`carry-words.ts` puts typed words back into the form, the page puts
 * the rest into the message box): shown with the OLD question, never sent, never counted as answered.
 * Each block has its own Copy (Copied; a browser that refuses leaves the words selectable and the page says so) and Remove.
 */

import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { LeftWords } from '../../lib/form-values.ts';
import { Button } from '../../shell.ts';
import './left-words.css';

/**
 * UNDO OF A REMOVE: the last thing taken away can be brought back until this page is closed. It lives only in the memory of the page (a
 * closure that writes the words back); nothing about it is stored, so a reload or a closed page makes the Remove final, as it was.
 */
export function useUndo(): {
  readonly hold: (restore: () => void) => void;
  /** The way back is gone (the round was answered, the page's words are another's now). */
  readonly clear: () => void;
  readonly line: ReactNode;
} {
  const [restore, setRestore] = useState<(() => void) | null>(null);
  const place = useRef<HTMLParagraphElement>(null);
  // At 390 the line may be below the screen after the press: it is brought into view once, never again while he types.
  useEffect(() => {
    if (restore !== null) place.current?.scrollIntoView?.({ block: 'nearest' });
  }, [restore]);
  return {
    hold: next => setRestore(() => next),
    clear: () => setRestore(null),
    line:
      restore === null ? null : (
        <p className="fy-left__undo" data-left-undo="" ref={place} role="status">
          Removed.{' '}
          <Button
            data-left-undo-button=""
            onClick={() => {
              restore();
              setRestore(null);
            }}
            size="sm"
            type="button"
            variant="quiet"
          >
            Undo
          </Button>
        </p>
      ),
  };
}

export function LeftBlock({
  words,
  earlier = false,
  onRemove,
}: {
  readonly words: LeftWords;
  /** The question's title is the same, only its words changed: one line says so, and no second line repeats the title. */
  readonly earlier?: boolean;
  readonly onRemove: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'refused'>('idle');
  return (
    <div className="fy-left" data-left-words="">
      {earlier ? (
        <p className="fy-left__line" data-left-question="">
          {`Typed for an earlier wording of “${words.question}”:`}
        </p>
      ) : (
        <>
          <p className="fy-left__line">You had typed for the old question:</p>
          <p className="fy-left__line" data-left-question="">
            {words.question}
          </p>
        </>
      )}
      <p className="fy-left__text" data-left-answer="">
        {words.answer}
      </p>
      <div className="fy-left__actions">
        <Button
          onClick={() => {
            const written = globalThis.navigator?.clipboard?.writeText(`${words.question}\n${words.answer}`);
            if (written === undefined) return setCopy('refused');
            written.then(
              () => setCopy('copied'),
              () => setCopy('refused'),
            );
          }}
          size="sm"
          type="button"
          variant="quiet"
        >
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </Button>
        <Button data-left-remove="" onClick={onRemove} size="sm" type="button" variant="quiet">
          Remove
        </Button>
      </div>
      {copy === 'refused' ? (
        <p className="fy-left__line" data-left-refused="" role="status">
          Your browser would not copy. Select the words above and copy them yourself.
        </p>
      ) : null}
    </div>
  );
}
