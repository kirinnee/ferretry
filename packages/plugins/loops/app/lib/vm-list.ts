/** VIEW-MODEL OF THE LIST (pure): one answer of `GET /v1/loops` as the rows a screen draws. */
import type { LoopListAnswer, LoopRow, LoopState, LoopSummary } from '../../contract/index.ts';
import { formatWhen } from './when.ts';
import { OUTCOME_WORDS, REASON_WORDS, STATE_WORDS } from './words.ts';

export type Tone = 'ok' | 'warn' | 'err' | 'pend' | 'accent';

export const STATE_TONE: Readonly<Record<LoopState, Tone>> = {
  on: 'ok',
  paused: 'warn',
  halted: 'err',
  done: 'pend',
  off: 'pend',
};

export interface ListRowView {
  readonly id: string;
  readonly title: string;
  readonly chip: { readonly label: string; readonly tone: Tone };
  /** `Next 9:00 AM`, or `null` when nothing is scheduled. */
  readonly next: string | null;
  /** `Today 3 of 8 runs · $1.20` (or `spend unknown`). */
  readonly today: string;
  readonly last: string;
}

/** The money, to the cent; `null` is "not known", never `$0.00`. */
export const money = (usd: number | null): string => (usd === null ? 'spend unknown' : `$${usd.toFixed(2)}`);

/** How the last run ended: its outcome, or why it did not do its work. */
export const lastWords = (last: LoopSummary['last']): string => {
  if (last === null) return 'No runs yet';
  if (last.outcome !== null) return OUTCOME_WORDS[last.outcome];
  if (last.reasonClass !== null) return `Last run ${REASON_WORDS[last.reasonClass]}`;
  return last.state === 'running' || last.state === 'starting' ? 'Running now' : 'Waiting to start';
};

export const listRow = (loop: LoopRow, summary: LoopSummary | undefined, nowMs: number, zone: string): ListRowView => ({
  id: loop.id,
  title: loop.title,
  chip: { label: STATE_WORDS[loop.state], tone: STATE_TONE[loop.state] },
  next: loop.state === 'on' && loop.nextAt !== null ? `Next ${formatWhen(loop.nextAt, nowMs, zone)}` : null,
  today:
    summary === undefined
      ? 'No numbers yet'
      : `Today ${String(summary.runsToday)} of ${String(summary.runsCap)} runs · ${money(summary.usdToday)}`,
  last: lastWords(summary?.last ?? null),
});

export interface ListView {
  readonly rows: readonly ListRowView[];
  /** When the brake is pulled: the sentence that says so. */
  readonly halted: string | null;
  readonly empty: boolean;
  readonly nextCursor: string | null;
}

export const listView = (answer: LoopListAnswer, nowMs: number, zone: string): ListView => ({
  rows: answer.rows.map(loop => listRow(loop, answer.summaries[loop.id], nowMs, zone)),
  halted:
    answer.halted === null
      ? null
      : `Every loop is halted since ${formatWhen(new Date(answer.halted.at).toISOString(), nowMs, zone)}. Nothing new starts.`,
  empty: answer.rows.length === 0,
  nextCursor: answer.nextCursor,
});
