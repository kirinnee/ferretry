/**
 * WHAT A YES LETS THROUGH, on the plain card: a question the program asks for a ferret holds the command, or the whole start, in parts of its own
 * that the board's line does not carry. They are read when the card stands, and a yes waits until they are on the screen: nobody allows what they
 * could not see. With the Agenda on, its own card does the same (`right-question-kind.tsx`).
 */
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import { type AskPart, reasonOf } from './asks-api.ts';
import type { WaitingAsk } from './asks-model.ts';

type Parts =
  | { readonly status: 'none' }
  | { readonly status: 'reading' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'ready'; readonly parts: readonly AskPart[] };

export type ReadParts = (ask: WaitingAsk) => Promise<readonly AskPart[]>;

/** The words that give nothing: they never wait. */
const GIVES_NOTHING: ReadonlySet<string> = new Set(['No', 'Not now', 'Reject']);

/** A part that only tells more about the question stays folded, as on the Agenda's card; every other one holds what is allowed and stands open. */
const tellsMore = (part: AskPart): boolean => /^more\b/iu.test(part.name.trim());

/** Whether this option waits for the parts of the question. */
export const waitsForParts = (parts: Parts, label: string): boolean =>
  (parts.status === 'reading' || parts.status === 'failed') && !GIVES_NOTHING.has(label);

/** The parts of a question the program asked; every other question has all its words on the card already. */
export function useAskParts(ask: WaitingAsk, read: ReadParts | undefined) {
  const asked = ask.item.raisedBy === 'daemon' && ask.item.ask?.kind === 'multiple-choice' ? read : undefined;
  const [parts, setParts] = useState<Parts>({ status: asked === undefined ? 'none' : 'reading' });
  const [tries, setTries] = useState(0);
  const { ferret, item } = ask;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for another question, another version of it, or a press of Try again.
  useEffect(() => {
    if (asked === undefined) return setParts({ status: 'none' });
    let over = false;
    setParts({ status: 'reading' });
    asked(ask).then(
      found => over || setParts({ status: 'ready', parts: found }),
      (error: unknown) => over || setParts({ status: 'failed', message: reasonOf(error) }),
    );
    return () => {
      over = true;
    };
  }, [asked, ferret.id, item.id, item.askVersion, tries]);
  return { parts, again: useCallback(() => setTries(before => before + 1), []) };
}

export function AskParts({ parts, again }: { readonly parts: Parts; readonly again: () => void }) {
  if (parts.status === 'none') return null;
  if (parts.status === 'reading')
    return <p className="m-0 min-w-0 text-cell leading-base text-muted">Reading what this allows…</p>;
  if (parts.status === 'failed')
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
          The whole text could not be read: {parts.message}
        </p>
        <Button onClick={again} type="button" variant="secondary">
          Try again
        </Button>
      </div>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2" data-ask-parts="">
      {parts.parts.map(part =>
        tellsMore(part) ? (
          <details className="min-w-0" key={part.name}>
            <summary className="cursor-pointer text-cell text-muted">{part.name}</summary>
            <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words text-cell text-fg-soft">{part.body}</pre>
          </details>
        ) : (
          <section className="min-w-0" key={part.name}>
            <h4 className="m-0 text-cell text-muted">{part.name}</h4>
            <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words font-mono text-cell text-fg-soft">
              {part.body}
            </pre>
          </section>
        ),
      )}
    </div>
  );
}
