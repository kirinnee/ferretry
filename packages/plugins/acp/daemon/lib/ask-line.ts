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
 */

/**
 * One open question as the run file keeps it. Shape as the contract between the hands names it (`SavedAsk`): the same three members,
 * so the stored form of the run file accepts it as it stands.
 */
export interface SavedAsk {
  readonly request: HeldRequest;
  /** Asked for an extension request (an MCP App's call): it leaves the line when that request ends. */
  readonly forExtension: boolean;
  /** An answer is on its way to the agent. NOT which one. */
  readonly answering: boolean;
}

/** Sixteen questions at most wait in one line: the seventeenth is refused, as a second one was before the line existed. */
export const MAX_ASKS = 16;
/** How many answered or cleared requests the line still remembers, so the agent's own request read a second time makes no second card. */
export const MAX_REMEMBERED = 64;

export type RpcId = string | number;

export interface AskLine {
  /** The question the person sees now. */
  readonly head: SavedAsk | undefined;
  readonly length: number;
  /**
   * A question joins the end of the line. `known` = this agent request (same `rpcId`) was seen already in this run, waiting or settled:
   * no second card and no second line in the chat. `full` = {@link MAX_ASKS} wait already.
   */
  add(ask: SavedAsk): AskLine | 'full' | 'known';
  /** An answer to the card `requestId` is on its way. Only the head can be answered; any other card, or one already being answered, is `gone`. */
  answering(requestId: string): AskLine | 'gone';
  /** After a join: the head's answer was not seen to arrive, and the person may answer again. Everything else is as it was. */
  reopen(): AskLine;
  /** The question leaves the line, wherever it stands (the agent went on, an extension request ended). An unknown card changes nothing. */
  settle(requestId: string): AskLine;
  /** Every question leaves: Stop, the end of the prompt, the end of the agent. */
  clear(): AskLine;
  /** The open questions in order, for Stop (each answered cancelled) and for the run file. */
  all(): readonly SavedAsk[];
  /** The `rpcId`s that left the line, oldest first, at most {@link MAX_REMEMBERED}: kept beside the run file so `known` holds over a restart. */
  remembered(): readonly RpcId[];
}

const sameRequest = (a: HeldRequest, b: HeldRequest): boolean => a.rpcId === b.rpcId || a.requestId === b.requestId;

const remember = (done: readonly RpcId[], more: readonly RpcId[]): readonly RpcId[] =>
  [...done.filter(id => !more.includes(id)), ...more].slice(-MAX_REMEMBERED);

const build = (asks: readonly SavedAsk[], done: readonly RpcId[]): AskLine => {
  const line: AskLine = {
    head: asks[0],
    length: asks.length,
    add(ask) {
      if (done.includes(ask.request.rpcId) || asks.some(open => sameRequest(open.request, ask.request))) return 'known';
      if (asks.length >= MAX_ASKS) return 'full';
      return build([...asks, ask], done);
    },
    answering(requestId) {
      const head = asks[0];
      if (head === undefined || head.request.requestId !== requestId || head.answering) return 'gone';
      return build([{ ...head, answering: true }, ...asks.slice(1)], done);
    },
    reopen() {
      const head = asks[0];
      return head === undefined || !head.answering
        ? line
        : build([{ ...head, answering: false }, ...asks.slice(1)], done);
    },
    settle(requestId) {
      const gone = asks.find(open => open.request.requestId === requestId);
      if (gone === undefined) return line;
      return build(
        asks.filter(open => open !== gone),
        remember(done, [gone.request.rpcId]),
      );
    },
    clear() {
      return asks.length === 0
        ? line
        : build(
            [],
            remember(
              done,
              asks.map(open => open.request.rpcId),
            ),
          );
    },
    all: () => asks,
    remembered: () => done,
  };
  return line;
};

/**
 * The line, empty or as the run file held it (at most {@link MAX_ASKS}, a request seen twice kept once, only the head can be
 * answering). `remembered` are the ids that had left it.
 */
export function askLine(saved: readonly SavedAsk[] = [], remembered: readonly RpcId[] = []): AskLine {
  const asks: SavedAsk[] = [];
  for (const ask of saved) {
    if (asks.length >= MAX_ASKS) break;
    if (asks.some(open => sameRequest(open.request, ask.request))) continue;
    asks.push(asks.length === 0 || !ask.answering ? ask : { ...ask, answering: false });
  }
  return build(asks, remembered.slice(-MAX_REMEMBERED));
}
