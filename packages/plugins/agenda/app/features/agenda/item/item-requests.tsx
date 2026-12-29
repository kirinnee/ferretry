/**
 * A REQUEST ON AN ITEM: the one card of the shell (`RequestHere`), found by its number, with the machine's own word on how it ended. ONE on the item: the card
 * stands under "Now" and its buttons at the bottom of the item. SEVERAL, or one beside a document to approve: each in its own tab with its buttons in the card, and a
 * line in "To do" that ticks itself. Nothing here says what a yes does: the card does.
 */
import type { ShownRequest } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useEffect, useRef } from 'react';
import { pacificClock } from '../../../lib/ask-time.ts';
import { requestEnd } from '../../../lib/item-requests.ts';
import { RequestHere, RequestLine, useRequestFeed } from '../../../shell.ts';
import './item-acts.css';

export function RequestOnItem({
  daemon,
  request,
  buttonsAt,
  onOpen,
  onPressed,
  onAnswered,
  onStands,
}: {
  readonly daemon: string;
  readonly request: ShownRequest;
  /** The bottom of the item, for the one Request of an item; left out: in the card. */
  readonly buttonsAt?: HTMLElement | null | undefined;
  /** Its own page. */
  readonly onOpen?: ((id: ShownRequest['id']) => void) | undefined;
  readonly onPressed?: ((request: string) => void) | undefined;
  readonly onAnswered?: ((request: string, only?: 'yes') => void) | undefined;
  readonly onStands?: ((stands: boolean) => void) | undefined;
}): ReactNode {
  const end = requestEnd(request, pacificClock);
  return (
    <div className="fy-act" data-item-request={request.id} data-item-request-state={request.state}>
      <RequestHere
        ask={request.id}
        buttonsAt={buttonsAt}
        daemon={daemon}
        key={request.id}
        onPage={onOpen === undefined ? undefined : () => onOpen(request.id)}
        onAnswered={only => onAnswered?.(request.id, only)}
        onPressed={() => onPressed?.(request.id)}
        onStands={onStands}
        over={end === undefined ? undefined : <RequestLine {...end} />}
        surface="item"
      />
    </div>
  );
}

/** What each is called in a tab and in the list: the card's own title while it waits, else its place among the Requests of this item. */
export function useRequestNames(daemon: string): (request: string, nth: number) => string {
  const feed = useRequestFeed(daemon);
  return (request, nth) => feed?.cards.find(card => card.ask === request)?.title ?? `Request ${String(nth)}`;
}

/** The lines of "To do" for the Requests: ticked by the machine alone, wherever they were answered. A press on one opens its tab. */
export function RequestsTodo({
  daemon,
  requests,
  onOpen,
}: {
  readonly daemon: string;
  readonly requests: readonly ShownRequest[];
  readonly onOpen: (request: string) => void;
}) {
  const nameOf = useRequestNames(daemon);
  return (
    <section aria-label="Requests" className="fy-act__todo" data-requests-todo="">
      <ul className="fy-item__stepList">
        {requests.map((request, at) => {
          const end = requestEnd(request, pacificClock);
          const yes = request.ended?.said === 'yes';
          return (
            <li
              className="fy-act__row"
              data-done={end === undefined ? undefined : ''}
              data-request-line={request.id}
              key={request.id}
            >
              <span aria-hidden="true" className="fy-act__tick" data-on={yes ? '' : undefined}>
                {yes ? '✓' : ''}
              </span>
              <button className="fy-act__open" onClick={() => onOpen(request.id)} type="button">
                <span className="fy-act__name">{nameOf(request.id, at + 1)}</span>
                <span className="fy-act__state">{end?.words ?? 'Read and answer'}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Tried this often, this many ms apart: the machine's list and its record of the end can come a moment after one another. */
const AGAIN = { times: 5, ms: 2_000 };

/**
 * A Request that stood open here has left the machine's list: it is over, whoever answered it and wherever. The item is read again, so its line says how it ended also
 * where the word that something changed was never heard (the connection was away for a while).
 */
export function useReadWhenOver(daemon: string, requests: readonly ShownRequest[], readAgain: () => void): void {
  const feed = useRequestFeed(daemon);
  const stood = useRef(new Set<string>());
  const listed = new Set(feed?.cards.map(card => card.ask));
  for (const request of requests) if (listed.has(request.id)) stood.current.add(request.id);
  const sure = feed !== undefined && feed.reading === 0 && feed.failed === 0;
  const over = sure
    ? requests
        .filter(request => request.state === 'open' && !listed.has(request.id) && stood.current.has(request.id))
        .map(request => request.id)
        .join(' ')
    : '';
  const read = useRef(readAgain);
  read.current = readAgain;
  useEffect(() => {
    if (over === '') return undefined;
    read.current();
    let left = AGAIN.times - 1;
    const timer = setInterval(() => {
      if (left === 0) clearInterval(timer);
      else read.current();
      left = Math.max(0, left - 1);
    }, AGAIN.ms);
    return () => clearInterval(timer);
  }, [over]);
}

/** One press, not two: the last Request was answered on the item itself and the machine's record has it, so the item is read as well. Told once. */
export function ReadWithIt({ when, read }: { readonly when: boolean; readonly read: () => void }) {
  const told = useRef(read);
  told.current = read;
  useEffect(() => {
    if (when) told.current();
  }, [when]);
  return null;
}
