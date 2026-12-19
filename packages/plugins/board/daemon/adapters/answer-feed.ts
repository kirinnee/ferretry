import { type AskAnswerV2, type AsksApiV2, answerCursor } from '@ferretry/core-asks/contract/v2';
import { type TaskId, parseGateReference } from '../../contract/index.ts';
import { entryOfKey, isGateEffect } from './asks.ts';
import type { KernelAnswerLog } from './store/answer-log.ts';

/**
 * What applying one answer from the feed came to.
 *  - `applied`: the answer was applied (or is not an act on a gate: a dismissal is never an answer's words).
 *  - `gone`: nothing is left to do: the task is no longer at that question, so a replay changes nothing.
 *  - `retry: true`: a transient refusal (the board did not write): the answer is NOT handled, the drain stops here.
 *  - `retry: false`: a final refusal (not the owner, not a gate, unreadable): warned about once, then handled.
 */
export type FeedOutcome = 'applied' | 'gone' | { readonly refused: string; readonly retry: boolean };

/**
 * An answer whose apply keeps failing in a way that may clear by itself is given up on only after BOTH this many tries
 * and this long since its first one (a drain runs at boot, every minute and on every wake, so tries alone can run out in
 * milliseconds while the board is briefly unavailable).
 */
export const MAX_ANSWER_TRIES = 5;
export const MAX_ANSWER_AGE_MS = 30 * 60 * 1000;

/**
 * The owner's answers to the board's asks, read from Asks' answers feed after a DURABLE cursor (v2 rule: the apply hook
 * is the fast path, the feed is the truth). An answer committed while the board's `apply` was not registered is owed:
 * reading from the cursor at boot, on `asks.v2.answered` and in each sweep finds it and runs it through the SAME `apply`
 * as the hook, which applies each answer once. It also keeps which gate entries of each task were answered, so the
 * sweep never walks every answered ask on the machine.
 *
 * One drain at a time, and every answer is applied AT LEAST once and takes effect ONCE: the cursor moves past an answer
 * only after its apply came to `applied` or `gone` (or a final refusal, said aloud once). A transient refusal throws, is counted
 * in the file, and is tried again by the next drain, until it has had {@link MAX_ANSWER_TRIES} tries over at least
 * {@link MAX_ANSWER_AGE_MS}: after that it is warned about loudly, the owner is asked again (`gaveUp`) and the cursor
 * passes it like a final one, so no answer holds the cursor for good. A process that dies between the apply and the cursor write replays the answer from the same cursor, which `apply` finds
 * already applied. A drain stops when the feed's `next` does not advance, so a feed that repeats a cursor cannot spin it.
 */
export class AnswerFeed {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly asks: Pick<AsksApiV2, 'answers'>,
    private readonly log: Pick<KernelAnswerLog, 'read' | 'write'>,
    private readonly apply: (answer: AskAnswerV2) => Promise<FeedOutcome>,
    private readonly recorded: (answer: AskAnswerV2) => Promise<void>,
    private readonly diagnostics: { readonly warn: (message: string) => void },
    /** The kernel clock, epoch ms. */
    private readonly now: () => number,
    /** The answer was given up on: the owner is told, so they can answer again. Total: a failure is warned about. */
    private readonly gaveUp: (answer: AskAnswerV2) => Promise<void>,
  ) {}

  /** Reads and applies every answer after the cursor; resolves with how many it went through. */
  drain(signal?: AbortSignal): Promise<number> {
    // `tail` never rejects (it is `run.catch` below), so one handler is the whole chain.
    const run = this.tail.then(async () => await this.drainAlone(signal));
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** The gate entries the owner has answered, by task: asked for good. */
  async answered(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>> {
    const { answered } = await this.log.read();
    return new Map(Object.entries(answered).map(([task, entries]) => [task as TaskId, new Set(entries)]));
  }

  private async drainAlone(signal?: AbortSignal): Promise<number> {
    let state = await this.log.read();
    let done = 0;
    let after = state.cursor ?? undefined;
    for (;;) {
      signal?.throwIfAborted();
      const page = await this.asks.answers({}, after);
      for (const answer of page.rows) {
        signal?.throwIfAborted();
        const outcome = await this.apply(answer);
        if (typeof outcome === 'object') {
          const previous = state.retrying?.answerId === answer.answerId ? state.retrying : undefined;
          const tries = (previous?.tries ?? 0) + 1;
          const firstTriedAt = previous?.firstTriedAt ?? this.now();
          const exhausted = tries >= MAX_ANSWER_TRIES && this.now() - firstTriedAt >= MAX_ANSWER_AGE_MS;
          // A transient refusal is not handled: it is counted, it throws, the cursor stays at the last answer done and the
          // next drain retries it.
          if (outcome.retry && !exhausted) {
            await this.log.write({ ...state, retrying: { answerId: answer.answerId, tries, firstTriedAt } });
            throw new Error(`answer ${answer.answerId} was not applied: ${outcome.refused}`);
          }
          this.diagnostics.warn(
            outcome.retry
              ? `answer ${answer.answerId} to ${answer.ask} was given up on after ${String(tries)} tries and the owner's choice was NOT applied: ${outcome.refused}`
              : `answer ${answer.answerId} to ${answer.ask} was not applied: ${outcome.refused}`,
          );
          if (outcome.retry)
            await this.gaveUp(answer).catch((error: unknown) =>
              this.diagnostics.warn(`the owner could not be asked again about ${answer.ask}: ${String(error)}`),
            );
        }
        // Only an owner act that answers a gate marks its entry asked for good, and only once it was applied or there was
        // nothing left to do; a dismissal or a refused answer leaves the gate free to ask again.
        const reference =
          typeof outcome === 'string' && isGateEffect(answer.answer.effect)
            ? parseGateReference(entryOfKey(answer.raiseKey ?? ''))
            : undefined;
        const known = reference === undefined ? [] : (state.answered[reference.cardId] ?? []);
        state = {
          ...state,
          cursor: answerCursor(answer),
          retrying: null,
          answered:
            reference === undefined
              ? state.answered
              : { ...state.answered, [reference.cardId]: [...new Set([...known, entryOfKey(answer.raiseKey ?? '')])] },
        };
        await this.log.write(state);
        done += 1;
        await this.recorded(answer).catch((error: unknown) =>
          this.diagnostics.warn(`the asks of a task could not follow an answer: ${String(error)}`),
        );
      }
      // The feed must move forward: the same cursor again means nothing new is coming, whatever else it says.
      if (page.next === null || page.next === after) return done;
      after = page.next;
    }
  }
}
