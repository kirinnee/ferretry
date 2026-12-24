/**
 * The owner's answers to the asks the board raised (a spec's yes, a topic's word): the apply hook Asks calls BEFORE it records an
 * answer, and the answers feed that reads every answer past the board's durable cursor. A spec's answer is applied by the spec
 * wiring; this file only decides whose answer it is and how a refusal is told.
 */
import type { ApplyingAnswer, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AnswerFeed, type FeedOutcome } from './adapters/answer-feed.ts';
import { entryOfKey, isBoardKey } from './adapters/asks.ts';
import type { KernelAnswerLog } from './adapters/store/answer-log.ts';
import type { TaskAskLinks } from './lib/board/index.ts';
import type { LeadLinesWiring } from './lead-lines-wiring.ts';
import { roundsAnswers } from './rounds-answers.ts';
import type { RoundsPicks } from './lib/work/rounds-choice.ts';
import type { specWiring } from './spec-wiring.ts';

export interface AnswersWiring {
  /** The apply hook: Asks keeps the ask open on any refusal, so the owner can answer again. */
  readonly applyAnswer: (answer: ApplyingAnswer) => Promise<'applied' | { readonly refused: string }>;
  /** Reads the owner's answers after the durable cursor and applies each once; run at boot, on `asks.v2.answered` and in each sweep. */
  readonly drainAnswers: (signal?: AbortSignal) => Promise<void>;
}

export const buildAnswers = (input: {
  readonly asks: AsksApiV2;
  readonly answerLog: KernelAnswerLog;
  readonly specs: Pick<ReturnType<typeof specWiring>, 'apply'>;
  readonly picks: Pick<RoundsPicks, 'state' | 'apply'>;
  readonly lead: Pick<LeadLinesWiring, 'answer' | 'startForRounds' | 'heard'>;
  readonly askLinks: Pick<TaskAskLinks, 'invalidate'>;
  readonly diagnostics: { readonly warn: (message: string) => void };
  readonly nowMs: () => number;
}): AnswersWiring => {
  const { asks, answerLog, specs, askLinks, diagnostics } = input;
  const rounds = roundsAnswers(input.picks, input.lead.startForRounds);
  /**
   * Asks calls this BEFORE it records the answer: a refusal leaves the ask open and is the sentence the owner is told. A
   * replay finds the task already past that question and moves nothing.
   */
  type Applied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };
  const refusal = (refused: string, kind: 'gone' | 'transient' | 'final'): Applied => ({ refused, kind });
  /** `committed`: Asks has recorded the answer (the feed); the apply hook runs BEFORE it does, and a spec's agenda writes nothing then. */
  const applyDetailed = async (answer: ApplyingAnswer, committed: boolean): Promise<Applied> => {
    const entry = entryOfKey(answer.raiseKey ?? '');
    // The board applies only answers to asks in its own key namespace.
    if (!isBoardKey(answer.raiseKey ?? ''))
      return refusal('that question is not one the board raised, so nothing was moved', 'final');
    await input.lead.heard(answer);
    // A spec's yes or a topic's word (E3'): its own entries, answered by its own service.
    const specAnswer = await specs.apply(entry, answer, committed);
    if (specAnswer !== undefined) return specAnswer;
    const pick = await rounds(entry, answer, committed);
    if (pick !== undefined) return pick;
    const line = await input.lead.answer(entry, answer, committed);
    if (line !== undefined) return line;
    // Any other question under the board's key is not one it answers: nothing to apply.
    return refusal('that question is not one the board answers, so nothing was moved', 'final');
  };
  /** The apply hook: Asks keeps the ask open on any refusal, so the owner can answer again. */
  const applyAnswer = async (answer: ApplyingAnswer): Promise<'applied' | { readonly refused: string }> => {
    const outcome = await applyDetailed(answer, false);
    return outcome === 'applied' ? 'applied' : { refused: outcome.refused };
  };
  /** The answers feed: the answer is already committed, so what happens next is about the CURSOR, not the ask. */
  const applyFromFeed = async (answer: ApplyingAnswer): Promise<FeedOutcome> => {
    // A throw is an unknown outcome (the write may have committed): the feed counts it and tries the answer again, which finds
    // its first write by the answer id.
    const outcome = await applyDetailed(answer, true).catch(
      (error: unknown): Applied => refusal(`the board could not tell whether it wrote: ${String(error)}`, 'transient'),
    );
    if (outcome === 'applied') return 'applied';
    if (outcome.kind === 'gone') return 'gone';
    return { refused: outcome.refused, retry: outcome.kind === 'transient' };
  };

  // The answers feed: the apply hook above is the fast path, this is the truth (an answer committed while the board was off is owed).
  const answerFeed: AnswerFeed = new AnswerFeed(
    asks,
    answerLog,
    applyFromFeed,
    async () => {
      // Now that it is recorded (and Asks' turn is over), the task's asks follow the task.
      askLinks.invalidate();
    },
    diagnostics,
    input.nowMs,
  );

  /**
   * A drain that fails (an answer the board could not write yet) never takes the other work with it: the failure is
   * said once; the next drain tries that answer again, within its bound.
   * An abort is the job's own stop and still ends it.
   */
  const drainWithoutHalting = async (signal?: AbortSignal): Promise<void> => {
    try {
      await answerFeed.drain(signal);
    } catch (error) {
      signal?.throwIfAborted();
      diagnostics.warn(String(error instanceof Error ? error.message : error));
    }
  };
  return { applyAnswer, drainAnswers: async signal => await drainWithoutHalting(signal) };
};
