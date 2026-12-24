/**
 * WORDS LEFT BEHIND BY A CHANGED QUESTION: what he had typed or picked for a question that was then reworded or taken out. Nothing typed is
 * erased by a change from the other side; it is shown with the OLD question, never filled in by itself, never sent, never counted as answered.
 * Each block has its own Copy (Copied; a browser that refuses leaves the words selectable and the page says so) and Remove.
 */

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { forgetKept, peekKept, putKept } from '../../hooks/use-kept.ts';
import { type LeftWords, wordsOfKept } from '../../lib/form-values.ts';
import { itemDraftKey } from '../../lib/item-page.ts';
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
  heading = 'You had typed for the old question:',
  earlier = false,
  onRemove,
}: {
  readonly words: LeftWords;
  readonly heading?: string;
  /** The question's title is the same, only its words changed: one line says so, and no second line repeats the title. */
  readonly earlier?: boolean;
  /** None: the block is one of several in a group that has ONE Remove of its own. */
  readonly onRemove?: () => void;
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
          <p className="fy-left__line">{heading}</p>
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
        {onRemove === undefined ? null : (
          <Button data-left-remove="" onClick={onRemove} size="sm" type="button" variant="quiet">
            Remove
          </Button>
        )}
      </div>
      {copy === 'refused' ? (
        <p className="fy-left__line" data-left-refused="" role="status">
          Your browser would not copy. Select the words above and copy them yourself.
        </p>
      ) : null}
    </div>
  );
}

/** What a kept entry holds as words: a form's draft, or a long form's entry (its form is inside it). */
const wordsOfEntry = (raw: string): readonly LeftWords[] => {
  try {
    const body = JSON.parse(raw) as { form?: unknown; wrote?: unknown };
    if (typeof body === 'object' && body !== null && typeof body.form === 'string') {
      const words = wordsOfKept(body.form);
      const wrote =
        typeof body.wrote === 'object' && body.wrote !== null
          ? Object.entries(body.wrote as Record<string, { title?: unknown; text?: unknown }>).flatMap(([id, each]) =>
              typeof each?.title === 'string' && typeof each.text === 'string' && each.text.trim() !== ''
                ? [{ id, question: each.title, answer: each.text }]
                : [],
            )
          : [];
      return [...words, ...wrote.filter(each => !words.some(had => had.answer === each.answer))];
    }
  } catch {
    // not a long form's entry: a form's own draft
  }
  return wordsOfKept(raw);
};

/**
 * WORDS TYPED FOR AN EARLIER ROUND: the ferret moved on to the next round (an answer from another device, or a new round of any kind), and what
 * was half typed for a round before lies in this device's storage (a form's `form/<n>` or a long form's `item/<n>`). One block a round, with ONE
 * Remove that takes that round's entry away for good; a round's lines have their own Copy.
 */
export function EarlierWords({
  owner,
  daemon,
  id,
  rounds,
}: {
  readonly owner: object;
  readonly daemon: string;
  readonly id: string;
  /** How many rounds the thread has now: the ones before the last are the earlier ones. */
  readonly rounds: number;
}) {
  const [, setRemoved] = useState(0);
  const undo = useUndo();
  const keys = Array.from({ length: Math.max(0, rounds - 1) }, (_, at) => [
    `${daemon}/${id}/form/${at + 1}`,
    itemDraftKey(daemon, id, at + 1),
  ]).flat();
  const found = keys.flatMap(key => {
    const words = wordsOfEntry(peekKept(owner, key));
    return words.length === 0 ? [] : [{ key, words }];
  });
  if (found.length === 0 && undo.line === null) return null;
  return (
    <div className="fy-left__earlier" data-earlier-words="">
      {found.map(({ key, words }) => (
        <section
          aria-label="Words typed for an earlier question"
          className="fy-left__round"
          data-earlier-round=""
          key={key}
        >
          {words.map(each => (
            <LeftBlock
              heading="You had typed for an earlier question:"
              key={`${each.id}\u0000${each.question}\u0000${each.answer}`}
              words={each}
            />
          ))}
          <Button
            data-left-remove=""
            onClick={() => {
              const before = peekKept(owner, key);
              forgetKept(owner, key);
              undo.hold(() => {
                putKept(owner, key, before);
                setRemoved(count => count + 1);
              });
              setRemoved(count => count + 1);
            }}
            size="sm"
            type="button"
            variant="quiet"
          >
            Remove
          </Button>
        </section>
      ))}
      {undo.line}
    </div>
  );
}
