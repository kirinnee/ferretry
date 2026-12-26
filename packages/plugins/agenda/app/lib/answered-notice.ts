/**
 * "ANSWERED: <ANSWER>", one line that outlives the item page: a press leaves the page at once, and the next item (or the place it goes
 * back to) says what was pressed. Kept in memory only, for a few seconds; it holds an answer's label, never its words.
 *
 * It is said before the machine has answered. When the machine then does NOT take the answer the line is wrong, so whoever said it takes it back
 * ({@link Correct}): over a list it goes (the row there says why), and the item that already shows it says what is true instead.
 */

import { answeredLine, type Sent } from './answer-words.ts';

/** How long the line stays before it goes by itself. */
const NOTICE_MS = 8_000;

type Listener = () => void;
/** Takes a line back: what is true instead. */
export type Correct = (words: string) => void;

/** Which line it is: one is taken back by the press that said it, never by an older one. */
let nth = 0;
/** What was said wrongly last, for the item page that still shows it. */
let wrong: { readonly nth: number; readonly words: string } | undefined;
let line: string | null = null;
let takeBack: (() => Promise<unknown>) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<Listener>();

const changed = (): void => {
  for (const listener of listeners) listener();
};

/** Says one line for a few seconds; the next one takes its place. */
const say = (words: string, undo?: () => Promise<unknown>): Correct => {
  nth += 1;
  const mine = nth;
  line = words;
  takeBack = undo;
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(clearAnswered, NOTICE_MS);
  changed();
  return instead => {
    wrong = { nth: mine, words: instead };
    if (nth === mine && line !== null) clearAnswered();
    else changed();
  };
};

/** Says what was pressed; what it returns takes it back when the machine did not take the answer. */
export const noteAnswered = (title: string, sent: Sent | undefined): Correct => say(answeredLine(title, sent));

/** Says that an item was put off, and until when: the page left it at once, so this line is where the owner reads the time. */
export const noteLater = (title: string, at: string, undo: () => Promise<unknown>): void =>
  void say(`Later: ${title}. Back at ${at}.`, undo);

/** Says that the owner's yes went through. */
export const noteApproved = (title: string): void => void say(`Approved: ${title}`);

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
  /** Which line stands now. */
  nth: (): number => nth,
  /** What is true instead of that line, once it was taken back. */
  instead: (of: number): string | undefined => (wrong?.nth === of ? wrong.words : undefined),
  /** It was read on the item it led to: the list after that does not say it again. */
  clear: clearAnswered,
  /** Takes back what the line says (a Later); absent for an answer. Read together with the line. */
  undo: (): (() => Promise<unknown>) | undefined => takeBack,
};
