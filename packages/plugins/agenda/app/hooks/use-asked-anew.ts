/**
 * AN ANSWER BELONGS TO THE QUESTION THAT WAS SEEN. A ferret may ask something else on an item that stands open: the same buttons then stand under another question,
 * and the machine cannot tell, for the press goes under the new one's version. So the first press after such a change sends nothing and says so, however late it
 * comes; the next one counts. A question that takes the place of an answered one is new, not changed: only its first half second takes no press.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { STOOD_STILL } from '../shell.ts';

/** Stands beside the answers from the moment of the change. */
export const ASKED_ANEW = 'This changed while you had it open. Look again, then answer.';
const NOT_SENT = `Not sent. ${ASKED_ANEW}`;
const TOO_SOON = 'Too soon, not sent. Press again.';

interface Asked {
  readonly id: string;
  /** All that is asked, in one word; `undefined` while it is not read. */
  readonly asked: string | undefined;
  /** It takes no answer any more: closed, or answered. An answer that was REFUSED leaves it open, and what is written after that is held like before. */
  readonly over: boolean;
  /** An answer is on its way: what changes meanwhile is judged when it is known whether that answer was taken. */
  readonly sending: boolean;
}

interface Stands {
  readonly id: string;
  readonly asked: string;
  /** When these words came. */
  readonly came: number;
  /** A press counts half a second after this. */
  readonly since: number;
  /** The person knows these words: the page was opened on them, or a press was told of the change. */
  readonly known: boolean;
  readonly over: boolean;
}

/** What stands there after the page was drawn again. Words that stood for less than a second were read by nobody: a page draws what this device kept, then what the machine says. */
const standsNow = (
  before: Stands | undefined,
  { id, asked, over }: Omit<Asked, 'sending'>,
  now: number,
): Stands | undefined => {
  if (before === undefined)
    return asked === undefined
      ? undefined
      : { id, asked, came: now, since: Number.NEGATIVE_INFINITY, known: true, over };
  if (over) return { ...before, known: true, over };
  // The same words, also after an answer that was refused or taken back.
  if (asked === undefined || asked === before.asked) return { ...before, over };
  const wasRead = !before.over && (!before.known || now - before.came >= 2 * STOOD_STILL.ms);
  return { id, asked, came: now, since: now, known: !wasRead, over };
};

export interface AskedAnew {
  /** It changed, and no press was told so yet. */
  readonly changed: boolean;
  /** For a press that answers: why it is not sent, once; nothing when it counts. */
  readonly holds: () => string | undefined;
}

export function useAskedAnew({ id, asked, over, sending }: Asked): AskedAnew {
  const stands = useRef<Stands | undefined>(undefined);
  const [changed, setChanged] = useState(false);
  useLayoutEffect(() => {
    if (sending) return;
    const before = stands.current?.id === id ? stands.current : undefined;
    stands.current = standsNow(before, { id, asked, over }, performance.now());
    setChanged(stands.current?.known === false);
  }, [id, asked, over, sending]);
  const holds = useCallback((): string | undefined => {
    const held = stands.current;
    if (held === undefined) return undefined;
    const now = performance.now();
    if (held.known) return now - held.since < STOOD_STILL.ms ? TOO_SOON : undefined;
    stands.current = { ...held, known: true, since: now };
    setChanged(false);
    return NOT_SENT;
  }, []);
  return { changed, holds };
}
