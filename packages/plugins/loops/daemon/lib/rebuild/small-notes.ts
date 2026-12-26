/** The small notes of a pass, and the time that names it. Both are read from the book, so they are the same after a restart. */
import type { Book } from '../../../contract/index.ts';

const ofGeneration = <Row extends { readonly generation: number }>(
  rows: readonly Row[],
  generation: number,
): readonly Row[] => rows.filter(row => row.generation === generation);

/** The small notes of a pass: the last weighing of the run that passed, one line each, in the dampener's order. */
export const smallNotes = (book: Book, generation: number): readonly string[] => {
  const last = ofGeneration(book.weighings, generation).at(-1)?.weighing;
  return last === undefined ? [] : last.places.flatMap(place => (place.place === 'note' ? [place.line] : []));
};

/**
 * WHEN THIS RUN PASSED, as the Board keys its one item by it (ms): the time of the run's last weighing, else of its last try. Both are
 * rows of the book, written once, so every telling of the same pass (a retry, a restart) names the same time. A run that is started
 * again is a new generation with rows of its own, so its pass has another time. `undefined`: nothing was built.
 */
export const passedAt = (book: Book, generation: number): number | undefined =>
  ofGeneration(book.weighings, generation).at(-1)?.at ?? ofGeneration(book.tries, generation).at(-1)?.at;

/** The program judged this run's build good: its pass is certain, whether or not the run has been ended yet. */
export const judgedGood = (book: Book, generation: number): boolean =>
  ofGeneration(book.tries, generation).some(row => row.passed === true);

/** The commit the pass stands on: the last try that was finished. */
export const passedSha = (book: Book, generation: number): string | undefined =>
  ofGeneration(book.tries, generation).findLast(row => row.sha !== null)?.sha ?? undefined;
