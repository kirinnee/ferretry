/**
 * WHAT THE OWNER IS HANDED WHEN THE LOOP PASSES: the words, the checks and the small notes, given to the Board, which raises its one
 * result item (`work.loopResult`, no title: the Board names the task itself). Told BEFORE the run is ended, so a crash cannot lose
 * it; told twice it says the same twice, because `at` is the time of the pass as the book holds it, never a clock read now.
 */
import type { Book, RoundRunRow } from '../../../contract/index.ts';
import { passedAt, smallNotes } from './small-notes.ts';

/** What the Board's result item is made of; its bounds are the Board's (`LoopResultSchema`), kept here so a long line never stops a pass. */
export interface ResultRecordOut {
  /** When the loop passed (ms): the same for every telling of this pass. */
  readonly at: number;
  /** What the pass says, in plain words for a person. */
  readonly words: string;
  /** The checks that were green on the commit: the Board shows how many, never which. */
  readonly checks: readonly string[];
  /** The small notes, one line each; none: no "Repair them all". */
  readonly notes: readonly string[];
  /** Set only for the result of a REPAIR, so the Board does not say a loop passed it: its commit is on the branch, or it is not. Absent: a pass. */
  readonly repair?: 'landed' | 'not-landed';
}

/** What a task's plan and checks say: read when the result is made, never kept here. */
export interface ResultFacts {
  /** For the repairing ferret's brief only: the Board names the task itself. */
  readonly title: string;
  /** What the pass says; the program's own sentence, so it holds no command, path or file name. */
  readonly words: string;
  readonly checks: readonly string[];
}

const MAX_WORDS = 2_000;
const MAX_CHECKS = 30;
const MAX_CHECK = 300;
const MAX_NOTES = 50;
const MAX_NOTE = 400;
const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** A record the Board will take whatever the plan or a reviewer wrote: every line within the Board's bounds. */
export const handedIn = (
  at: number,
  facts: Pick<ResultFacts, 'words' | 'checks'>,
  notes: readonly string[],
  repair?: ResultRecordOut['repair'],
): ResultRecordOut => ({
  at,
  words: cut(facts.words, MAX_WORDS),
  checks: facts.checks.slice(0, MAX_CHECKS).map(check => cut(check, MAX_CHECK)),
  notes: notes.slice(0, MAX_NOTES).map(note => cut(note, MAX_NOTE)),
  ...(repair === undefined ? {} : { repair }),
});

/** The sentence of a pass: how many rounds it took, in plain words. Nothing of the plan's names comes into it. */
export const passSentence = (rounds: number, onGitHub: number): string =>
  `The loop passed it after ${rounds === 1 ? 'one round' : `${String(rounds)} rounds`}, and other ferrets reviewed it.${
    onGitHub === 0
      ? ''
      : ` ${onGitHub === 1 ? 'One more check' : `${String(onGitHub)} more checks`} can only run on GitHub once you push: nothing here has shown ${onGitHub === 1 ? 'it' : 'them'} yet.`
  }`;

/** How many rounds this run built: the highest round of its tries. */
export const roundsOf = (book: Book, generation: number): number =>
  Math.max(1, ...book.tries.filter(row => row.generation === generation).map(row => row.round));

export interface RebuildResultsDeps {
  readonly book: (task: string) => Promise<Book>;
  readonly facts: (run: RoundRunRow, sha: string) => Promise<ResultFacts>;
  /** Hands the record to the Board; it does nothing, quietly, where the Board has no such call. A Board not ready yet THROWS (tell it again). */
  readonly board: { loopResult(task: string, record: ResultRecordOut): Promise<void> };
}

export class RebuildResults {
  constructor(private readonly deps: RebuildResultsDeps) {}

  async passed(run: RoundRunRow, sha: string): Promise<void> {
    const [book, facts] = await Promise.all([this.deps.book(run.task), this.deps.facts(run, sha)]);
    const at = passedAt(book, run.generation);
    if (at === undefined) return;
    await this.deps.board.loopResult(run.task, handedIn(at, facts, smallNotes(book, run.generation)));
  }
}
