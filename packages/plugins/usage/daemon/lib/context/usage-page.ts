import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';

/** What a refused read says: the code Context's reader acts on, and a sentence. */
export interface UsagePageRefusal {
  readonly code: 'log_cursor_stale';
  readonly message: string;
}

/**
 * THE SPEND OF A TOOL THAT KEEPS NO TRANSCRIPT BYTES, as the one page of events Context's fold reads.
 *
 * OpenCode, Copilot, Kiro, dsh and the Ferretry harness give Conversation nothing to read per turn, but each reports what it spent
 * through its harness's `usage.turns` (Ferrets' `turnUsage`). Handing the fold that report as usage events lets ONE reader count
 * every tool: the same 15-minute cells by login (from the launch history) and model, priced request by request from the same list,
 * for the budget, Context, the live cost and the Insights index alike, with no second counting rule to drift from the first.
 *
 * The "file" is the report itself and a "byte" is one turn, so a fold that read the first N turns asks for the rest from N and
 * a report that grew costs only its new turns. A report whose first turn changed, or that is shorter than the fold's place, is
 * not the one the fold was built on: it is refused as stale and the fold starts again from its first turn.
 */
export function usagePageOf(
  turns: readonly TurnUsage[],
  options: ContextEventsOptions,
): { readonly ok: true; readonly value: ContextEventPage } | { readonly ok: false; readonly error: UsagePageRefusal } {
  const first = turns[0];
  const checkpoint = first === undefined ? 'empty' : `${String(first.turn)}@${String(first.at)}`;
  const from = options.from ?? 0;
  if ((options.checkpoint !== undefined && options.checkpoint !== checkpoint) || from > turns.length)
    return {
      ok: false,
      error: { code: 'log_cursor_stale', message: 'The tool\u2019s usage report is not the one read before.' },
    };
  // A validation-only read parses nothing; any other takes the report's turns on from the fold's place.
  const upto =
    options.validateOnly === true ? from : Math.min(turns.length, from + Math.max(1, options.maxBytes ?? turns.length));
  const events: ContextEvent[] = turns.slice(from, upto).map((turn, index) => {
    const cacheRead = turn.cacheReadTokens ?? 0;
    const cacheWrite = turn.cacheWriteTokens ?? 0;
    return {
      kind: 'usage',
      offset: from + index,
      length: 1,
      at: String(turn.at),
      messageId: `turn-${String(turn.turn)}-${String(from + index)}`,
      cachePolicy: 'write-ttl',
      ...(turn.model === undefined ? {} : { model: turn.model }),
      input: turn.inputTokens,
      output: turn.outputTokens,
      cacheRead,
      cacheWrite,
      reasoning: 0,
      contextTokens: turn.inputTokens + cacheRead + cacheWrite,
    };
  });
  return {
    ok: true,
    value: {
      v: 1,
      spendFromOffset: 0,
      file: 'tool-usage-report',
      checkpoint,
      from,
      end: upto,
      size: turns.length,
      events,
    },
  };
}
