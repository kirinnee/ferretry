import type { JsonValue } from '@ferretry/std';
import { MAX_SAVED_ASKS, SavedRequestSchema, type SavedAsk } from '../../contract/run.ts';
import type { HeldRequest } from './permission.ts';

/**
 * THE LINE OF QUESTIONS. An agent may ask more than once while a person has not answered: the questions line up, in the order they
 * came, and the person sees ONE card at a time (the head). Each question keeps its own card id (a fresh one, never derived from its
 * content), so a yes given to one card can never fall on the next: an answer names a card id, and only the head is answerable.
 *
 * Pure and total: the line in, the next line out. No clock, no I/O, no hidden state. Every method answers a NEW line; the old one is
 * unchanged, so the caller can commit the new one to the run file and only then take it into use.
 *
 * What a line never holds: an answer, a right, a key. A question is the card as the person sees it (masked), whether it was asked
 * for an extension request, and whether an answer to it is on its way (not WHICH answer).
 *
 * A request that has LEFT the line is not remembered here: the runner closes the message still merging in the step of every
 * permission request it handles, so the place moves behind that line and a handled request is never read again.
 */

/** Sixteen questions at most wait in one line: the seventeenth is refused, as a second one was before the line existed. */
export const MAX_ASKS = MAX_SAVED_ASKS;
/** The card's question is at most this long (`PermissionRequestSchema`). */
const MAX_QUESTION = 300;

/** One question as the run file stores it is at most this long: more would make the file refuse the whole run, so the question is refused instead. */
export const MAX_SAVED_ASK_BYTES = 64 * 1024;

/**
 * Whether a question fits the run file's stored form (ids, labels and counts within its limits, and its whole size): one that does not
 * is refused to the agent as invalid params, never held, so a run never holds what its file would refuse and the agent never waits for it.
 */
export const fitsRun = (request: HeldRequest): boolean =>
  SavedRequestSchema.safeParse(request).success && JSON.stringify(request).length <= MAX_SAVED_ASK_BYTES;

export interface AskLine {
  /** The question the person sees now. */
  readonly head: SavedAsk | undefined;
  readonly length: number;
  /**
   * A question joins the end of the line. `known` = this agent request (same `rpcId`) waits already: no second card and no second
   * line in the chat. `full` = {@link MAX_ASKS} wait already.
   */
  add(ask: SavedAsk): AskLine | 'full' | 'known';
  /** An answer to the card `requestId` is on its way. Only the head can be answered; any other card, or one already being answered, is `gone`. */
  answering(requestId: string): AskLine | 'gone';
  /**
   * After a join: the head's answer was not seen to arrive, and the person may answer again. With a `note`, the card says it in front of
   * its question (the card's question is 300 characters at most, so the question's tail gives way). Everything else is as it was.
   */
  reopen(note?: string): AskLine;
  /** The question leaves the line, wherever it stands (the agent went on, an extension request ended). An unknown card changes nothing. */
  settle(requestId: string): AskLine;
  /** Every question leaves: Stop, the end of the prompt, the end of the agent. */
  clear(): AskLine;
  /** The open questions in order, for Stop (each answered cancelled) and for the run file. */
  all(): readonly SavedAsk[];
}

const sameRequest = (a: HeldRequest, b: HeldRequest): boolean => a.rpcId === b.rpcId || a.requestId === b.requestId;

/** A card's view with `note` in front of its question, the whole still within what the card allows. */
function noted(view: JsonValue, note: string): JsonValue {
  if (view === null || typeof view !== 'object' || Array.isArray(view)) return view;
  const { question } = view as { readonly question?: JsonValue };
  return typeof question === 'string' ? { ...view, question: `${note} ${question}`.slice(0, MAX_QUESTION) } : view;
}

const EMPTY: AskLine = {
  head: undefined,
  length: 0,
  add: ask => build([ask]),
  answering: () => 'gone',
  reopen: () => EMPTY,
  settle: () => EMPTY,
  clear: () => EMPTY,
  all: () => [],
};

function build(asks: readonly SavedAsk[]): AskLine {
  if (asks.length === 0) return EMPTY;
  const line: AskLine = {
    head: asks[0],
    length: asks.length,
    add(ask) {
      if (asks.some(open => sameRequest(open.request, ask.request))) return 'known';
      return asks.length >= MAX_ASKS ? 'full' : build([...asks, ask]);
    },
    answering(requestId) {
      const head = asks[0];
      if (head === undefined || head.request.requestId !== requestId || head.answering) return 'gone';
      return build([{ ...head, answering: true }, ...asks.slice(1)]);
    },
    reopen(note) {
      const head = asks[0];
      if (head === undefined || !head.answering) return line;
      const request = note === undefined ? head.request : { ...head.request, view: noted(head.request.view, note) };
      return build([{ ...head, request, answering: false }, ...asks.slice(1)]);
    },
    settle(requestId) {
      const gone = asks.find(open => open.request.requestId === requestId);
      return gone === undefined ? line : build(asks.filter(open => open !== gone));
    },
    clear: () => EMPTY,
    all: () => asks,
  };
  return line;
}

/**
 * The line, empty or as the run file held it (at most {@link MAX_ASKS}, a request seen twice kept once, only the head can be
 * answering).
 */
export function askLine(saved: readonly SavedAsk[] = []): AskLine {
  const asks: SavedAsk[] = [];
  for (const ask of saved) {
    if (asks.length >= MAX_ASKS) break;
    if (asks.some(open => sameRequest(open.request, ask.request))) continue;
    asks.push(asks.length === 0 || !ask.answering ? ask : { ...ask, answering: false });
  }
  return asks.length === 0 ? EMPTY : build(asks);
}
