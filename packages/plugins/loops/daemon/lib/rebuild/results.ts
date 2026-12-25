/**
 * WHAT THE OWNER IS HANDED WHEN THE LOOP PASSES: the title, the words, the checks and the small notes, given to the Board, which
 * raises its one result item. Told BEFORE the run is ended, so a crash cannot lose it; told twice it says the same twice.
 */
import type { Book, RoundRunRow } from '../../../contract/index.ts';
import { smallNotes } from './result-notes.ts';

/** What the Board's result item is made of (`work.loopResult`). */
export interface ResultRecordOut {
  readonly title: string;
  /** What the pass says, in the words of the loop. */
  readonly words: string;
  /** The checks that were green on the commit. */
  readonly checks: readonly string[];
  /** The small notes, one line each; none: no "Repair them all". */
  readonly notes: readonly string[];
}

/** What a task's plan and checks say: read when the result is made, never kept here. */
export interface ResultFacts {
  readonly title: string;
  readonly words: string;
  readonly checks: readonly string[];
}

export interface RebuildResultsDeps {
  readonly book: (task: string) => Promise<Book>;
  readonly facts: (run: RoundRunRow, sha: string) => Promise<ResultFacts>;
  readonly board: { loopResult(task: string, record: ResultRecordOut): Promise<void> };
}

export class RebuildResults {
  constructor(private readonly deps: RebuildResultsDeps) {}

  async passed(run: RoundRunRow, sha: string): Promise<void> {
    const [book, facts] = await Promise.all([this.deps.book(run.task), this.deps.facts(run, sha)]);
    await this.deps.board.loopResult(run.task, {
      title: facts.title,
      words: facts.words,
      checks: facts.checks,
      notes: smallNotes(book, run.generation),
    });
  }
}
