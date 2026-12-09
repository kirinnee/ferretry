// Ported from anomalyco/opencode@36ba068fa066832bbbd360480558bbfedcbaf25f:packages/core/src/session/compaction.ts:292-340,466-560,640-745 (`compact`, `summarize`, `deliver`) — MIT, Copyright (c) 2025 opencode. Changes: Promise-based with the summarising model call injected; no background pre-summary, no native compaction, no hooks; the request is always sent as text; a checkpoint message replaces the history instead of a stored compaction row; the latest user request is pinned beside the summary, clipped to a budget (see transcript.ts).
import { estimateTokens, type ModelInfo, type Message, type Tokens } from '../model.ts';
import { calculateCeiling, compactionBudget, SHRINK_STEPS } from './ceiling.ts';
import { estimatePrompt, isDue, total, type RequestOverhead } from './estimate.ts';
import { buildPrompt, isFilled, EARLIER_FORMAT_HEADING, NUDGE, renderCheckpoint } from './summary.ts';
import { flattenAndDropOldest, pinnedBudget, pinnedRequest, recentText, splitConversation } from './transcript.ts';

/** The newest tokens of messages kept verbatim beside a summary (upstream default `keep`). */
const DEFAULT_KEEP = 15_000;

/** A message as it goes to the summarising model: a compaction request is user messages only (the transcript is text); adapters merge adjacent ones. */
export interface WireMessage {
  readonly role: 'user';
  readonly content: string;
}

export interface SummaryRequest {
  readonly system: string;
  readonly messages: readonly WireMessage[];
  /** The most the summary may run to. */
  readonly maxTokens: number;
}

export interface SummaryReply {
  readonly text: string;
  readonly finish: 'stop' | 'length' | 'content-filter' | 'error' | 'unknown';
  readonly usage?: Tokens;
}

/** The provider rejected the request as longer than its window (the adapter maps its own error to this). */
export class ContextTooLongError extends Error {
  override readonly name = 'ContextTooLongError';
}

/** One model call that returns the whole reply. Throws `ContextTooLongError` on a window rejection. */
export type Summarize = (request: SummaryRequest, signal: AbortSignal) => Promise<SummaryReply>;

type Trigger = 'auto' | 'overflow' | 'manual';

export interface CompactInput {
  readonly messages: readonly Message[];
  readonly model: ModelInfo;
  readonly trigger: Trigger;
  /** The session's system text, sent to the summariser unchanged. */
  readonly system: string;
  readonly overhead: RequestOverhead;
  readonly summarize: Summarize;
  readonly signal: AbortSignal;
  /** An id for the checkpoint message. */
  readonly newId: () => string;
  /** The agent the checkpoint is attributed to. */
  readonly agent: string;
  /** Automatic compaction on (default true). Manual compaction ignores it. */
  readonly auto?: boolean;
  /** The ferret's own compaction trigger in tokens (`LaunchSpec.compactAt`); absent = the computed ceiling. */
  readonly compactAt?: number;
  readonly keep?: number;
}

interface CompactionFailure {
  readonly type: 'compaction.unavailable' | 'compaction.failed' | 'compaction.interrupted';
  readonly message: string;
}

export type CompactOutcome =
  | { readonly status: 'skipped' }
  | {
      readonly status: 'completed';
      /** The conversation to continue with: the checkpoint alone. */
      readonly messages: readonly Message[];
      readonly summary: string;
      readonly trigger: Trigger;
      /** The prompt size that triggered it, and the size of the conversation that replaced it. */
      readonly tokensBefore: number;
      readonly tokensAfter: number;
      readonly usage: readonly Tokens[];
    }
  | { readonly status: 'failed'; readonly error: CompactionFailure; readonly usage: readonly Tokens[] };

const NOTHING_TO_COMPACT: CompactionFailure = { type: 'compaction.unavailable', message: 'Nothing to compact yet' };

/** The compaction trigger the strict mode fires on: the ceiling, or the ferret's lower `compactAt`. */
const ceilingFor = (model: ModelInfo, compactAt?: number): number => calculateCeiling(model.limit, compactAt);

/** Whether an automatic compaction is due for these messages — the exact test `compact` applies. */
export const compactionDue = (input: Pick<CompactInput, 'messages' | 'model' | 'overhead' | 'compactAt'>): boolean =>
  isDue(input.messages, ceilingFor(input.model, input.compactAt), estimatePrompt(input.messages, input.overhead));

const outputRoom = (model: ModelInfo, requestTokens: number): number => {
  const window =
    model.limit.input && model.limit.context
      ? Math.min(model.limit.input, model.limit.context)
      : model.limit.input || model.limit.context || 0;
  const cap = model.limit.output ?? 32_000;
  return Math.max(1_024, Math.min(cap, window > 0 ? window - requestTokens : cap));
};

/**
 * Compacts when due (or asked to): summarises the whole conversation into a structured checkpoint and keeps the
 * newest `keep` tokens of it verbatim beside the summary. The request is the transcript as text; when the provider
 * rejects it as too long, the next attempt aims at 85 %, 70 %, 50 %, then 35 % of the first rejected request's size,
 * shortening the transcript again from scratch each time, and a rejection after those gives up. A reply that skips
 * the template gets one reminder before it counts as a failure.
 */
export const compact = async (input: CompactInput): Promise<CompactOutcome> => {
  const { messages, model, trigger, overhead } = input;
  const estimate = estimatePrompt(messages, overhead);
  if (trigger !== 'manual') {
    if (input.auto === false) return { status: 'skipped' };
    if (trigger === 'auto' && !isDue(messages, ceilingFor(model, input.compactAt), estimate))
      return { status: 'skipped' };
  }

  const usage: Tokens[] = [];
  const fail = (error: CompactionFailure): CompactOutcome => ({ status: 'failed', error, usage });

  const split = splitConversation(messages, input.keep ?? DEFAULT_KEEP);
  if (split === undefined) return fail(NOTHING_TO_COMPACT);

  const previous = messages[0]?.checkpoint;
  const prompt = buildPrompt(previous !== undefined, previous?.summary.includes(EARLIER_FORMAT_HEADING) ?? false);
  const cap = compactionBudget(model.limit, input.compactAt);
  // The provider just rejected this context, so the estimate ran low; the first attempt already aims below it.
  const budget = trigger === 'overflow' ? Math.min(cap, Math.floor(total(estimate) * (SHRINK_STEPS[0] ?? 1))) : cap;
  const lead = previous === undefined ? undefined : renderCheckpoint(previous.summary, '');
  const fixed =
    estimateTokens(input.system) +
    estimateTokens(prompt) +
    estimateTokens(NUDGE) +
    (lead === undefined ? 0 : estimateTokens(lead));

  const requestFor = (transcript: string, nudged: boolean): SummaryRequest => {
    const wire: WireMessage[] = [
      ...(lead === undefined ? [] : [{ role: 'user' as const, content: lead }]),
      { role: 'user', content: transcript },
      { role: 'user', content: prompt },
      ...(nudged ? [{ role: 'user' as const, content: NUDGE }] : []),
    ];
    const tokens = fixed + estimateTokens(transcript);
    return { system: input.system, messages: wire, maxTokens: outputRoom(model, tokens) };
  };

  const ask = async (request: SummaryRequest): Promise<SummaryReply> => {
    const reply = await input.summarize(request, input.signal);
    if (reply.usage !== undefined) usage.push(reply.usage);
    return reply;
  };

  let target = budget;
  let rejections = 0;
  let rejected: number | undefined;

  for (;;) {
    if (input.signal.aborted) return fail({ type: 'compaction.interrupted', message: 'Compaction was interrupted' });

    // Until the provider rejects something as too long, a request that cannot be made to fit is sent whole.
    const flat =
      flattenAndDropOldest(messages, target - fixed) ??
      (rejections > 0 ? undefined : flattenAndDropOldest(messages, Number.POSITIVE_INFINITY));
    if (flat === undefined) {
      return fail({
        type: 'compaction.failed',
        message: 'The compaction request cannot be reduced further without losing the latest exchange or checkpoint',
      });
    }
    const transcript = flat.transcript;
    const size = fixed + estimateTokens(transcript);

    try {
      let reply = await ask(requestFor(transcript, false));
      if (reply.finish === 'length')
        return fail({ type: 'compaction.failed', message: 'Compaction summary reached the output token limit' });
      if (reply.finish === 'content-filter')
        return fail({ type: 'compaction.failed', message: 'Compaction summary was blocked by the provider' });
      if (reply.finish === 'error' || reply.finish === 'unknown')
        return fail({ type: 'compaction.failed', message: 'Compaction generation failed' });
      if (!isFilled(reply.text)) {
        reply = await ask(requestFor(transcript, true));
        if (reply.finish !== 'stop' || !isFilled(reply.text)) {
          return fail({
            type: 'compaction.failed',
            message: reply.text.trim()
              ? 'Compaction summary did not match the required template'
              : 'Compaction produced no summary',
          });
        }
      }

      const recent = recentText(messages, split.keepId);
      const pinned = pinnedRequest(messages, split.keepId, pinnedBudget(cap));
      const checkpoint: Message = {
        id: input.newId(),
        role: 'user',
        agent: input.agent,
        parts: [{ type: 'text', text: renderCheckpoint(reply.text, recent, pinned) }],
        checkpoint: { summary: reply.text, recent, ...(pinned === undefined ? {} : { pinned }) },
      };
      const next = [checkpoint];
      return {
        status: 'completed',
        messages: next,
        summary: reply.text,
        trigger,
        tokensBefore: total(estimate),
        tokensAfter: total(estimatePrompt(next, overhead)),
        usage,
      };
    } catch (error) {
      if (input.signal.aborted) return fail({ type: 'compaction.interrupted', message: 'Compaction was interrupted' });
      if (!(error instanceof ContextTooLongError)) {
        return fail({
          type: 'compaction.failed',
          message: error instanceof Error ? error.message : 'Compaction failed',
        });
      }
      const step = SHRINK_STEPS[rejections];
      if (step === undefined) return fail({ type: 'compaction.failed', message: error.message });
      rejected ??= size;
      target = Math.floor(rejected * step);
      rejections++;
    }
  }
};
