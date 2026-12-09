import { type AskAnswerV2, type AsksApiV2, answerCursor } from '@ferretry/core-asks/contract/v2';
import { type TaskId, parseGateReference } from '../../contract/index.ts';
import { entryOfKey, isGateEffect } from './asks.ts';
import type { KernelAnswerLog } from './store/answer-log.ts';

/**
 * The owner's answers to the board's asks, read from Asks' answers feed after a DURABLE cursor (v2 rule: the apply hook
 * is the fast path, the feed is the truth). An answer committed while the board's `apply` was not registered is owed:
 * reading from the cursor at boot, on `asks.v2.answered` and in each sweep finds it and runs it through the SAME `apply`
 * as the hook, which applies each answer id once. It also keeps which gate entries of each task were answered, so the
 * sweep never walks every answered ask on the machine.
 *
 * One drain at a time. An `apply` that throws stops the drain with the cursor at the last answer done, so the next drain
 * retries from there; a refusal is final (the answer is recorded in Asks) and the cursor moves on.
 */
export class AnswerFeed {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly asks: Pick<AsksApiV2, 'answers'>,
    private readonly log: KernelAnswerLog,
    private readonly apply: (answer: AskAnswerV2) => Promise<unknown>,
    private readonly recorded: (answer: AskAnswerV2) => Promise<void>,
    private readonly diagnostics: { readonly warn: (message: string) => void },
  ) {}

  /** Reads and applies every answer after the cursor; resolves with how many it went through. */
  drain(signal?: AbortSignal): Promise<number> {
    const run = this.tail.then(
      async () => await this.drainAlone(signal),
      async () => await this.drainAlone(signal),
    );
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
        await this.apply(answer);
        // Only an owner act that answers a gate marks its entry asked for good; a dismissal leaves it free to ask again.
        const reference = isGateEffect(answer.answer.effect)
          ? parseGateReference(entryOfKey(answer.raiseKey ?? ''))
          : undefined;
        const known = reference === undefined ? [] : (state.answered[reference.cardId] ?? []);
        state = {
          ...state,
          cursor: answerCursor(answer),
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
      if (page.next === null) return done;
      after = page.next;
    }
  }
}
