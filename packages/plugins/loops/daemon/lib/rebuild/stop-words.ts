/**
 * THE WORDS OF A STOP, from one place: the owner's item, the Board's line and `fy round show` all say what is said here. The stored
 * reason of a checkpointer's stop is the nearest of today's fixed names; its own sentence must never be shown for it.
 */
import type { Book, CheckpointRequest, RoundRunRow } from '../../../contract/index.ts';

const HEADS = {
  'cannot-be-reached': 'The goal cannot be reached this way',
  'not-worth-it': 'It is not worth going on',
} as const;

/** A ferret often leaves the full stop out, and the item goes on with a sentence of its own. */
const sentence = (words: string): string => (/[.!?…]$/u.test(words.trim()) ? words.trim() : `${words.trim()}.`);

/** `undefined`: it said "go on". */
export const checkpointStop = (said: CheckpointRequest): string | undefined =>
  said.answer === 'go-on' ? undefined : sentence(`${HEADS[said.answer]}: ${said.why}`);

/** What a limit's stop says: which one, and what was still wrong with the last build. */
export const limitStop = (limit: string, faults: number, others: readonly string[]): string => {
  const open = [
    ...(faults === 0 ? [] : [`${String(faults)} ${faults === 1 ? 'fault is' : 'faults are'} still open`]),
    ...others,
  ];
  return open.length === 0 ? limit : `${limit} In the last build: ${open.join('; ')}.`;
};

/** Why this run is over, in the words a person reads; `undefined` while it goes on. */
export const stopWords = (
  run: Pick<RoundRunRow, 'state' | 'reason' | 'generation'>,
  book: Pick<Book, 'checkpoints'>,
): string | undefined => {
  if (run.state === 'active') return undefined;
  const said = book.checkpoints.findLast(each => each.generation === run.generation)?.answer;
  const stopped = run.state === 'tripped' && said !== undefined ? checkpointStop(said) : undefined;
  return stopped ?? run.reason ?? 'the loop is over';
};
