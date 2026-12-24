/**
 * WORDS LEFT BEHIND BY A CHANGED QUESTION: what he had typed or picked for a question that was then reworded or taken out. Nothing typed is
 * erased by a change from the other side; it is shown with the OLD question, never filled in by itself, never sent, never counted as answered.
 * Each block has its own Copy (Copied; a browser that refuses leaves the words selectable and the page says so) and Remove.
 */

import { useState } from 'react';
import { forgetKept, peekKept } from '../../hooks/use-kept.ts';
import { type LeftWords, wordsOfKept } from '../../lib/form-values.ts';
import { Button } from '../../shell.ts';
import './left-words.css';

export function LeftBlock({
  words,
  heading = 'You had typed for the old question:',
  onRemove,
}: {
  readonly words: LeftWords;
  readonly heading?: string;
  readonly onRemove: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'refused'>('idle');
  return (
    <div className="fy-left" data-left-words="">
      <p className="fy-left__line">{heading}</p>
      <p className="fy-left__line" data-left-question="">
        {words.question}
      </p>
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

/** What a kept entry holds as words: a form's draft, or a long form's entry (its form is inside it). */
const wordsOfEntry = (raw: string): readonly LeftWords[] => {
  try {
    const body: unknown = JSON.parse(raw);
    if (typeof body === 'object' && body !== null && typeof (body as { form?: unknown }).form === 'string')
      return wordsOfKept((body as { form: string }).form);
  } catch {
    // not a long form's entry: a form's own draft
  }
  return wordsOfKept(raw);
};

/**
 * WORDS TYPED FOR AN EARLIER ROUND: the ferret moved on to the next round (an answer from another device), and what was half typed for the
 * round before lies in this device's storage. It is shown at the top of the new round, with Remove taking that round's entry away for good.
 */
export function EarlierWords({ owner, keys }: { readonly owner: object; readonly keys: readonly string[] }) {
  const [removed, setRemoved] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `removed` is the signal that an entry was taken away
  const found = keys.flatMap(key => wordsOfEntry(peekKept(owner, key)).map(words => ({ key, words })));
  if (found.length === 0) return null;
  return (
    <div className="fy-left__earlier" data-earlier-words="">
      {found.map(({ key, words }) => (
        <LeftBlock
          heading="You had typed for an earlier question:"
          key={`${key}\u0000${words.id}\u0000${words.answer}`}
          onRemove={() => {
            forgetKept(owner, key);
            setRemoved(count => count + 1);
          }}
          words={words}
        />
      ))}
    </div>
  );
}
