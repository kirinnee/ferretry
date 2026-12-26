/**
 * THE THREE ANSWERS OF THE REBUILD LOOP (`fy round weigh | checkpoint | redesign`): who may give one, and what makes it the answer.
 * Only the ferret in that seat of the OPEN round may answer; the first answer counts, the same again is the same answer (a retry),
 * another one is refused. A weighing is held to the four rules of `weighingProblems` and refused WHOLE (every problem at once), so it
 * is right the second time. This file decides; the engine's seat store and book (`AnswerPorts`) hold the facts and the one write.
 */
import {
  type Book,
  type CheckpointRequest,
  type Finding,
  type RedesignRequest,
  type WeighRequest,
  weighingProblems,
} from '../../../contract/index.ts';
import { ApiError } from '@ferretry/kernel/contract';
import type { AnswerReceipt } from '../../../contract/rebuild-endpoints.ts';
import type { AnswerSink, Recorded, SeatAnswer } from './book-store.ts';

/** The seat words of `contract/rebuild/seats.ts` that answer by verb. */
export type AnswerRole = 'dampener' | 'checkpointer' | 'redesign';

/** The caller's NEWEST seat of the task (a ferret may have held one of an older round): `open` says it is the open round's. */
export interface SeatOfCaller {
  readonly role: string;
  readonly generation: number;
  readonly round: number;
  readonly open: boolean;
}

/** What the engine's stores answer: who sits where, what this round's weighing is about, the book, and its one write. */
export interface AnswerPorts {
  seatOf(task: string, ferret: string): Promise<SeatOfCaller | undefined>;
  /** The commit of the open round, its findings, and the older open needs (finding ids) no reviewer of this round spoke about. */
  weighContext(
    task: string,
    seat: SeatOfCaller,
  ): Promise<{ readonly head: string; readonly findings: readonly Finding[]; readonly unsettled: readonly string[] }>;
  readBook(task: string): Promise<Book>;
  sink: AnswerSink;
  nowMs(): number;
}

export type AnswerOutcome =
  | { readonly ok: true; readonly round: number; readonly same: boolean }
  | { readonly ok: false; readonly status: 403 | 409 | 422; readonly message: string };

export interface AnswerCaller {
  readonly kind: 'ferret' | 'owner';
  readonly ferret?: string;
}

const refuse = (status: 403 | 409 | 422, message: string): AnswerOutcome => ({ ok: false, status, message });

/** The row of this round's answer in the book, if one was given: who gave it and what it said. */
const heldIn = (
  book: Book,
  seat: SeatOfCaller,
  answer: SeatAnswer,
): { readonly by: string | null; readonly said: unknown } | undefined => {
  const at = (row: { generation: number; round: number }): boolean =>
    row.generation === seat.generation && row.round === seat.round;
  if (answer.kind === 'weighing') {
    const row = book.weighings.find(at);
    return row === undefined ? undefined : { by: row.by, said: row.weighing };
  }
  const row = (answer.kind === 'checkpoint' ? book.checkpoints : book.redesigns).find(at);
  return row === undefined ? undefined : { by: row.by, said: row.answer };
};

const take = async (
  ports: AnswerPorts,
  caller: AnswerCaller,
  task: string,
  role: AnswerRole,
  make: (by: string) => SeatAnswer,
  /** Sentences saying what is wrong with the answer for the round it is given in; empty: it stands. */
  problems: (seat: SeatOfCaller) => Promise<readonly string[]>,
): Promise<AnswerOutcome> => {
  const who = caller.kind === 'ferret' ? caller.ferret : undefined;
  const seat = who === undefined ? undefined : await ports.seatOf(task, who);
  if (who === undefined || seat === undefined || seat.role !== role)
    return refuse(403, `only the ferret in the ${role} seat of ${task} may answer this`);
  const answer = make(who);
  const result = (recorded: Recorded): AnswerOutcome =>
    recorded === 'other'
      ? refuse(409, `${task} round ${String(seat.round)} already has its ${role} answer: the first answer is final`)
      : { ok: true, round: seat.round, same: recorded === 'same' };
  // A retry of the answer that won is the same answer even when the round has moved on since.
  const held = heldIn(await ports.readBook(task), seat, answer);
  if (held !== undefined || !seat.open) {
    if (held === undefined)
      return refuse(409, `round ${String(seat.round)} of ${task} is over: an answer of an old round is not taken`);
    return result(
      await ports.sink.record(task, { generation: seat.generation, round: seat.round, at: ports.nowMs() }, answer),
    );
  }
  const wrong = await problems(seat);
  if (wrong.length > 0) return refuse(422, wrong.join('\n'));
  return result(
    await ports.sink.record(task, { generation: seat.generation, round: seat.round, at: ports.nowMs() }, answer),
  );
};

export const takeWeighing = async (
  ports: AnswerPorts,
  caller: AnswerCaller,
  task: string,
  request: WeighRequest,
): Promise<AnswerOutcome> =>
  await take(
    ports,
    caller,
    task,
    'dampener',
    by => ({ kind: 'weighing', by, answer: request }),
    async seat => {
      const context = await ports.weighContext(task, seat);
      return context.head === request.sha
        ? weighingProblems({ weighing: request, findings: context.findings, unsettled: context.unsettled })
        : [`the build of this round is ${context.head}, not ${request.sha}: weigh that one`];
    },
  );

export const takeCheckpoint = async (
  ports: AnswerPorts,
  caller: AnswerCaller,
  task: string,
  request: CheckpointRequest,
): Promise<AnswerOutcome> =>
  await take(
    ports,
    caller,
    task,
    'checkpointer',
    by => ({ kind: 'checkpoint', by, answer: request }),
    async () => [],
  );

export const takeRedesign = async (
  ports: AnswerPorts,
  caller: AnswerCaller,
  task: string,
  request: RedesignRequest,
): Promise<AnswerOutcome> =>
  await take(
    ports,
    caller,
    task,
    'redesign',
    by => ({ kind: 'redesign', by, answer: request }),
    async () => [],
  );

/** The answer a route sends: the receipt, or the refusal as the sentence and status it was decided with. */
export const answerReceipt = (task: string, outcome: AnswerOutcome): AnswerReceipt => {
  if (outcome.ok) return { task, round: outcome.round, same: outcome.same };
  throw new ApiError(
    outcome.status,
    outcome.message,
    outcome.status === 403 ? 'forbidden' : outcome.status === 409 ? 'conflict' : 'invalid',
  );
};
