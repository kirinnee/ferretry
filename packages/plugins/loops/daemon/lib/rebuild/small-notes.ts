/** The small notes of a pass: the last weighing of the run that passed, one line each, in the dampener's order. */
import type { Book } from '../../../contract/index.ts';

export const smallNotes = (book: Book, generation: number): readonly string[] => {
  const last = book.weighings.filter(row => row.generation === generation).at(-1)?.weighing;
  return last === undefined ? [] : last.places.flatMap(place => (place.place === 'note' ? [place.line] : []));
};
