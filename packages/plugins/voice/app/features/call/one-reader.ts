/**
 * ONE READER PER FERRET, WHATEVER IS MOUNTED (owner 2026-12-25, maleigha's agenda overlay). From the overlay on, a chat stays mounted
 * under an opened agenda item, and the item draws a second chat of the SAME ferret for its message box, so "Read replies aloud"
 * (`reading-panel.tsx`, slot `conversation.above-composer`) is mounted twice. With Auto-read on, both would read the same reply
 * and cut each other off.
 *
 * THE FIRST ONE MOUNTED READS; the others are silent and draw nothing (no second chip that fights the first). When the first goes,
 * the next one in line takes over WITHOUT reading again what was already read: it only starts to read once it is the reader, and a
 * reader starts from the rows of that moment (the live reader's first look is its history mark, Auto-read's first live turn state
 * seeds its watermark), so the reply the first one read, or was reading, is never read again by it. What the first one was in the
 * middle of saying stops with it (its own reading is dismissed when it leaves).
 *
 * The seats are per ferret (`subject`): a chat of ANOTHER ferret has its own and never takes or gives one. This file holds no words and
 * no audio, only who is in line, and depends on nothing but React.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';

const lines = new Map<string, number[]>();
const listeners = new Set<() => void>();
let issued = 0;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const tell = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Takes a place at the back of `subject`'s line. Returns how to leave it (the next in line then reads). */
export function takeSeat(subject: string, who: number): () => void {
  lines.set(subject, [...(lines.get(subject) ?? []), who]);
  tell();
  return () => {
    const rest = (lines.get(subject) ?? []).filter(each => each !== who);
    if (rest.length === 0) lines.delete(subject);
    else lines.set(subject, rest);
    tell();
  };
}

/** Whether `who` is first in line for `subject`. */
export const isReader = (subject: string, who: number): boolean => lines.get(subject)?.[0] === who;

/**
 * Whether THIS mounted panel is its ferret's one reader. False on the first render (the seat is taken in an effect, in mount
 * order), then true for the first one mounted, and for the next one once the first has left.
 */
export function useOneReader(subject: string): boolean {
  const [who] = useState(() => {
    issued += 1;
    return issued;
  });
  useEffect(() => takeSeat(subject, who), [subject, who]);
  return useSyncExternalStore(
    subscribe,
    () => isReader(subject, who),
    () => false,
  );
}

/**
 * WHAT THE ONE READER IS READING, for the others to show. With an agenda item open over the chat, the reader's own Stop button can lie
 * under the item, and the item's own chat (a silent panel of the same ferret) is the one in view: it shows the Stop too, for as long as
 * the reader reads, and a press stops THE ONE reading (the reader's own stop). Nothing is read twice and nothing starts from here.
 */
export interface ReadingShown {
  readonly stop: () => void;
}
const shown = new Map<string, ReadingShown>();

/** The reader says it is reading (`undefined`: it is not, or it left). */
export function showReading(subject: string, value: ReadingShown | undefined): void {
  if (value === undefined) {
    if (!shown.delete(subject)) return;
  } else shown.set(subject, value);
  tell();
}

/** What `subject`'s reader is reading now, or `undefined`. */
export function useShownReading(subject: string): ReadingShown | undefined {
  return useSyncExternalStore(
    subscribe,
    () => shown.get(subject),
    () => undefined,
  );
}
