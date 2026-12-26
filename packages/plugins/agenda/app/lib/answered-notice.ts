/**
 * "ANSWERED: <ANSWER>", one line that outlives the item page: a press leaves the page at once, and the next item (or the place it goes
 * back to) says what was pressed. Kept in memory only, for a few seconds; it holds an answer's label, never its words.
 */

import { type Sent, sentLine } from './answer-words.ts';

/** How long the line stays before it goes by itself. */
const NOTICE_MS = 8_000;

type Listener = () => void;

let line: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<Listener>();

const changed = (): void => {
  for (const listener of listeners) listener();
};

/** Says what was sent, for a few seconds. */
export const noteAnswered = (sent: Sent | undefined): void => {
  line = sentLine(sent);
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(clearAnswered, NOTICE_MS);
  changed();
};

/** Says that an item was put off, and until when: the page left it at once, so this line is where the owner reads the time. */
export const noteLater = (title: string, at: string): void => {
  line = `Later: ${title}. Back at ${at}.`;
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(clearAnswered, NOTICE_MS);
  changed();
};

/** Says that the owner's yes went through (the place the page goes back to reads "Approved: <title>"), for a few seconds. */
export const noteApproved = (title: string): void => {
  line = `Approved: ${title}`;
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(clearAnswered, NOTICE_MS);
  changed();
};

function clearAnswered(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  if (line === null) return;
  line = null;
  changed();
}

export const answeredNotice = {
  subscribe: (listener: Listener): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot: (): string | null => line,
};
