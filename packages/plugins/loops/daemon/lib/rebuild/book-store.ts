/**
 * The one writer of a task's book (`contract/rebuild/book.ts`). An answer is written ONCE per round and kind: the first counts, the
 * same words again are the same answer (a retry of the call that won), other words change nothing. A damaged book THROWS: its own
 * task's loop waits and says so, and it is never read as "nothing was found".
 */
import type { StatePort } from '@ferretry/kernel/contract';
import { isDeepStrictEqual } from 'node:util';
import {
  BOOK_ROWS,
  type Book,
  type CheckpointRequest,
  EMPTY_BOOK,
  REBUILD_BOOKS,
  type RedesignRequest,
  type Repair,
  type Try,
  type WeighRequest,
} from '../../../contract/index.ts';

/** What one seat answers, and who sat there. A weighing `by` nobody is the program's own: there was nothing to weigh. */
export type SeatAnswer =
  | { readonly kind: 'weighing'; readonly by: string | null; readonly answer: WeighRequest }
  | { readonly kind: 'checkpoint'; readonly by: string; readonly answer: CheckpointRequest }
  | { readonly kind: 'redesign'; readonly by: string; readonly answer: RedesignRequest };

/** The run generation and the round a row is about. */
export interface RoundAt {
  readonly generation: number;
  readonly round: number;
}

export type Recorded = 'first' | 'same' | 'other';

/** What the verbs of the seats write through (`answers.ts`). */
export interface AnswerSink {
  record(task: string, seat: RoundAt & { readonly at: number }, answer: SeatAnswer): Promise<Recorded>;
}

const isAt =
  (at: RoundAt) =>
  (row: RoundAt): boolean =>
    row.generation === at.generation && row.round === at.round;
const isRepairOf =
  (which: Pick<Repair, 'generation' | 'at'>) =>
  (row: Pick<Repair, 'generation' | 'at'>): boolean =>
    row.generation === which.generation && row.at === which.at;
/** Room is made by the oldest row of an earlier run, never by one of the run that goes on. */
const added = <Row extends RoundAt>(rows: readonly Row[], row: Row): Row[] => {
  const old = rows.length < BOOK_ROWS ? -1 : rows.findIndex(each => each.generation < row.generation);
  return [...rows.filter((_, index) => index !== old), row];
};

export class BookStore implements AnswerSink {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  async read(task: string): Promise<Book> {
    const read = await this.state.read(REBUILD_BOOKS, task);
    if (!read.ok) throw new Error(`the loop's book of ${task} cannot be read (${read.error.reason})`);
    return read.value ?? EMPTY_BOOK;
  }

  async record(task: string, seat: RoundAt & { readonly at: number }, answer: SeatAnswer): Promise<Recorded> {
    let recorded: Recorded = 'first';
    const { generation, round, at } = seat;
    await this.change(task, book => {
      const held =
        answer.kind === 'weighing'
          ? book.weighings.find(isAt(seat))
          : (answer.kind === 'checkpoint' ? book.checkpoints : book.redesigns).find(isAt(seat));
      if (held !== undefined) {
        const said = 'weighing' in held ? held.weighing : held.answer;
        recorded = held.by === answer.by && isDeepStrictEqual(said, answer.answer) ? 'same' : 'other';
        return book;
      }
      const row = { generation, round, at };
      switch (answer.kind) {
        case 'weighing':
          return {
            ...book,
            weighings: added(book.weighings, { ...row, by: answer.by, weighing: answer.answer }),
          };
        case 'checkpoint':
          return { ...book, checkpoints: added(book.checkpoints, { ...row, by: answer.by, answer: answer.answer }) };
        case 'redesign':
          return { ...book, redesigns: added(book.redesigns, { ...row, by: answer.by, answer: answer.answer }) };
      }
    });
    return recorded;
  }

  /** The try of a round: begun once with its base, then only the named facts change. Asked again with the same facts, nothing does. */
  async putTry(
    task: string,
    at: RoundAt,
    facts: Partial<Omit<Try, 'generation' | 'round' | 'at'>>,
    now: number,
  ): Promise<void> {
    await this.change(task, book => {
      const held = book.tries.find(isAt(at));
      if (held !== undefined) {
        const next = { ...held, ...facts };
        return isDeepStrictEqual(next, held)
          ? book
          : { ...book, tries: book.tries.map(each => (each === held ? next : each)) };
      }
      const { base } = facts;
      if (base === undefined) throw new Error(`round ${String(at.round)} of ${task} has no try to change`);
      const { generation, round } = at;
      return {
        ...book,
        tries: added(book.tries, { sha: null, sentBack: 0, ...facts, base, generation, round, at: now }),
      };
    });
  }

  /**
   * A repair is written BEFORE its ferret is started. The first row for (generation, at) counts: asked again it answers the row that
   * stands, so a second press, or a press after a restart, finds what the first one began. Room is made by the oldest finished repair.
   */
  async beginRepair(task: string, row: Repair): Promise<Repair> {
    let held = row;
    await this.change(task, book => {
      const same = book.repairs.find(isRepairOf(row));
      if (same !== undefined) {
        held = same;
        return book;
      }
      const old = book.repairs.length < BOOK_ROWS ? -1 : book.repairs.findIndex(each => each.state === 'done');
      if (old < 0 && book.repairs.length >= BOOK_ROWS) throw new Error(`${task} has too many repairs under way`);
      return { ...book, repairs: [...book.repairs.filter((_, index) => index !== old), row] };
    });
    return held;
  }

  /** Changes the named facts of one repair; a repair that is `done` never changes again. `undefined`: there is no such repair. */
  async changeRepair(
    task: string,
    which: Pick<Repair, 'generation' | 'at'>,
    facts: Partial<Pick<Repair, 'ferret' | 'startedAt' | 'state' | 'made' | 'green'>>,
  ): Promise<Repair | undefined> {
    let result: Repair | undefined;
    await this.change(task, book => {
      const held = book.repairs.find(isRepairOf(which));
      // One that is done is never reported again.
      result = held?.state === 'done' ? undefined : held;
      if (held === undefined || held.state === 'done') return book;
      const next = { ...held, ...facts };
      if (isDeepStrictEqual(next, held)) return book;
      result = next;
      return { ...book, repairs: book.repairs.map(each => (each === held ? next : each)) };
    });
    return result;
  }

  private async change(task: string, next: (book: Book) => Book): Promise<void> {
    const done = await this.state.update(REBUILD_BOOKS, current => next(current ?? EMPTY_BOOK), task);
    if (!done.ok) throw new Error(`the loop's book of ${task} cannot be written (${done.error.reason})`);
  }
}
