import { createHash } from 'node:crypto';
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
/** The `file` of a page made from a tool's usage report: a fold that holds it is the report of a tool, whose prompts are not counted. */
export const TOOL_REPORT_FILE = 'tool-usage-report';

export function usagePageOf(
  turns: readonly TurnUsage[],
  options: ContextEventsOptions,
  /** How the tool's model names are read (see {@link modelResolver}); the names as reported when absent. */
  modelOf: (model: string | undefined) => string | undefined = model => model,
): { readonly ok: true; readonly value: ContextEventPage } | { readonly ok: false; readonly error: UsagePageRefusal } {
  const from = options.from ?? 0;
  // The report is always the WHOLE list. What the fold read is the first `from` turns, and it is only still right if THEY are as they
  // were (a request that finished late, one that grew, one that came in the middle): any change but the end is refused as stale and
  // the fold counts again from the start, never twice and never half.
  if (from > turns.length || (options.checkpoint !== undefined && options.checkpoint !== digestOf(turns, from)))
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
      ...(modelOf(turn.model) === undefined ? {} : { model: modelOf(turn.model) as string }),
      input: turn.inputTokens,
      output: turn.outputTokens,
      cacheRead,
      cacheWrite,
      // These tools give no split of a cache write by lifetime: it is priced as the 5-minute one, the cheaper (see `incompleteUsage`).
      ...(cacheWrite > 0 ? { cacheWrite5m: cacheWrite, cacheWrite1h: 0 } : {}),
      reasoning: 0,
      contextTokens: turn.inputTokens + cacheRead + cacheWrite,
    };
  });
  return {
    ok: true,
    value: {
      v: 1,
      spendFromOffset: 0,
      file: TOOL_REPORT_FILE,
      checkpoint: digestOf(turns, upto),
      from,
      end: upto,
      size: turns.length,
      // A cache write with no split is priced at the cheaper lifetime: the amount is a floor, and says so ("at least").
      ...(turns.slice(from, upto).some(turn => (turn.cacheWriteTokens ?? 0) > 0) ? { incompleteUsage: true } : {}),
      events,
    },
  };
}

/**
 * How a tool's model names are read against the price list, so that a request it reports is priced, not left as "no price":
 * - a name the list has is kept (`priced`);
 * - OpenCode writes `provider/model`: the provider is taken off ONLY when the whole name is not in the list AND the rest is
 *   (never a guess at a near name);
 * - the ACP tools (Kiro, dsh, the Ferretry harness) name no model at all: the model the ferret was selected with stands in
 *   (`fallback`; Ferrets keeps no history of a model change, so a ferret that switched mid-way prices its earlier turns on the
 *   later model: declared in docs/budgets.md).
 * What is still unpriced after this is SAID beside the amount by the fold, never counted as 0 dollars that look whole.
 */
export const modelResolver =
  (priced: (model: string) => boolean, fallback: string | undefined) =>
  (model: string | undefined): string | undefined => {
    if (model === undefined || model === '') return fallback;
    if (priced(model)) return model;
    const slash = model.indexOf('/');
    if (slash > 0 && priced(model.slice(slash + 1))) return model.slice(slash + 1);
    return model;
  };

/** A digest of the first `count` turns, every figure of them: what a fold that read them stands on. */
const digestOf = (turns: readonly TurnUsage[], count: number): string => {
  const hash = createHash('sha256');
  for (const turn of turns.slice(0, count))
    hash.update(
      `${String(turn.turn)}|${String(turn.at)}|${turn.model ?? ''}|${String(turn.inputTokens)}|${String(turn.outputTokens)}|${String(turn.cacheReadTokens ?? '')}|${String(turn.cacheWriteTokens ?? '')}\n`,
    );
  return hash.digest('hex').slice(0, 24);
};
