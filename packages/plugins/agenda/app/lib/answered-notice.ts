/**
 * "ANSWERED: <ANSWER>", one line that outlives the item page: a press leaves the page at once, and the next item (or the place it goes
 * back to) says what was pressed. Kept in memory only, for a few seconds; it holds an answer's label, never its words.
 */

import { answeredLine, type Sent } from './answer-words.ts';

/** How long the line stays before it goes by itself. */
const NOTICE_MS = 8_000;

type Listener = () => void;

let line: string | null = null;
let takeBack: (() => Promise<unknown>) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<Listener>();

const changed = (): void => {
  for (const listener of listeners) listener();
};

/** Says one line for a few seconds; the next one takes its place. */
const say = (words: string, undo?: () => Promise<unknown>): void => {
  line = words;
  takeBack = undo;
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(clearAnswered, NOTICE_MS);
  changed();
};

/** Says what was pressed. */
export const noteAnswered = (title: string, sent: Sent | undefined): void => say(answeredLine(title, sent));

/** Says that an item was put off, and until when: the page left it at once, so this line is where the owner reads the time. */
export const noteLater = (title: string, at: string, undo: () => Promise<unknown>): void =>
  say(`Later: ${title}. Back at ${at}.`, undo);

/** Says that the owner's yes went through. */
export const noteApproved = (title: string): void => say(`Approved: ${title}`);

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
  /** It was read on the item it led to: the list after that does not say it again. */
  clear: clearAnswered,
  /** Takes back what the line says (a Later); absent for an answer. Read together with the line. */
  undo: (): (() => Promise<unknown>) | undefined => takeBack,
};
